import { ADMIN_CRM_STATUS_OPTIONS } from '@/lib/telecaller/leadDisplayStatus';

/** Human label for CRM disposition (`last_call_result` + optional stored `last_call_label`). */
export function crmDispositionDisplayLabel(
  resultId: string | null | undefined,
  labelHint?: string | null,
): string {
  const id = String(resultId || '').trim().toUpperCase();
  const hint = String(labelHint || '').trim();
  if (hint) {
    const opt = id ? ADMIN_CRM_STATUS_OPTIONS.find((o) => o.id === id) : null;
    if (!opt || opt.label !== hint || /^lost\s*·/i.test(hint) || /^other\s*·/i.test(hint)) return hint;
  }
  const opt = ADMIN_CRM_STATUS_OPTIONS.find((o) => o.id === id);
  if (opt) return opt.label;
  if (hint) return hint;
  if (!id) return '—';
  return id.replace(/_/g, ' ');
}

/** TeleCRM-style one-liner for profile_history / Activity tab title. */
export function crmStatusTransitionSummary(
  prevResult: string | null | undefined,
  nextResult: string | null | undefined,
  prevLabel?: string | null,
  nextLabel?: string | null,
): string | null {
  const prevId = String(prevResult || '').trim().toUpperCase();
  const nextId = String(nextResult || '').trim().toUpperCase();
  if (!nextId || prevId === nextId) return null;
  const from = crmDispositionDisplayLabel(prevId, prevLabel);
  const to = crmDispositionDisplayLabel(nextId, nextLabel);
  return `Status: ${from} → ${to}`;
}

export function summaryHasStatusTransition(summary: string): boolean {
  return String(summary || '')
    .split('\n')
    .map((line) => line.trim())
    .some((line) => /^status\s*:/i.test(line) || /^status changed from\b/i.test(line));
}

export function prependStatusTransitionLine(summary: string, statusLine: string | null | undefined): string {
  const line = String(statusLine || '').trim();
  if (!line) return String(summary || '').trim();
  if (summaryHasStatusTransition(summary)) return String(summary || '').trim();
  const rest = String(summary || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return [line, ...rest].join('\n');
}

export function isCrmStatusTransitionLine(line: string): boolean {
  const t = String(line || '').trim();
  return /^status\s*:/i.test(t) || /^status changed from\b/i.test(t);
}