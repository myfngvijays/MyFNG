export const REPEAT_REQUIRED_FOR_SERVICE_DONE =
  'Repeat customer — pehle "Repeat" mark karein, phir nayi service date select karke Service Done save karein.';

function truthyRepeat(value: unknown): boolean {
  if (value === true || value === 1) return true;
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  return raw === 'yes' || raw === 'true' || raw === '1' || raw === 'checked';
}

export function leadHasPriorServiceOnRecord(meta: Record<string, any> | null | undefined): boolean {
  if (!meta || typeof meta !== 'object') return false;
  const visits = Array.isArray(meta.service_visits) ? meta.service_visits : [];
  if (visits.length > 0) return true;
  if (String(meta.service_done_api_sent_at || '').trim()) return true;
  if (String(meta.service_done_api_visit_at || '').trim()) return true;
  return false;
}

export function repeatServiceDoneBlocked(
  prevMeta: Record<string, any>,
  nextMeta: Record<string, any>,
  formRepeat: boolean,
  phoneSuggestsRepeat: boolean,
): string | null {
  if (String(nextMeta.last_call_result || '').toUpperCase() !== 'SERVICE_DONE') return null;
  if (formRepeat || truthyRepeat(nextMeta.repeat_customer)) return null;
  const merged = { ...prevMeta, ...nextMeta };
  if (leadHasPriorServiceOnRecord(merged) || leadHasPriorServiceOnRecord(prevMeta)) {
    return REPEAT_REQUIRED_FOR_SERVICE_DONE;
  }
  if (phoneSuggestsRepeat && !formRepeat) return REPEAT_REQUIRED_FOR_SERVICE_DONE;
  return null;
}