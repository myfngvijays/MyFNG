/** Service dates on one lead. Every finished service is kept; a new one never replaces the last. */

export function todayIstYmd(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
}

function day(value: unknown): string {
  return String(value || '').trim().slice(0, 10);
}

function isDone(value: unknown): boolean {
  const v = String(value || '').trim().toUpperCase();
  return v === 'SERVICE_DONE' || v === 'COMPLETED';
}

/**
 * Call on every save with the lead's coupon_meta before and after.
 * Moving into Service Done again gets today's date unless a new date was chosen, and the earlier
 * date moves to service_visits. Screens that still hold the earlier date cannot put it back.
 */
export function withServiceVisit<T extends Record<string, any>>(prev: Record<string, any> | null | undefined, next: T): T {
  const before: Record<string, any> = prev && typeof prev === 'object' ? prev : {};
  const visits: any[] = Array.isArray(before.service_visits) ? before.service_visits : [];
  const out: Record<string, any> = { ...next };
  if (visits.length || out.service_visits !== undefined) out.service_visits = visits;
  if (!isDone(out.last_call_result)) return out as T;

  const oldDate = day(before.service_done_at);
  const newDate = day(out.service_done_at);
  if (!isDone(before.last_call_result)) {
    if (!newDate || newDate === oldDate) out.service_done_at = todayIstYmd();
    if (oldDate && oldDate !== day(out.service_done_at) && !visits.some((v) => day(v?.service_done_at) === oldDate)) {
      out.service_visits = [...visits, { service_done_at: before.service_done_at }].slice(-50);
    }
  } else if (oldDate && (!newDate || (newDate < oldDate && visits.some((v) => day(v?.service_done_at) === newDate)))) {
    out.service_done_at = before.service_done_at;
  }
  return out as T;
}
