import { dayYmd, resolveCanonicalServiceDoneYmd } from './serviceVisits';

export const REPEAT_REQUIRED_FOR_SERVICE_DONE =
  'Repeat customer — pehle "Repeat" mark karein, phir nayi service date select karke Service Done save karein.';

export const SERVICE_DONE_MODE_REQUIRED =
  'Pehle service ho chuki hai — purani date restore karein, ya nayi service ke liye Repeat + nayi date.';

export function isServiceDoneResult(value: unknown): boolean {
  const v = String(value || '').trim().toUpperCase();
  return v === 'SERVICE_DONE' || v === 'COMPLETED';
}

export function isTruthyReconfirm(value: unknown): boolean {
  if (value === true || value === 1) return true;
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function isServiceDoneReconfirmOnly(meta: Record<string, any> | null | undefined): boolean {
  if (!meta || typeof meta !== 'object') return false;
  return isTruthyReconfirm(meta.service_done_reconfirm);
}

function truthyRepeat(value: unknown): boolean {
  if (value === true || value === 1) return true;
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  return raw === 'yes' || raw === 'true' || raw === '1' || raw === 'checked';
}

export function leadHasPriorServiceOnRecord(meta: Record<string, any> | null | undefined): boolean {
  if (!meta || typeof meta !== 'object') return false;
  if (resolveCanonicalServiceDoneYmd(meta)) return true;
  const visits = Array.isArray(meta.service_visits) ? meta.service_visits : [];
  if (visits.length > 0) return true;
  if (String(meta.service_done_api_sent_at || '').trim()) return true;
  if (String(meta.service_done_api_visit_at || '').trim()) return true;
  return false;
}

export function leadNeedsServiceDoneModeChoice(
  meta: Record<string, any> | null | undefined,
  phoneSuggestsRepeat?: boolean,
): boolean {
  if (resolveCanonicalServiceDoneYmd(meta)) return true;
  if (leadHasPriorServiceOnRecord(meta)) return true;
  return Boolean(phoneSuggestsRepeat);
}

export function showServiceDoneModeChoiceUi(input: {
  selectingServiceDone: boolean;
  needsMetadataChoice: boolean;
  openedAsServiceDone: boolean;
  leftServiceDoneSinceOpen: boolean;
}): boolean {
  if (!input.selectingServiceDone || !input.needsMetadataChoice) return false;
  if (!input.openedAsServiceDone) return true;
  return input.leftServiceDoneSinceOpen;
}

export function repeatServiceDoneBlocked(
  prevMeta: Record<string, any>,
  nextMeta: Record<string, any>,
  formRepeat: boolean,
  phoneSuggestsRepeat: boolean,
  serviceDoneMode?: string,
): string | null {
  if (String(nextMeta.last_call_result || '').toUpperCase() !== 'SERVICE_DONE') return null;
  const mode = String(serviceDoneMode || '').trim();
  if (mode === 'restore' || nextMeta.service_done_reconfirm) return null;

  const wasAlreadyServiceDone = String(prevMeta.last_call_result || '').toUpperCase() === 'SERVICE_DONE';
  const stayingServiceDone =
    wasAlreadyServiceDone && String(nextMeta.last_call_result || '').toUpperCase() === 'SERVICE_DONE';
  const needsChoice =
    leadNeedsServiceDoneModeChoice(prevMeta, phoneSuggestsRepeat) && !stayingServiceDone;
  if (needsChoice && !mode) return SERVICE_DONE_MODE_REQUIRED;

  if (stayingServiceDone && mode !== 'new_visit') return null;

  if (formRepeat || truthyRepeat(nextMeta.repeat_customer)) return null;

  const priorYmd = resolveCanonicalServiceDoneYmd(prevMeta);
  const nextYmd = dayYmd(nextMeta.service_done_at);

  if (mode === 'new_visit') return REPEAT_REQUIRED_FOR_SERVICE_DONE;

  if (priorYmd && nextYmd && priorYmd === nextYmd) return null;

  const priorOnThisLead = leadHasPriorServiceOnRecord(prevMeta);
  if (!wasAlreadyServiceDone && priorOnThisLead) {
    if (nextYmd && priorYmd && nextYmd !== priorYmd) return REPEAT_REQUIRED_FOR_SERVICE_DONE;
    return null;
  }

  if (phoneSuggestsRepeat && !priorOnThisLead) {
    if (mode === 'new_visit') return REPEAT_REQUIRED_FOR_SERVICE_DONE;
    if (nextYmd && (!priorYmd || nextYmd !== priorYmd)) return REPEAT_REQUIRED_FOR_SERVICE_DONE;
    return null;
  }

  return null;
}