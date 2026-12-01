import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { bringAppToFront, placePhoneCall } from './phone';
import { requestOpenCrmLead } from '../components/telecaller/IncomingCallLeadOverlay';
import { isPartnerManualCallOnly } from './telecallerDialMode';

const HANDLED_DIALS_KEY = 'myfng.telecaller.handledPhoneDials';
const HANDLED_DIAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Push + poll can both deliver the same Call. After this, a repeat (e.g. the
// old notification Firebase hands back on a cold start) must not reopen the lead.
const REPEAT_REOPEN_MS = 2 * 60 * 1000;
const PHONE_DIAL_COOLDOWN_MS = 120_000;
const POLL_AFTER_PUSH_MS = 15_000;

let lastKey = '';
let lastAt = 0;
let lastOpenedLeadId = '';
let lastDialAt = 0;
let lastDialedPhone = '';
let lastDialedPhoneAt = 0;
let lastPushPhone = '';
let lastPushAt = 0;
/** Same push + poll can arrive together — block concurrent handleSimDialPush for one dial. */
const dialInFlight = new Set<string>();

export function phoneFromDialPush(data?: Record<string, unknown> | null): string {
  return String(data?.phone || data?.to || '').replace(/\D/g, '').slice(-10);
}

async function readHandledDials(): Promise<Record<string, { leadId?: string; at: number }>> {
  try {
    const raw = await AsyncStorage.getItem(HANDLED_DIALS_KEY);
    if (!raw) return {};
    const json = JSON.parse(raw) as Record<string, { leadId?: string; at: number }>;
    if (!json || typeof json !== 'object') return {};
    const cutoff = Date.now() - HANDLED_DIAL_TTL_MS;
    const next: Record<string, { leadId?: string; at: number }> = {};
    for (const [id, row] of Object.entries(json)) {
      if (Number(row?.at || 0) >= cutoff) next[id] = row;
    }
    return next;
  } catch {
    return {};
  }
}

async function markDialHandled(callLogId: string, leadId: string) {
  if (!callLogId) return;
  const map = await readHandledDials();
  map[callLogId] = { leadId: leadId || map[callLogId]?.leadId, at: Date.now() };
  await AsyncStorage.setItem(HANDLED_DIALS_KEY, JSON.stringify(map));
}

async function wasDialHandled(callLogId: string): Promise<{ leadId?: string; at: number } | null> {
  if (!callLogId) return null;
  const map = await readHandledDials();
  return map[callLogId] || null;
}

async function isStillPending(callLogId: string): Promise<boolean> {
  try {
    const { apiFetch } = require('./api') as typeof import('./api');
    const json = await apiFetch<{ pending?: { status?: string } | null }>(
      `/api/telecaller/phone-dial?id=${encodeURIComponent(callLogId)}`,
    );
    const status = String(json?.pending?.status || '');
    return status === 'DEVICE_PENDING';
  } catch {
    return true; // offline check: keep the old behaviour and dial
  }
}

async function ackDial(callLogId: string) {
  try {
    const { apiFetch } = require('./api') as typeof import('./api');
    await apiFetch('/api/telecaller/phone-dial', {
      method: 'POST',
      body: JSON.stringify({ id: callLogId, action: 'ack' }),
    });
  } catch {
    // The dialer is already opening. A missed ack should not block it.
  }
}

function showDialLead(leadId: string) {
  if (!leadId) return;
  lastOpenedLeadId = leadId;
  requestOpenCrmLead(leadId);
}

/**
 * Partner app: a web Call shows that lead at once. It never places the call —
 * the telecaller taps Call. The ack goes out only once the app is on screen.
 */
async function openPartnerDialLead(
  data: Record<string, unknown> | null | undefined,
  inBackground: boolean,
): Promise<void> {
  const leadId = String(data?.lead_id || '').trim();
  const callLogId = String(data?.call_log_id || '').trim();

  if (inBackground) {
    // Come forward with the lead ready. PhoneDialWatcher acks when the app is active.
    showDialLead(leadId);
    lastDialAt = Date.now();
    await bringAppToFront();
    return;
  }

  const key = callLogId || `${phoneFromDialPush(data)}:${leadId}`;
  if (dialInFlight.has(key)) return;
  dialInFlight.add(key);
  try {
    const prior = await wasDialHandled(callLogId);
    if (prior) {
      // Poll again = the ack did not reach the server. Do not reopen a lead they closed.
      const repeat = Date.now() - Number(prior.at || 0) < REPEAT_REOPEN_MS;
      if (repeat && !data?.verified_pending) showDialLead(leadId);
      if (callLogId) void ackDial(callLogId);
      return;
    }
    showDialLead(leadId);
    lastDialAt = Date.now();
    if (callLogId) {
      await markDialHandled(callLogId, leadId);
      void ackDial(callLogId);
    }
  } finally {
    dialInFlight.delete(key);
  }
}

/**
 * Web clicked Call. Open that lead, then place the call: on Android it rings
 * straight away (CALL_PHONE); on iOS the system asks which line to use.
 * Partner app only opens the lead (see openPartnerDialLead).
 */
export async function handleSimDialPush(
  data?: Record<string, unknown> | null,
  opts?: { background?: boolean },
): Promise<void> {
  const phone = phoneFromDialPush(data);
  if (phone.length < 8) return;
  if (isPartnerManualCallOnly()) return openPartnerDialLead(data, Boolean(opts?.background));
  const leadId = String(data?.lead_id || '').trim();
  const callLogId = String(data?.call_log_id || '').trim();
  const key = callLogId || `${phone}:${leadId}`;
  const phoneLock = `phone:${phone}`;
  const now = Date.now();

  if (dialInFlight.has(key) || dialInFlight.has(phoneLock)) return;

  if (
    phone === lastDialedPhone &&
    now - lastDialedPhoneAt < PHONE_DIAL_COOLDOWN_MS
  ) {
    if (leadId) {
      lastOpenedLeadId = leadId;
      requestOpenCrmLead(leadId);
    }
    if (callLogId) void ackDial(callLogId);
    return;
  }

  const fromPoll = Boolean(data?.verified_pending);
  if (
    fromPoll &&
    phone === lastPushPhone &&
    now - lastPushAt < POLL_AFTER_PUSH_MS
  ) {
    if (callLogId) {
      const prior = await wasDialHandled(callLogId);
      if (prior) return;
    }
    return;
  }

  if (callLogId) {
    const prior = await wasDialHandled(callLogId);
    if (prior) {
      const stickyLead = leadId || String(prior.leadId || '').trim();
      if (stickyLead && now - Number(prior.at || 0) < REPEAT_REOPEN_MS) {
        lastOpenedLeadId = stickyLead;
        requestOpenCrmLead(stickyLead);
      }
      void ackDial(callLogId);
      return;
    }
  }

  if (key === lastKey && now - lastAt < 120_000) {
    if (leadId) {
      lastOpenedLeadId = leadId;
      requestOpenCrmLead(leadId);
    }
    if (callLogId) void ackDial(callLogId);
    return;
  }

  // An old notification (Firebase repeats it on a cold start) must not dial again.
  if (callLogId && !data?.verified_pending && !(await isStillPending(callLogId))) {
    void markDialHandled(callLogId, leadId);
    return;
  }

  dialInFlight.add(key);
  dialInFlight.add(phoneLock);
  try {
    if (!fromPoll) {
      lastPushPhone = phone;
      lastPushAt = now;
    }
    lastKey = key;
    lastAt = now;
    lastDialAt = now;
    if (leadId) {
      lastOpenedLeadId = leadId;
      requestOpenCrmLead(leadId);
    }
    if (callLogId) {
      await markDialHandled(callLogId, leadId);
      await ackDial(callLogId);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    await placePhoneCall(phone);
    lastDialedPhone = phone;
    lastDialedPhoneAt = now;
  } finally {
    dialInFlight.delete(key);
    dialInFlight.delete(phoneLock);
  }
}

/** After returning from the phone app, reopen the same CRM lead without redialing. */
export function ensureCrmLeadAfterPhoneCall(): void {
  if (AppState.currentState !== 'active') return;
  const id = String(lastOpenedLeadId || '').trim();
  // Ignore the app flickering while the call screen opens; then reopen once only.
  if (!id || Date.now() - lastDialAt < 3000) return;
  lastOpenedLeadId = '';
  requestOpenCrmLead(id);
}