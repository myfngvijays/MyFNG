import { useEffect } from 'react';
import { Alert, AppState, NativeEventEmitter, NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiFetch } from '../../lib/api';
import { getAppVariant } from '../../config/appVariant';
import { crmPollsPaused, noteCrmReturnedFromPhoneApp } from '../../lib/crmPollPause';
import {
  canReturnAfterCall,
  ensureReturnAfterCallPermissions,
  openReturnAfterCallSettings,
} from '../../lib/phone';
import {
  ensureCrmLeadAfterPhoneCall,
  flushPartnerDialPadWhenActive,
  handleSimDialPush,
} from '../../lib/simDial';

/**
 * While the CRM app is open, pick up a Call pressed on the website and open
 * that lead and dial pad (Partner: tap green call in the phone app). Push is a
 * backup; this poll is what makes an already-open app react immediately.
 */
const RETURN_PROMPT_KEY = 'myfng.telecaller.returnAfterCallPromptAt';
const RETURN_PROMPT_EVERY_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Android, once: allow auto call, then "Display over other apps" so MyFNG
 * comes back to the lead when a call is cut (like TeleCRM).
 */
const PARTNER_PHONE_DIAL_POLL_MS = 4500;
const DEFAULT_PHONE_DIAL_POLL_MS = 2000;

async function setUpAndroidCalling() {
  if (Platform.OS !== 'android') return;
  if (getAppVariant() === 'partner') {
    await ensureReturnAfterCallPermissions();
  }
  if (await canReturnAfterCall()) return;
  const last = Number((await AsyncStorage.getItem(RETURN_PROMPT_KEY)) || 0);
  if (Date.now() - last < RETURN_PROMPT_EVERY_MS) return;
  await AsyncStorage.setItem(RETURN_PROMPT_KEY, String(Date.now()));
  Alert.alert(
    'Open MyFNG for calls',
    'To open the lead when you press Call on the website, and to come back to it when a call ends, turn on "Display over other apps" for MyFNG on the next screen.',
    [
      { text: 'Not now', style: 'cancel' },
      { text: 'Turn on', onPress: () => openReturnAfterCallSettings() },
    ],
  );
}

export default function PhoneDialWatcher() {
  useEffect(() => {
    void setUpAndroidCalling();
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const mod = NativeModules.MyFNGDirectCall as { addListener?: unknown } | undefined;
    if (!mod) return;
    const emitter = new NativeEventEmitter(mod as any);
    const sub = emitter.addListener('MyFNGCallEnded', (payload: { durationSec?: number }) => {
      ensureCrmLeadAfterPhoneCall(Number(payload?.durationSec || 0));
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    let stopped = false;

    const pollMs =
      getAppVariant() === 'partner' ? PARTNER_PHONE_DIAL_POLL_MS : DEFAULT_PHONE_DIAL_POLL_MS;

    const tick = async () => {
      if (stopped || AppState.currentState !== 'active' || crmPollsPaused()) return;
      try {
        const json = await apiFetch<{
          pending?: { id?: string; lead_id?: string; phone?: string } | null;
        }>('/api/telecaller/phone-dial');
        const row = json?.pending;
        if (!row?.id || !row.phone) return;
        await handleSimDialPush({
          phone: row.phone,
          lead_id: row.lead_id || '',
          call_log_id: row.id,
          verified_pending: true,
        });
      } catch {
        // Next tick retries. A missing route or offline phone should stay quiet.
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), pollMs);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        noteCrmReturnedFromPhoneApp();
        flushPartnerDialPadWhenActive();
        ensureCrmLeadAfterPhoneCall();
        setTimeout(() => void tick(), 1200);
      }
    });
    return () => {
      stopped = true;
      clearInterval(timer);
      sub.remove();
    };
  }, []);

  return null;
}
