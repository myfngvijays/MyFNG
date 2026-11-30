import { getAppVariant } from '../config/appVariant';

/**
 * Partner CRM uses the phone SIM — outbound calls only when the agent taps Call.
 * No SIM_DIAL push / website poll auto-dial (avoids double call with Smartflo auto-dial).
 */
export function isPartnerManualCallOnly(): boolean {
  return getAppVariant() === 'partner';
}