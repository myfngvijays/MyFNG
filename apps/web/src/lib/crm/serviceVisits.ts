/** Service dates on one lead. Every finished service is kept; a new one never replaces the last. */

export function isCrmServiceDoneResult(value: unknown): boolean {
  const v = String(value || '').trim().toUpperCase();
  return v === 'SERVICE_DONE' || v === 'COMPLETED';
}

export const SERVICE_COMPLETION_META_KEYS = [
  'service_done_at',
  'service_visits',
  'service_done_api_at',
  'service_done_api_sent_at',
  'service_done_api_visit_at',
  'service_done_api_status',
  'service_done_api_error',
  'service_done_api_workshop_id',
  'last_service_done_date',
  'service_done_reconfirm',
] as const;

/** Remove service-done + autocare stamps so the lead can be marked Service Done again. */
export function stripServiceCompletionFromMeta(meta: Record<string, any>): Record<string, any> {
  const out = { ...meta };
  for (const k of SERVICE_COMPLETION_META_KEYS) delete out[k];
  return out;
}

export function todayIstYmd(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
}

export function dayYmd(value: unknown): string {
  return String(value || '').trim().slice(0, 10);
}

/** `coupon_meta.service_done_at` (YYYY-MM-DD) → workshop-lead `service_done` string in IST. */
export function serviceDoneIstLabel(ymd: string): string {
  const d = dayYmd(ymd);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return '';
  const [y, m, day] = d.split('-').map((x) => parseInt(x, 10));
  const dt = new Date(Date.UTC(y, m - 1, day, 6, 30, 0));
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })
    .format(dt)
    .replace(',', '');
}

function day(value: unknown): string {
  return dayYmd(value);
}

/** Every service date stored on one lead row (meta + import), newest first. */
export function collectServiceDatesFromLead(lead: Record<string, any> | null | undefined): string[] {
  if (!lead) return [];
  const meta = lead.coupon_meta && typeof lead.coupon_meta === 'object' ? lead.coupon_meta : {};
  const set = new Set<string>();
  for (const d of listPriorServiceYmds(meta)) set.add(d);
  const bag = lead.meta && typeof lead.meta === 'object' ? lead.meta : {};
  const imported =
    bag.import_fields && typeof bag.import_fields === 'object'
      ? (bag.import_fields as Record<string, unknown>)
      : {};
  for (const raw of [imported['Service Date'], imported['Service Done Date'], bag.service_date]) {
    const d = dayYmd(raw);
    if (d) set.add(d);
  }
  const crm = String(meta.last_call_result || '').toUpperCase();
  if (
    isCrmServiceDoneResult(crm) &&
    String(lead.status || '').toUpperCase() === 'COMPLETED'
  ) {
    const c = dayYmd(lead.completed_at);
    if (c) set.add(c);
  }
  return [...set].sort((a, b) => b.localeCompare(a));
}

/** All saved service dates on this lead (newest first), optional exclude (e.g. in-progress pick). */
export function listPriorServiceYmds(meta: Record<string, any>, excludeYmd?: string): string[] {
  const exclude = dayYmd(excludeYmd);
  const set = new Set<string>();
  for (const v of Array.isArray(meta?.service_visits) ? meta.service_visits : []) {
    const d = dayYmd(v?.service_done_at);
    if (d && d !== exclude) set.add(d);
  }
  for (const d of [meta?.service_done_at, meta?.service_done_api_visit_at]) {
    const day = dayYmd(d);
    if (day && day !== exclude) set.add(day);
  }
  return [...set].sort((a, b) => b.localeCompare(a));
}

/** Latest saved service date on this lead (for restore-after-WhatsApp flow). */
export function resolveCanonicalServiceDoneYmd(meta: Record<string, any> | null | undefined): string {
  if (!meta || typeof meta !== 'object') return '';
  const sent = dayYmd(meta.service_done_api_visit_at);
  if (sent) return sent;
  const cur = dayYmd(meta.service_done_at);
  if (cur) return cur;
  const visits = listPriorServiceYmds(meta);
  return visits[0] || '';
}

/** Previous completion on this lead (for repeat UI / re-service). */
export function deriveLastServiceDoneYmd(meta: Record<string, any>, newServiceYmd?: string): string {
  const newDay = dayYmd(newServiceYmd);
  const visits = Array.isArray(meta?.service_visits) ? meta.service_visits : [];
  const visitDays = visits.map((v) => dayYmd(v?.service_done_at)).filter(Boolean);
  let best = '';
  for (const d of visitDays) {
    if (d && d !== newDay && (!best || d > best)) best = d;
  }
  const sent = dayYmd(meta?.service_done_api_visit_at);
  if (sent && sent !== newDay && (!best || sent > best)) best = sent;
  const cur = dayYmd(meta?.service_done_at);
  if (cur && newDay && cur !== newDay && (!best || cur > best)) best = cur;
  return best;
}

function isDone(value: unknown): boolean {
  const v = String(value || '').trim().toUpperCase();
  return v === 'SERVICE_DONE' || v === 'COMPLETED';
}

/**
 * Call on every save with the lead's coupon_meta before and after.
 * Service done date is chosen in CRM (not defaulted). Earlier dates move to service_visits when a new one is saved.
 */
export function withServiceVisit<T extends Record<string, any>>(prev: Record<string, any> | null | undefined, next: T): T {
  const before: Record<string, any> = prev && typeof prev === 'object' ? prev : {};
  const visits: any[] = Array.isArray(before.service_visits) ? before.service_visits : [];
  const out: Record<string, any> = { ...next };
  if (visits.length || out.service_visits !== undefined) out.service_visits = visits;
  if (!isDone(out.last_call_result)) return out as T;
  if (out.service_done_reconfirm === true) {
    delete out.service_done_reconfirm;
    return out as T;
  }

  const oldDate = day(before.service_done_at);
  const newDate = day(out.service_done_at);
  if (!isDone(before.last_call_result)) {
    if (!newDate) out.service_done_at = null;
    else if (oldDate && oldDate !== newDate && !visits.some((v) => day(v?.service_done_at) === oldDate)) {
      out.service_visits = [...visits, { service_done_at: before.service_done_at }].slice(-50);
      out.last_service_done_date = oldDate;
    }
  } else if (oldDate && (!newDate || (newDate < oldDate && visits.some((v) => day(v?.service_done_at) === newDate)))) {
    out.service_done_at = before.service_done_at;
  }
  return out as T;
}
