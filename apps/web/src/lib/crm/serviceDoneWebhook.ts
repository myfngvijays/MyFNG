import 'server-only';
import {
  allowAnotherServiceDoneApi,
  alreadySentThisServiceVisit,
  applyWorkshopLeadPhpPayload,
  becameServiceDone,
  needsServiceDoneApiSend,
  priorWorkshopApiSent,
  serviceDoneVisitKey,
  workshopLeadCanonicalFields,
} from '@/lib/crm/serviceDoneResend';
import { serviceDoneIstLabel } from '@/lib/crm/serviceVisits';
import { hasApiTemplate, normalizeCrmResult, runApiTemplatesForStatusChange } from '@/lib/crm/apiTemplates';
import { logAutocareServiceDoneActivity } from '@/lib/telecaller/leadActivityAudit';

/**
 * Lead marked "Service Done" → POST it to the workshop-leads panel on the website
 * (same endpoint + JSON as TeleCRM's "Workshop-leads" API template).
 *
 * Fallback only: once a "Service Done" template exists in Settings → API Templates, that is used
 * instead and these env vars are not needed.
 *
 * Env:
 *   WORKSHOP_LEAD_API_URL    default https://www.myfngautocare.com/admin/telecrmapi/workshop-lead.php
 *   WORKSHOP_LEAD_API_TOKEN  Bearer token (same as in the TeleCRM template). Not set → nothing is sent.
 *
 * Fire-and-forget from the save routes: never blocks or fails a status save.
 * Result is stamped on the lead (coupon_meta.service_done_api_*), which also stops double sends.
 */

const DEFAULT_URL = 'https://www.myfngautocare.com/admin/telecrmapi/workshop-lead.php';
const TIMEOUT_MS = 10_000;
/** Two save paths can fire for one click; ignore a second send within this window. */
const DEDUPE_MS = 5 * 60_000;

export function isServiceDoneResult(value: unknown): boolean {
  const v = String(value || '').trim().toUpperCase();
  return v === 'SERVICE_DONE' || v === 'COMPLETED';
}

export { becameServiceDone } from '@/lib/crm/serviceDoneResend';

function istDateTime(d = new Date()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })
    .format(d)
    .replace(',', '');
}

function str(v: unknown) {
  return String(v ?? '').trim();
}

function appUrl() {
  return (
    str(process.env.NEXT_PUBLIC_APP_URL) ||
    str(process.env.NEXT_PUBLIC_SITE_URL) ||
    'https://myfng.in'
  ).replace(/\/+$/, '');
}

/** Same keys as the TeleCRM "Workshop-leads" template payload. */
export function buildWorkshopLeadPayload(
  lead: Record<string, any>,
  opts: { workshopName?: string | null; assigneeEmail?: string | null; actorName?: string | null },
) {
  const doneYmd = str((lead.coupon_meta as any)?.service_done_at).slice(0, 10);
  const doneAt =
    doneYmd && !Number.isNaN(Date.parse(doneYmd)) ? new Date(`${doneYmd}T12:00:00+05:30`) : new Date();
  const serviceDoneLabel = serviceDoneIstLabel(doneYmd) || istDateTime(doneAt);
  return {
    ...workshopLeadCanonicalFields(lead, {
      workshopName: opts.workshopName,
      assigneeEmail: opts.assigneeEmail,
    }),
    status: 'Converted - Service Done',
    lead_link: `${appUrl()}/dashboard/super_admin/bookings?lead=${encodeURIComponent(str(lead.lead_number) || str(lead.id))}`,
    service_done: serviceDoneLabel,
    system_note: `Service Done${opts.actorName ? ` by ${opts.actorName}` : ''} · MyFNG ${str(lead.lead_number)}`.trim(),
  };
}

export async function sendServiceDoneToWorkshopPanel(
  db: any,
  leadId: string,
  opts: { actorName?: string | null } = {},
): Promise<{ ok: boolean; skipped?: string; error?: string; status?: number }> {
  const token = str(process.env.WORKSHOP_LEAD_API_TOKEN);
  if (!token) return { ok: false, skipped: 'WORKSHOP_LEAD_API_TOKEN not set' };
  const url = str(process.env.WORKSHOP_LEAD_API_URL) || DEFAULT_URL;

  const { data: lead, error } = await db
    .from('service_leads')
    .select(
      `id, lead_number, customer_name, customer_phone, customer_address, pickup_address, pickup_required,
       city, pincode, vehicle_make, vehicle_model, vehicle_number, service_type, notes, status, meta, coupon_meta,
       workshop_id, assigned_telecaller_id`,
    )
    .eq('id', leadId)
    .maybeSingle();
  if (error || !lead) return { ok: false, error: error?.message || 'lead not found' };

  const meta: Record<string, any> =
    lead.coupon_meta && typeof lead.coupon_meta === 'object' ? { ...lead.coupon_meta } : {};
  const logAutocare = async (patch: Parameters<typeof logAutocareServiceDoneActivity>[1]) => {
    const wsName =
      patch.workshopName ||
      (lead.workshop_id
        ? String(
            (
              await db.from('workshops').select('name').eq('id', lead.workshop_id).maybeSingle()
            ).data?.name || '',
          ).trim()
        : '');
    void logAutocareServiceDoneActivity(leadId, {
      ...patch,
      workshopName: wsName || patch.workshopName || null,
      actorId: String(lead.assigned_telecaller_id || '').trim() || null,
    }).catch(() => undefined);
  };

  if (!isServiceDoneResult(meta.last_call_result) && !isServiceDoneResult(lead.status)) {
    await logAutocare({ ok: false, skipped: 'lead is not Service Done', actorName: opts.actorName || null });
    return { ok: false, skipped: 'lead is not Service Done' };
  }
  const allowResend = allowAnotherServiceDoneApi(lead, meta);
  const workshopResend =
    priorWorkshopApiSent(meta) &&
    str(lead.workshop_id) &&
    str(meta.service_done_api_workshop_id) &&
    str(lead.workshop_id) !== str(meta.service_done_api_workshop_id);
  if (allowResend && alreadySentThisServiceVisit(meta) && !workshopResend) {
    await logAutocare({
      ok: true,
      skipped: 'already sent for this service date',
      actorName: opts.actorName || null,
    });
    return { ok: true, skipped: 'already sent for this service date' };
  }
  const lastSent = Date.parse(str(meta.service_done_api_at));
  if (!allowResend && Number.isFinite(lastSent) && Date.now() - lastSent < DEDUPE_MS) {
    await logAutocare({ ok: true, skipped: 'already sent', actorName: opts.actorName || null });
    return { ok: true, skipped: 'already sent' };
  }

  const [ws, tc] = await Promise.all([
    lead.workshop_id
      ? db.from('workshops').select('name').eq('id', lead.workshop_id).maybeSingle()
      : Promise.resolve({ data: null }),
    lead.assigned_telecaller_id
      ? db.from('users_login').select('email').eq('id', lead.assigned_telecaller_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const payload = applyWorkshopLeadPhpPayload(
    buildWorkshopLeadPayload(lead, {
      workshopName: ws?.data?.name || null,
      assigneeEmail: tc?.data?.email || null,
      actorName: opts.actorName || null,
    }) as Record<string, unknown>,
    lead,
    { workshopName: ws?.data?.name || null, assigneeEmail: tc?.data?.email || null },
  );

  // Claim the send first so a parallel save path does not post it twice.
  const nowIso = new Date().toISOString();
  await db
    .from('service_leads')
    .update({ coupon_meta: { ...meta, service_done_api_at: nowIso, service_done_api_error: null } })
    .eq('id', leadId);

  let result: { ok: boolean; error?: string; status?: number };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));
    const text = await res.text().catch(() => '');
    result = res.ok
      ? { ok: true, status: res.status }
      : { ok: false, status: res.status, error: `HTTP ${res.status} ${text.slice(0, 200)}`.trim() };
  } catch (e: any) {
    result = { ok: false, error: e?.name === 'AbortError' ? 'timeout' : e?.message || 'request failed' };
  }

  // Record the outcome (re-read meta so we do not clobber edits made meanwhile).
  try {
    const { data: fresh } = await db.from('service_leads').select('coupon_meta').eq('id', leadId).maybeSingle();
    const freshMeta: Record<string, any> =
      fresh?.coupon_meta && typeof fresh.coupon_meta === 'object' ? { ...fresh.coupon_meta } : {};
    freshMeta.service_done_api_at = result.ok ? nowIso : null; // failed → allow a retry on next save
    freshMeta.service_done_api_status = result.status ?? null;
    freshMeta.service_done_api_error = result.ok ? null : result.error || 'failed';
    if (result.ok) {
      freshMeta.service_done_api_sent_at = nowIso;
      const vk = serviceDoneVisitKey(freshMeta);
      if (vk) freshMeta.service_done_api_visit_at = vk;
      if (str(lead.workshop_id)) freshMeta.service_done_api_workshop_id = str(lead.workshop_id);
    }
    await db.from('service_leads').update({ coupon_meta: freshMeta }).eq('id', leadId);
  } catch {
    /* stamp is best-effort */
  }

  await logAutocare({
    ok: result.ok,
    httpStatus: result.status,
    workshopName: ws?.data?.name || null,
    error: result.error || null,
    actorName: opts.actorName || null,
  });

  if (!result.ok) console.warn('[service-done webhook] failed', leadId, result.error);
  return result;
}

/**
 * Fire-and-forget from every lead save path: the lead moved prev → next.
 * Runs the API Templates set up in the panel for `next`. For Service Done, when no
 * template exists yet (or the table is not created), falls back to the env-configured
 * workshop-leads sender above.
 */
export function queueLeadStatusApis(
  db: any,
  leadId: string,
  prevResult: unknown,
  nextResult: unknown,
  actorName?: string | null,
  opts?: { skipServiceDoneApi?: boolean; prevLead?: Record<string, any> | null },
) {
  const prev = normalizeCrmResult(prevResult);
  const next = normalizeCrmResult(nextResult);
  if (!next) return;
  void (async () => {
    let matched: number | null = 0;
    let fired = 0;
    if (prev !== next) {
      ({ matched, fired } = await runApiTemplatesForStatusChange(db, leadId, prev, next, {
        name: actorName || null,
      }));
    }
    const { data: freshRow } = await db
      .from('service_leads')
      .select('coupon_meta, customer_phone, meta, lead_number')
      .eq('id', leadId)
      .maybeSingle();
    const freshMeta =
      freshRow?.coupon_meta && typeof freshRow.coupon_meta === 'object' ? freshRow.coupon_meta : {};
    const wantServiceDone = needsServiceDoneApiSend(prev, next, freshMeta, freshRow || {}, opts);
    if (prev === next) {
      if (!wantServiceDone) return;
      ({ matched, fired } = await runApiTemplatesForStatusChange(db, leadId, prev, next, {
        name: actorName || null,
      }));
    }
    if (!wantServiceDone) return;
    if (fired > 0) return;
    const hasTpl = await hasApiTemplate(db, 'SERVICE_DONE');
    if (!hasTpl || matched === 0 || matched === null || (matched > 0 && fired === 0)) {
      await sendServiceDoneToWorkshopPanel(db, leadId, { actorName });
    }
  })().catch((e) => console.warn('[lead-status apis] error', leadId, e?.message || e));
}
