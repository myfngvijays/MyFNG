export function todayIstYmd(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
}

export function dayYmd(value: unknown): string {
  return String(value || '').trim().slice(0, 10);
}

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

export function resolveCanonicalServiceDoneYmd(meta: Record<string, any> | null | undefined): string {
  if (!meta || typeof meta !== 'object') return '';
  const sent = dayYmd(meta.service_done_api_visit_at);
  if (sent) return sent;
  const cur = dayYmd(meta.service_done_at);
  if (cur) return cur;
  return listPriorServiceYmds(meta)[0] || '';
}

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