import { getAppVariant } from '../config/appVariant';

/**
 * Partner CRM uses the phone SIM — outbound calls only when the agent taps Call.
 * A website Call (SIM_DIAL push / poll) only opens the lead; it never dials.
 */
export function isPartnerManualCallOnly(): boolean {
  return getAppVariant() === 'partner';
}