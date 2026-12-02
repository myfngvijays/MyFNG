import { attachRepeatCustomerFlags, importedRepeatChecked } from '@/lib/crm/repeatCustomer';

export const REPEAT_REQUIRED_FOR_SERVICE_DONE =
  'Repeat customer — pehle "Repeat" mark karein, phir nayi service date select karke Service Done save karein.';

export function isServiceDoneResult(value: unknown): boolean {
  const v = String(value || '').trim().toUpperCase();
  return v === 'SERVICE_DONE' || v === 'COMPLETED';
}

/** This lead row already had a workshop / service completion recorded. */
export function leadHasPriorServiceOnRecord(meta: Record<string, any> | null | undefined): boolean {
  if (!meta || typeof meta !== 'object') return false;
  const visits = Array.isArray(meta.service_visits) ? meta.service_visits : [];
  if (visits.length > 0) return true;
  if (String(meta.service_done_api_sent_at || '').trim()) return true;
  if (String(meta.service_done_api_visit_at || '').trim()) return true;
  return false;
}

type GateInput = {
  lead: Record<string, any>;
  prevMeta?: Record<string, any>;
  nextMeta: Record<string, any>;
  /** From GET /api/crm/repeat-customer — phone had an earlier completed service. */
  phoneSuggestsRepeat?: boolean;
};

export function repeatRequiredBeforeServiceDone(input: GateInput): boolean {
  if (!isServiceDoneResult(input.nextMeta.last_call_result)) return false;
  if (importedRepeatChecked({ ...input.lead, coupon_meta: input.nextMeta })) return false;

  const merged = {
    ...(input.prevMeta && typeof input.prevMeta === 'object' ? input.prevMeta : {}),
    ...input.nextMeta,
  };
  if (leadHasPriorServiceOnRecord(merged) || leadHasPriorServiceOnRecord(input.prevMeta)) return true;
  if (input.phoneSuggestsRepeat) return true;
  return false;
}

export function repeatServiceDoneGateMessage(input: GateInput): string | null {
  return repeatRequiredBeforeServiceDone(input) ? REPEAT_REQUIRED_FOR_SERVICE_DONE : null;
}

/** Server PATCH — load phone-level repeat hint when checkbox is off. */
export async function repeatServiceDoneGateMessageAsync(
  db: any,
  lead: Record<string, any>,
  prevMeta: Record<string, any>,
  nextMeta: Record<string, any>,
): Promise<string | null> {
  if (!isServiceDoneResult(nextMeta.last_call_result)) return null;
  if (importedRepeatChecked({ ...lead, coupon_meta: nextMeta })) return null;

  const sync = repeatServiceDoneGateMessage({ lead, prevMeta, nextMeta });
  if (sync) return sync;

  try {
    const [flagged] = await attachRepeatCustomerFlags(db, [lead]);
    const phoneSuggests =
      Boolean(flagged?.repeat_customer) && !importedRepeatChecked({ ...lead, coupon_meta: prevMeta });
    return repeatServiceDoneGateMessage({ lead, prevMeta, nextMeta, phoneSuggestsRepeat: phoneSuggests });
  } catch {
    return null;
  }
}