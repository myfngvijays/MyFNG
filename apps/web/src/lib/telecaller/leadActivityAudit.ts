import { appendLeadProfileHistory } from '@/lib/service-lead-reopen';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';

/** TeleCRM-style: `LEADTAG : empty → Meta, App` */
export function formatLeadTagActivitySummary(beforeLabel: string, afterLabel: string): string | null {
  const before = String(beforeLabel || '').trim() || 'empty';
  const after = String(afterLabel || '').trim() || 'empty';
  if (before === after) return null;
  return `LEADTAG : ${before} → ${after}`;
}

export async function fetchLeadTagNamesLabel(
  supabaseAdmin: any,
  leadId: string,
): Promise<string> {
  const lead = String(leadId || '').trim();
  if (!lead) return '';

  const { data: maps } = await supabaseAdmin
    .from('crm_lead_tag_map')
    .select('tag_id, crm_lead_tags(name)')
    .eq('lead_id', lead);

  const names = (maps || [])
    .map((row: any) => String(row?.crm_lead_tags?.name || '').trim())
    .filter(Boolean);
  names.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  return names.join(', ');
}

export async function persistLeadProfileEvent(
  leadId: string,
  input: {
    event: string;
    summary: string;
    status?: string | null;
    remark?: string | null;
    previous_label?: string | null;
    by_id?: string | null;
    by_name?: string | null;
    at?: string;
  },
): Promise<void> {
  const id = String(leadId || '').trim();
  if (!id || !String(input.summary || '').trim()) return;

  const { supabaseAdmin } = getSupabaseAdmin();
  if (!supabaseAdmin) return;

  const { data: row } = await supabaseAdmin
    .from('service_leads')
    .select('coupon_meta')
    .eq('id', id)
    .maybeSingle();

  const at = input.at || new Date().toISOString();
  const nextMeta = appendLeadProfileHistory(
    row?.coupon_meta && typeof row.coupon_meta === 'object' ? (row.coupon_meta as Record<string, unknown>) : {},
    {
      at,
      event: input.event,
      summary: input.summary,
      status: input.status || null,
      remark: input.remark || null,
      previous_label: input.previous_label || null,
      ...(input.by_id
        ? { by_id: input.by_id, by_name: input.by_name || null, by: input.by_name || null }
        : {}),
    } as Parameters<typeof appendLeadProfileHistory>[1],
  );

  const { error } = await supabaseAdmin
    .from('service_leads')
    .update({ coupon_meta: nextMeta, updated_at: at })
    .eq('id', id);
  if (error) console.warn('[leadActivityAudit] persist failed', id, error.message);
}

export async function logLeadTagChangeActivity(
  leadId: string,
  beforeLabel: string,
  afterLabel: string,
  by?: { id?: string | null; name?: string | null },
): Promise<void> {
  const summary = formatLeadTagActivitySummary(beforeLabel, afterLabel);
  if (!summary) return;
  await persistLeadProfileEvent(leadId, {
    event: 'LEADTAG',
    summary,
    status: 'LEADTAG',
    by_id: by?.id || null,
    by_name: by?.name || null,
    previous_label: beforeLabel.trim() || 'empty',
  });
}

export function publicCrmApiUrl(path: string): string {
  const base = String(
    process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || 'https://www.myfng.in',
  )
    .trim()
    .replace(/\/+$/, '');
  const p = String(path || '').trim();
  if (!p) return base;
  return p.startsWith('http') ? p : `${base}${p.startsWith('/') ? p : `/${p}`}`;
}

const AUTOCARE_WORKSHOP_LEAD_URL =
  String(process.env.WORKSHOP_LEAD_API_URL || '').trim() ||
  'https://www.myfngautocare.com/admin/telecrmapi/workshop-lead.php';

export async function logAutocareServiceDoneActivity(
  leadId: string,
  input: {
    ok: boolean;
    httpStatus?: number | null;
    workshopName?: string | null;
    skipped?: string | null;
    error?: string | null;
    actorName?: string | null;
    actorId?: string | null;
  },
): Promise<void> {
  const skipped = String(input.skipped || '').trim();
  const workshop = String(input.workshopName || '').trim();
  const detail = skipped
    ? `Skipped · ${skipped}`
    : input.ok
      ? [`Workshop lead posted`, workshop ? `Workshop: ${workshop}` : null].filter(Boolean).join(' · ')
      : String(input.error || 'Request failed').trim();
  await logLeadApiRequestActivity(leadId, {
    label: 'MyFNG Autocare · Service Done',
    url: AUTOCARE_WORKSHOP_LEAD_URL,
    httpStatus: skipped ? 0 : Number(input.httpStatus) || (input.ok ? 200 : 0),
    ok: Boolean(input.ok && !skipped),
    detail,
    by_id: input.actorId || null,
    by_name: input.actorName || null,
  });
}

export async function logLeadApiRequestActivity(
  leadId: string,
  input: {
    label?: string;
    url?: string | null;
    httpStatus: number;
    ok: boolean;
    detail?: string | null;
    by_id?: string | null;
    by_name?: string | null;
  },
): Promise<void> {
  const name = String(input.label || 'API Request').trim();
  const code = Number(input.httpStatus) || 0;
  const url = String(input.url || '').trim();
  const statusLine = `Response Status: ${code}${input.ok ? '' : ' (failed)'}`;
  const summary = url
    ? [`API Request Sent at ${url}`, statusLine, input.detail ? String(input.detail).trim() : '']
        .filter(Boolean)
        .join('\n')
        .slice(0, 2000)
    : [`${name} ${code}`, input.detail].filter(Boolean).join(' · ').slice(0, 500);
  await persistLeadProfileEvent(leadId, {
    event: 'API_REQUEST',
    summary,
    status: input.ok ? 'OK' : 'FAILED',
    remark: url ? statusLine : input.detail || null,
    by_id: input.by_id || null,
    by_name: input.by_name || null,
  });
}

export async function logLeadAssignActivity(
  leadId: string,
  input: {
    fromName?: string | null;
    toName: string;
    mode?: string | null;
    source?: string | null;
  },
): Promise<void> {
  const to = String(input.toName || '').trim() || 'Telecaller';
  const from = String(input.fromName || '').trim();
  const summary = from
    ? `Lead reassigned to ${to}`
    : `Lead assigned to ${to}${input.mode === 'AUTO' ? ' (distribution)' : ''}`;
  const extra = [input.source, input.mode === 'AUTO' ? null : input.mode]
    .filter(Boolean)
    .join(' · ');
  await persistLeadProfileEvent(leadId, {
    event: 'LEAD_ASSIGNED',
    summary: extra ? `${summary}\n${extra}` : summary,
    status: 'ASSIGNED',
    previous_label: from || null,
  });
}

export async function resolveTelecallerDisplayName(supabaseAdmin: any, telecallerId: string): Promise<string> {
  const id = String(telecallerId || '').trim();
  if (!id) return '';
  const { data } = await supabaseAdmin.from('users_login').select('full_name').eq('id', id).maybeSingle();
  return String(data?.full_name || '').trim() || 'Telecaller';
}