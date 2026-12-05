import { attachRepeatCustomerFlags, importedRepeatChecked } from '@/lib/crm/repeatCustomer';
import {
  leadRowForServiceDoneCheck,
  serviceDoneRequiredFieldsMessage,
} from '@/lib/crm/serviceDoneRequiredFields';
import { dayYmd, resolveCanonicalServiceDoneYmd } from '@/lib/crm/serviceVisits';

export const REPEAT_REQUIRED_FOR_SERVICE_DONE =
  'Repeat customer — pehle "Repeat" mark karein, phir nayi service date select karke Service Done save karein.';

export const SERVICE_DONE_MODE_REQUIRED =
  'Pehle service ho chuki hai — purani date restore karein, ya nayi service ke liye Repeat + nayi date.';

export const RECONFIRM_NO_PRIOR_DATE =
  'Purani service date nahi mili — nayi service ke liye Repeat + date use karein.';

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

/** This lead row already had a workshop / service completion recorded. */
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

/** Restore vs new-visit picker — only when moving into Service Done, not when merely viewing an existing Service Done lead. */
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

type GateInput = {
  lead: Record<string, any>;
  prevMeta?: Record<string, any>;
  nextMeta: Record<string, any>;
  phoneSuggestsRepeat?: boolean;
  /** User picked restore (no autocare). */
  serviceDoneReconfirm?: boolean;
  serviceDoneMode?: string;
  /** Merged from PATCH body (workshop, car, packages…) for Service Done validation. */
  leadPatch?: Record<string, any>;
};

export function repeatRequiredBeforeServiceDone(input: GateInput): boolean {
  if (!isServiceDoneResult(input.nextMeta.last_call_result)) return false;
  if (
    isServiceDoneReconfirmOnly(input.nextMeta) ||
    input.serviceDoneReconfirm ||
    input.serviceDoneMode === 'restore'
  ) {
    return false;
  }
  if (importedRepeatChecked({ ...input.lead, coupon_meta: input.nextMeta })) return false;

  const mode = String(input.serviceDoneMode || '').trim();
  const wasAlreadyServiceDone = isServiceDoneResult(input.prevMeta?.last_call_result);
  const stayingServiceDone =
    wasAlreadyServiceDone && isServiceDoneResult(input.nextMeta.last_call_result);
  // Same visit: workshop / packages fix or autocare resend — not a new repeat visit.
  if (stayingServiceDone && mode !== 'new_visit') return false;

  const priorYmd = resolveCanonicalServiceDoneYmd(input.prevMeta);
  const nextYmd = dayYmd(input.nextMeta.service_done_at);

  // Sachcha repeat → nayi visit + Repeat checkbox
  if (mode === 'new_visit') return true;

  // WhatsApp / dubara Fresh: pehle wali service date — Repeat nahi
  if (priorYmd && nextYmd && priorYmd === nextYmd) return false;

  const priorOnThisLead = leadHasPriorServiceOnRecord(input.prevMeta);
  if (!wasAlreadyServiceDone && priorOnThisLead) {
    if (nextYmd && priorYmd && nextYmd !== priorYmd) return true;
    return false;
  }

  // Pehle kisi aur lead par service — nayi date bina Repeat ke block
  if (input.phoneSuggestsRepeat && !priorOnThisLead) {
    if (mode === 'new_visit') return true;
    if (nextYmd && (!priorYmd || nextYmd !== priorYmd)) return true;
    return false;
  }

  return false;
}

export function repeatServiceDoneGateMessage(input: GateInput): string | null {
  if (!isServiceDoneResult(input.nextMeta.last_call_result)) return null;

  const reconfirm =
    isServiceDoneReconfirmOnly(input.nextMeta) ||
    input.serviceDoneReconfirm ||
    input.serviceDoneMode === 'restore';
  const wasAlreadyServiceDone = isServiceDoneResult(input.prevMeta?.last_call_result);
  const stayingServiceDone =
    wasAlreadyServiceDone && isServiceDoneResult(input.nextMeta.last_call_result);
  const needsChoice =
    leadNeedsServiceDoneModeChoice(input.prevMeta, input.phoneSuggestsRepeat) && !stayingServiceDone;

  if (needsChoice && !reconfirm && !importedRepeatChecked({ ...input.lead, coupon_meta: input.nextMeta })) {
    const mode = String(input.serviceDoneMode || '').trim();
    if (!mode) return SERVICE_DONE_MODE_REQUIRED;
    if (mode === 'new_visit' && repeatRequiredBeforeServiceDone(input)) return REPEAT_REQUIRED_FOR_SERVICE_DONE;
  }

  if (reconfirm) {
    const prior = resolveCanonicalServiceDoneYmd(input.prevMeta);
    if (!prior) return RECONFIRM_NO_PRIOR_DATE;
    return null;
  }

  const profileMsg = serviceDoneRequiredFieldsMessage(leadRowForServiceDoneCheck(input.lead, input.leadPatch), {
    prevResult: input.prevMeta?.last_call_result,
    nextMeta: input.nextMeta,
    serviceDoneMode: input.serviceDoneMode,
    serviceDoneReconfirm: input.serviceDoneReconfirm,
  });
  if (profileMsg) return profileMsg;

  return repeatRequiredBeforeServiceDone(input) ? REPEAT_REQUIRED_FOR_SERVICE_DONE : null;
}

/** Merge reconfirm save: prior date, no repeat, strip one-shot flag before persist. Autocare is still re-posted. */
export function applyServiceDoneReconfirm(
  prevMeta: Record<string, any>,
  nextMeta: Record<string, any>,
): { meta: Record<string, any>; restored: boolean; error?: string } {
  if (!isServiceDoneReconfirmOnly(nextMeta)) {
    return { meta: nextMeta, restored: false };
  }
  const prior = resolveCanonicalServiceDoneYmd(prevMeta);
  if (!prior) return { meta: nextMeta, restored: false, error: RECONFIRM_NO_PRIOR_DATE };
  const meta = { ...nextMeta };
  meta.service_done_at = prior;
  meta.repeat_customer = false;
  delete meta.service_done_reconfirm;
  return { meta, restored: true };
}

/** Server PATCH — load phone-level repeat hint when checkbox is off. */
export async function repeatServiceDoneGateMessageAsync(
  db: any,
  lead: Record<string, any>,
  prevMeta: Record<string, any>,
  nextMeta: Record<string, any>,
  extra?: {
    service_done_reconfirm?: boolean;
    service_done_mode?: string;
    leadPatch?: Record<string, any>;
  },
): Promise<string | null> {
  if (!isServiceDoneResult(nextMeta.last_call_result)) return null;

  const gateInput: GateInput = {
    lead,
    prevMeta,
    nextMeta,
    serviceDoneReconfirm: extra?.service_done_reconfirm,
    serviceDoneMode: extra?.service_done_mode,
    leadPatch: extra?.leadPatch,
  };

  if (extra?.service_done_reconfirm || isServiceDoneReconfirmOnly(nextMeta)) {
    const prior = resolveCanonicalServiceDoneYmd(prevMeta);
    if (!prior) return RECONFIRM_NO_PRIOR_DATE;
    return null;
  }

  if (importedRepeatChecked({ ...lead, coupon_meta: nextMeta })) return null;

  const sync = repeatServiceDoneGateMessage(gateInput);
  if (sync) return sync;

  try {
    const [flagged] = await attachRepeatCustomerFlags(db, [lead]);
    const phoneSuggests =
      Boolean(flagged?.repeat_customer) && !importedRepeatChecked({ ...lead, coupon_meta: prevMeta });
  gateInput.phoneSuggestsRepeat = phoneSuggests;
  return repeatServiceDoneGateMessage(gateInput);
  } catch {
    return null;
  }
}