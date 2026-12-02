import { getAppVariant } from '../config/appVariant';

/** Partner app: web/app open the lead + dial pad; the agent places the call from the phone app. */
export function isPartnerManualCallOnly(): boolean {
  return getAppVariant() === 'partner';
}