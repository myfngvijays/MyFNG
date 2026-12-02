import { AppState } from 'react-native';

let quietUntil = 0;

/** Pause CRM network polls while the telecaller is on a phone call or just returned. */
export function pauseCrmPollsForMs(ms: number): void {
  quietUntil = Math.max(quietUntil, Date.now() + Math.max(0, ms));
}

export function crmPollsPaused(): boolean {
  if (AppState.currentState !== 'active') return true;
  return Date.now() < quietUntil;
}

/** Debounce the burst of work when MyFNG comes back from the phone app. */
export function noteCrmReturnedFromPhoneApp(): void {
  pauseCrmPollsForMs(8000);
}