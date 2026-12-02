/**
 * Throttle CRM client polls (shared across telecaller layout + pages).
 */

let quietUntil = 0;

/** e.g. after sending a call to the phone app — avoid dashboard + dial-session stampede. */
export function pauseWebCrmPolls(ms: number): void {
  if (typeof window === 'undefined') return;
  quietUntil = Math.max(quietUntil, Date.now() + Math.max(0, ms));
}

export function webCrmPollsPaused(): boolean {
  if (typeof document === 'undefined') return true;
  if (document.visibilityState !== 'visible') return true;
  return Date.now() < quietUntil;
}