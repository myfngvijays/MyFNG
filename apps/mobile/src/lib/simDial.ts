import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import { bringAppToFront, openTelecallerDialPad, placePhoneCall } from './phone';
import { requestOpenCrmLead } from '../components/telecaller/IncomingCallLeadOverlay';
import { noteCrmReturnedFromPhoneApp, pauseCrmPollsForMs } from './crmPollPause';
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
let lastSimCallLogId = '';
let lastSimCallLeadId = '';
let lastPushPhone = '';
let lastPushAt = 0;
/** Web Call while Partner app was in background — open dial pad once the app is active. */
let pendingPartnerDialPad = '';
/** Same push + poll can arrive together — block concurrent handleSimDialPush for one dial. */
const dialInFlight = new Set<string>();

export function rememberCrmLeadForCallReturn(leadId: string): void {
  const id = String(leadId || '').trim();
  if (!id) return;
  lastOpenedLeadId = id;
  lastDialAt = Date.now();
  pauseCrmPollsForMs(5 * 60 * 1000);
}

export function flushPartnerDialPadWhenActive(): void {
  const phone = pendingPartnerDialPad;
  if (!phone || AppState.currentState !== 'active') return;
  pendingPartnerDialPad = '';
  void openPartnerDialPadAfterLead(phone);
}

async function openPartnerDialPadAfterLead(phone: string): Promise<void> {
  if (phone.length < 8) return;
  lastDialAt = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 200));
  await openTelecallerDialPad(phone);
}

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
 * Partner: web Call opens the lead, then the phone dial pad with the number
 * (agent taps the system call button). After hang-up, MyFNG returns to the lead.
 */
async function openPartnerDialLead(
  data: Record<string, unknown> | null | undefined,
  inBackground: boolean,
): Promise<void> {
  const leadId = String(data?.lead_id || '').trim();
  const callLogId = String(data?.call_log_id || '').trim();
  const phone = phoneFromDialPush(data);

  if (inBackground) {
    showDialLead(leadId);
    if (phone.length >= 8) pendingPartnerDialPad = phone;
    lastDialAt = Date.now();
    await bringAppToFront();
    return;
  }

  const key = callLogId || `${phone}:${leadId}`;
  if (dialInFlight.has(key)) return;
  dialInFlight.add(key);
  try {
    const prior = await wasDialHandled(callLogId);
    if (prior) {
      const repeat = Date.now() - Number(prior.at || 0) < REPEAT_REOPEN_MS;
      if (repeat && !data?.verified_pending) showDialLead(leadId);
      if (callLogId) void ackDial(callLogId);
      return;
    }
    showDialLead(leadId);
    if (callLogId) {
      lastSimCallLogId = callLogId;
      lastSimCallLeadId = leadId;
      await markDialHandled(callLogId, leadId);
      void ackDial(callLogId);
    }
    await openPartnerDialPadAfterLead(phone);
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
  const leadIdProbe = String(data?.lead_id || '').trim();
  if (isPartnerManualCallOnly()) {
    if (phone.length < 8 && !leadIdProbe) return;
    return openPartnerDialLead(data, Boolean(opts?.background));
  }
  if (phone.length < 8) return;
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
      lastSimCallLogId = callLogId;
      lastSimCallLeadId = leadId;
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

export async function completeSimCallLog(durationSec: number): Promise<void> {
  const callLogId = String(lastSimCallLogId || '').trim();
  if (!callLogId) return;
  lastSimCallLogId = '';
  const sec = Math.max(0, Math.round(Number(durationSec) || 0));
  const dialedPhone = lastDialedPhone;
  try {
    const { apiFetch } = require('./api') as typeof import('./api');
    await apiFetch('/api/telecaller/phone-dial', {
      method: 'POST',
      body: JSON.stringify({ id: callLogId, action: 'complete', duration_sec: sec }),
    });
  } catch {
    /* best effort */
  }
  try {
    const { queuePostCallRecordingSync } = require('./callRecordingSync') as typeof import('./callRecordingSync');
    queuePostCallRecordingSync({ callLogId, phone: dialedPhone });
  } catch {
    /* best effort */
  }
}

/** After returning from the phone app, reopen the same CRM lead without redialing. */
export function ensureCrmLeadAfterPhoneCall(durationSec?: number): void {
  if (AppState.currentState !== 'active') return;
  noteCrmReturnedFromPhoneApp();
  const sec = Math.max(0, Math.round(Number(durationSec) || 0));
  if (lastSimCallLogId) void completeSimCallLog(sec);
  const id = String(lastOpenedLeadId || lastSimCallLeadId || '').trim();
  if (!id || Date.now() - lastDialAt < 3000) return;
  lastOpenedLeadId = '';
  requestOpenCrmLead(id);
}