import { last10Phone, loadCustomerPhoneIndex } from '@/lib/customerPhoneIndex';
import { resolveCrmPermissionsForUser } from '@/lib/telecaller/resolveCrmPermissions';
import { leadSourceTag, leadSourceTagWithoutChannel } from '@/lib/telecaller/leadSourceTag';
import { NextRequest, NextResponse } from 'next/server';
import { createClientFromRequest } from '@/lib/supabase/server';
import { getRequestUser } from '@/lib/supabase/requestUser';
import { resolveUserProfile } from '@/lib/telecaller/resolveUserProfile';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { syncRecentWhatsAppInboundLeads } from '@/lib/whatsappAgents/inboundServiceLead';
import { dedupeLeadsByPhone, consolidateDuplicateLeadsByPhones } from '@/lib/service-lead-reopen';
import { normalizeCustomerPhone } from '@/lib/customer-service-leads';
import {
  extractInboundCustomerMessage,
  redactLeadSourceForTelecaller,
} from '@/lib/telecaller/redactLeadSource';
import {
  canSeeCrmMlDl,
  crmSeesAllLeads,
  isTelecallerCrmRole,
  normalizeRoleCode,
} from '@/lib/telecaller/crmRoles';
import {
  applyCrmLeadDateRange,
  applyCrmQueueStatusFilter,
  splitCrmStatusFilter,
  isCrmLeadLookupQuery,
  resolveCrmLeadOrderColumn,
} from '@/lib/telecaller/crmLeadFilters';
import { applyStuckRingingPatch } from '@/lib/telecaller/healLeadDispositions';
import {
  closeLeadFollowUps,
  crmLeadClosedForFollowUp,
  healStaleFollowUps,
} from '@/lib/telecaller/crmFollowUpClose';
import {
  computeServiceLeadOverview,
  enrichBookingLead,
  filterBookingLeads,
} from '@/lib/booking-lead-utils';
import { attachRepeatCustomerFlags } from '@/lib/crm/repeatCustomer';
import { attachMembershipFlags } from '@/lib/crm/membershipCustomer';

import { parseLeadConditions } from '@/lib/crm/leadConditions';
import { buildLeadConditionPlan, stripConditionKeys } from '@/lib/crm/leadConditionsServer';

/** City filter: one city (partial match) or several, comma-separated. */
function applyCityFilter(query: any, city: string) {
  const list = city
    .split(',')
    .map((c) => c.replace(/[%_(),]/g, ' ').trim())
    .filter(Boolean);
  if (!list.length) return query;
  if (list.length === 1) return query.ilike('city', `%${list[0]}%`);
  return query.or(list.map((c) => `city.ilike.%${c}%`).join(','));
}

/** Priority filter: one or several (HIGH,MEDIUM). */
function applyPriorityFilter(query: any, priority: string) {
  const list = priority
    .split(',')
    .map((p) => p.trim().toUpperCase())
    .filter(Boolean);
  if (!list.length) return query;
  return list.length === 1 ? query.eq('lead_priority', list[0]) : query.in('lead_priority', list);
}

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

function leadMessagePreview(lead: Record<string, any>): string | null {
  const meta = lead?.coupon_meta && typeof lead.coupon_meta === 'object' ? lead.coupon_meta : {};
  // Do not use meta_referral / ad headlines — telecallers must not see lead source creatives
  const fromMeta = extractInboundCustomerMessage(
    String(meta.last_inbound_message || meta.first_message || '').trim(),
  );
  if (fromMeta) return fromMeta;
  const fromProblem = extractInboundCustomerMessage(lead?.problem_description);
  if (fromProblem) return fromProblem;
  const fromDesc = extractInboundCustomerMessage(lead?.description);
  if (fromDesc) return fromDesc;
  return null;
}

/** Name, phone, lead number, or vehicle number. Spaces in a plate still match. */
function crmLeadSearchOr(q: string): string {
  const raw = String(q || '').trim().replace(/[%_,]/g, '');
  const compact = raw.replace(/[\s-]/g, '').toUpperCase();
  const digits = raw.replace(/\D/g, '');
  const phone10 = digits.length >= 10 ? digits.slice(-10) : '';
  const parts = [
    `customer_name.ilike.%${raw}%`,
    `customer_phone.ilike.%${raw}%`,
    `customer_alternate_phone.ilike.%${raw}%`,
    `lead_number.ilike.%${raw}%`,
    `vehicle_number.ilike.%${raw}%`,
  ];
  if (phone10 && phone10 !== raw) {
    parts.push(`customer_phone.ilike.%${phone10}%`);
    parts.push(`customer_alternate_phone.ilike.%${phone10}%`);
  }
  if (compact && compact !== raw.toUpperCase()) {
    parts.push(`vehicle_number.ilike.%${compact}%`);
  }
  if (compact.length >= 4 && compact.length <= 13 && /[0-9]/.test(compact) && /^[A-Z0-9]+$/.test(compact)) {
    parts.push(`vehicle_number.ilike.%${compact.split('').join('%')}%`);
  }
  return parts.join(',');
}

/**
 * GET /api/telecaller/crm/leads
 * Advanced filtered queue for Service leads.
 * Query: status, city, source, priority, workshop_id, from, to, q, filter, telecaller_id
 * Lead Manager / admins see all leads (optional telecaller_id filter).
 */
export async function GET(request: NextRequest) {
  try {
    const supabase = await createClientFromRequest(request);
    const auth = await getRequestUser(supabase, request);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.user;

    const { supabaseAdmin, error: adminError } = getSupabaseAdmin();
    const db = supabaseAdmin || supabase;
    if (!supabaseAdmin && adminError) {
      console.warn('[crm/leads] admin unavailable, using user client:', adminError);
    }

    const profile = await resolveUserProfile(supabase, user, supabaseAdmin);
    const teleCallerId = String(profile?.id || '').trim();
    if (!teleCallerId) return NextResponse.json({ error: 'Profile not found' }, { status: 404 });

    const roleCode = normalizeRoleCode((profile as { roles?: { role_code?: string } })?.roles?.role_code);
    if (!isTelecallerCrmRole(roleCode)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const seesAll = crmSeesAllLeads(roleCode);
    // "Lead from" column: managers always; telecallers per permission template.
    const canSeeLeadSource = seesAll
      ? true
      : (await resolveCrmPermissionsForUser(db, teleCallerId, roleCode).catch(() => null))?.permissions
          ?.view_lead_source !== false;

    // Never block the leads list on WhatsApp inbound sync (was ~10s+ per request).
    // Opt-in only: ?sync_wa=1
    if (request.nextUrl.searchParams.get('sync_wa') === '1') {
      try {
        await Promise.race([
          syncRecentWhatsAppInboundLeads({ hours: 6, limit: 40 }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('wa-sync-timeout')), 2500)),
        ]);
      } catch (syncErr) {
        console.warn('[crm/leads] whatsapp sync skipped', syncErr);
      }
    }

    const sp = request.nextUrl.searchParams;
    const status = sp.get('status');
    const city = sp.get('city');
    const priority = sp.get('priority');
    const workshopId = sp.get('workshop_id');
    const from = sp.get('from');
    const to = sp.get('to');
    const dateField = sp.get('date_field') || sp.get('dateField');
    const orderCol = resolveCrmLeadOrderColumn(dateField);
    const q = sp.get('q');
    const filter = sp.get('filter'); // new|interested|will_visit|booking_confirmed|in_service|service_done|lost|callback|incomplete|follow_up|booked|rejected|all
    const lostReason = String(sp.get('lost_reason') || '').trim();
    const otherReason = String(sp.get('other_reason') || '').trim();
    const statusReason = String(filter || '').toLowerCase() === 'other' ? otherReason : lostReason;
    const telecallerFilter = String(sp.get('telecaller_id') || '').trim();
    const unassignedOnly = sp.get('unassigned') === '1';
    const sourceFilter = seesAll ? String(sp.get('source') || 'ALL').trim().toUpperCase() : 'ALL';
    const couponFilter = seesAll ? String(sp.get('has_coupon') || 'ALL').trim().toUpperCase() : 'ALL';
    const triggerFilter = seesAll ? String(sp.get('trigger') || '').trim() : '';
    const hasRecording = sp.get('has_recording') === '1';
    const bookingFilterOn =
      seesAll && (sourceFilter !== 'ALL' || couponFilter !== 'ALL' || Boolean(triggerFilter));
    // Chart / export may request larger pages; list UI stays ≤100 for snappy paging
    const requestedLimit = parseInt(sp.get('limit') || '25', 10) || 25;
    const maxLimit = sp.get('for_chart') === '1' ? 1000 : 100;
    const pageSize = Math.min(Math.max(requestedLimit, 1), maxLimit);
    const page = Math.max(1, parseInt(sp.get('page') || '1', 10) || 1);
    const rangeFrom = (page - 1) * pageSize;
    const rangeTo = rangeFrom + pageSize - 1;
    const wantOverview = seesAll && sp.get('overview') === '1';

    const applyAssigneeScope = (query: any) => {
      if (seesAll) {
        if (unassignedOnly) return query.is('assigned_telecaller_id', null);
        if (telecallerFilter) return query.eq('assigned_telecaller_id', telecallerFilter);
        return query;
      }
      // Same as mobile TelecallerLeadsScreen: assigned to me, or created by me and not yet assigned.
      // Once a lead is transferred to someone else it leaves my list.
      return query.or(
        `assigned_telecaller_id.eq.${teleCallerId},and(created_by_id.eq.${teleCallerId},assigned_telecaller_id.is.null)`,
      );
    };

    const LEAD_LIST_SELECT = `
        id, lead_number, customer_name, customer_phone, status, city, pincode,
        customer_address, pickup_address, pickup_required, preferred_slot_start, preferred_slot_end,
        vehicle_year, vehicle_fuel_type, odometer_km, notes,
        lead_priority, is_incomplete, follow_up_required, next_follow_up_at, last_call_at,
        total_calls, workshop_id, created_at, updated_at, coupon_code, coupon_meta, meta, payment_mode,
        vehicle_make, vehicle_model, vehicle_number, service_type, estimated_amount, problem_description,
        assigned_telecaller_id, lead_source, created_from,
        workshop:workshops(id, name, city),
        assigned_telecaller:users_login!assigned_telecaller_id(id, full_name, phone)
      `;
    const OVERVIEW_SELECT =
      'id, status, lead_source, created_from, coupon_code, coupon_meta';

    const listSelect =
      hasRecording && !wantOverview
        ? `${LEAD_LIST_SELECT}, recordings:telecaller_call_logs!inner(id, call_recording_url)`
        : wantOverview
          ? OVERVIEW_SELECT
          : LEAD_LIST_SELECT;
    // "+ Add condition" filters (fields + activities), sent as JSON.
    const conditionPlan = await buildLeadConditionPlan(db, parseLeadConditions(sp.get('conditions')));

    // Source tiles: count every lead matching the list filters (not capped at one 1000-row page).
    // The source filter itself is left out — the tiles are the per-source split of the current view.
    if (wantOverview) {
      const OVERVIEW_PAGE = 1000;
      const OVERVIEW_MAX_PAGES = 60;
      const overviewPage = (pageIndex: number) => {
        let oq = db.from('service_leads').select(OVERVIEW_SELECT + conditionPlan.select);
        oq = applyAssigneeScope(oq).order(orderCol, { ascending: false }).order('id', { ascending: false });
        oq = oq.is('deleted_at', null);
        if (status) oq = oq.eq('status', status.toUpperCase());
        if (city) oq = applyCityFilter(oq, city);
        if (priority) oq = applyPriorityFilter(oq, priority);
        if (workshopId) oq = oq.eq('workshop_id', workshopId);
        if (!hasRecording) oq = applyCrmLeadDateRange(oq, filter, from, to, dateField);
        oq = applyCrmQueueStatusFilter(oq, filter, statusReason, otherReason);
        oq = conditionPlan.apply(oq);
        if (q) oq = oq.or(crmLeadSearchOr(q));
        return oq.range(pageIndex * OVERVIEW_PAGE, pageIndex * OVERVIEW_PAGE + OVERVIEW_PAGE - 1);
      };
      let all: any[] = [];
      for (let pageIndex = 0; pageIndex < OVERVIEW_MAX_PAGES; pageIndex += 5) {
        const batch = await Promise.all(
          [0, 1, 2, 3, 4].map((k) => overviewPage(pageIndex + k)),
        );
        let done = false;
        for (const res of batch) {
          if (res.error) return NextResponse.json({ error: res.error.message }, { status: 400 });
          const rows = (res.data || []) as any[];
          all = all.concat(rows);
          if (rows.length < OVERVIEW_PAGE) done = true;
        }
        if (done) break;
      }
      let scoped: Record<string, any>[] = stripConditionKeys(all, conditionPlan.aliases).map((row: any) =>
        enrichBookingLead(row),
      );
      if (couponFilter !== 'ALL') scoped = filterBookingLeads(scoped, { source: 'ALL', hasCoupon: couponFilter });
      if (triggerFilter) {
        scoped = scoped.filter((row: any) => {
          const meta = row?.coupon_meta && typeof row.coupon_meta === 'object' ? row.coupon_meta : {};
          const id = String(meta.message_trigger_id || '').trim();
          const label = String(meta.message_trigger_label || '').trim();
          if (triggerFilter === 'NONE') return !id && !label;
          return id === triggerFilter || label === triggerFilter;
        });
      }
      return NextResponse.json({
        success: true,
        overview: computeServiceLeadOverview(scoped),
        total: scoped.length,
      });
    }
    let query = db.from('service_leads').select(listSelect + conditionPlan.select, {
      count: wantOverview ? undefined : 'exact',
    });
    if (hasRecording && !wantOverview) {
      query = query.not('recordings.call_recording_url', 'is', null);
    }
    query = applyAssigneeScope(query).order(orderCol, { ascending: false });
    if (wantOverview || bookingFilterOn) {
      query = query.limit(wantOverview ? 4000 : 2000);
    } else {
      query = query.range(rangeFrom, rangeTo);
    }

    // Soft-deleted hide (ignore if column missing — query will fail and we retry below)
    query = query.is('deleted_at', null);

    const searching = isCrmLeadLookupQuery(q);
    if (status) query = query.eq('status', status.toUpperCase());
    if (city) query = applyCityFilter(query, city);
    // Intentionally ignore `source` filter — telecallers must not segment by lead origin
    if (priority) query = applyPriorityFilter(query, priority);
    if (workshopId) query = query.eq('workshop_id', workshopId);
    if (!hasRecording) query = applyCrmLeadDateRange(query, filter, from, to, dateField);
    query = applyCrmQueueStatusFilter(query, filter, statusReason, otherReason);
    query = conditionPlan.apply(query);

    if (q) {
      query = query.or(crmLeadSearchOr(q));
    }

    let { data, error, count } = await query;

    if (error && /deleted_at/i.test(String(error.message || ''))) {
      // Retry without soft-delete filter for older schemas
      let retry = db.from('service_leads').select(listSelect + conditionPlan.select, {
        count: wantOverview ? undefined : 'exact',
      });
      if (hasRecording && !wantOverview) {
        retry = retry.not('recordings.call_recording_url', 'is', null);
      }
      retry = applyAssigneeScope(retry).order(orderCol, { ascending: false });
      if (wantOverview || bookingFilterOn) {
        retry = retry.limit(wantOverview ? 4000 : 2000);
      } else {
        retry = retry.range(rangeFrom, rangeTo);
      }

      if (status) retry = retry.eq('status', status.toUpperCase());
      if (city) retry = applyCityFilter(retry, city);
      if (priority) retry = applyPriorityFilter(retry, priority);
      if (workshopId) retry = retry.eq('workshop_id', workshopId);
      if (!hasRecording) retry = applyCrmLeadDateRange(retry, filter, from, to, dateField);
      retry = applyCrmQueueStatusFilter(retry, filter, statusReason, otherReason);
      retry = conditionPlan.apply(retry);
      if (q) {
        retry = retry.or(crmLeadSearchOr(q));
      }
      ({ data, error, count } = await retry);
    }

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    if (wantOverview) {
      const scoped = stripConditionKeys((data || []) as any[], conditionPlan.aliases).map((row: any) => enrichBookingLead(row));
      return NextResponse.json({
        success: true,
        overview: computeServiceLeadOverview(scoped),
        total: scoped.length,
      });
    }

    let rows = stripConditionKeys((data || []) as any[], conditionPlan.aliases).map((row: any) => {
      if (!row || typeof row !== 'object' || !('recordings' in row)) return row;
      const { recordings: _recordings, ...rest } = row;
      return rest;
    });
    // Skip full healLeadDispositions on list (extra call-log queries). Ringing-from-activity is cheap.
    try {
      const ringingWrites: Array<Promise<unknown>> = [];
      rows = rows.filter((row: any) => {
        const patch = applyStuckRingingPatch(row);
        if (!patch) return true;
        ringingWrites.push(db.from('service_leads').update(patch).eq('id', row.id));
        // Healed to Ringing → leaves a Fresh-only view (stays when Ringing is also picked).
        const picked = splitCrmStatusFilter(filter);
        if (picked.some((id) => id === 'new' || id === 'fresh') && !picked.includes('ringing')) return false;
        return true;
      });
      if (ringingWrites.length) void Promise.allSettled(ringingWrites);
    } catch (ringErr) {
      console.warn('[crm/leads] ringing activity heal skipped', ringErr);
    }

    // Same phone → keep latest lead in-memory. DB merge is opt-in (writes on GET made the list hang).
    if (request.nextUrl.searchParams.get('heal_dupes') === '1') {
      try {
        const phones = Array.from(
          new Set(
            rows
              .map((r: any) => normalizeCustomerPhone(r?.customer_phone))
              .filter(Boolean),
          ),
        );
        if (phones.length) {
          const { deletedIds, winnerMetaById } = await consolidateDuplicateLeadsByPhones(db, phones);
          if (deletedIds.length) {
            const gone = new Set(deletedIds);
            rows = rows
              .filter((r: any) => !gone.has(String(r.id)))
              .map((r: any) => {
                const meta = winnerMetaById.get(String(r.id));
                return meta ? { ...r, coupon_meta: meta } : r;
              });
          }
        }
      } catch (mergeErr) {
        console.warn('[crm/leads] phone duplicate consolidate skipped', mergeErr);
      }
    }

    const deduped = dedupeLeadsByPhone(rows);

    // Attach next pending reminder / follow-up per lead (for list cards)
    const reminderByLead = new Map<
      string,
      { at: string; reason: string | null; type: string | null }
    >();
    try {
      const ids = deduped.map((r: any) => r.id).filter(Boolean);
      if (ids.length) {
        const { data: fus } = await db
          .from('telecaller_follow_ups')
          .select('lead_id, scheduled_time, reason, follow_up_type, status')
          .in('lead_id', ids)
          .eq('status', 'PENDING')
          .order('scheduled_time', { ascending: true })
          .limit(Math.min(ids.length * 3, 400));
        for (const fu of fus || []) {
          const lid = String(fu.lead_id || '');
          if (!lid || reminderByLead.has(lid)) continue;
          reminderByLead.set(lid, {
            at: String(fu.scheduled_time || ''),
            reason: fu.reason ? String(fu.reason) : null,
            type: fu.follow_up_type ? String(fu.follow_up_type) : null,
          });
        }
      }
    } catch (remErr) {
      console.warn('[crm/leads] reminder attach skipped', remErr);
    }

    const closedHeal: Array<Promise<unknown>> = [];
    for (const row of deduped) {
      if (!crmLeadClosedForFollowUp(row)) continue;
      if (!reminderByLead.has(String(row.id)) && !row.follow_up_required && !row.next_follow_up_at) {
        continue;
      }
      reminderByLead.delete(String(row.id));
      row.follow_up_required = false;
      row.next_follow_up_at = null;
      closedHeal.push(
        closeLeadFollowUps(db, String(row.id), {
          note: 'Auto-closed — lead already In Service / Service Done / Lost',
        }),
      );
    }
    if (closedHeal.length) void Promise.allSettled(closedHeal);

    let visible = deduped;
    const followFilter = String(filter || '').trim().toLowerCase();
    if (followFilter === 'callback' || followFilter === 'followup' || followFilter === 'follow_up') {
      visible = deduped.filter((row: any) => !crmLeadClosedForFollowUp(row));
    }

    const leads = visible.map((row: any) => {
      const hist = Array.isArray(row?.coupon_meta?.profile_history)
        ? row.coupon_meta.profile_history
        : [];
      const preview = leadMessagePreview(row);
      const isWhatsappInbound = Boolean(row?.coupon_meta?.whatsapp_inbound);
      const fromFu = reminderByLead.get(String(row.id));
      const nextAt = fromFu?.at || row.next_follow_up_at || null;
      return seesAll
        ? {
            ...enrichBookingLead(row),
            lead_from: leadSourceTag(row),
            assigned_telecaller_name:
              row?.assigned_telecaller?.full_name ||
              row?.assigned_telecaller_name ||
              null,
            message_preview: preview,
            history_preview: hist.slice(0, 3),
            is_whatsapp_lead: isWhatsappInbound,
            reminder: nextAt
              ? {
                  at: nextAt,
                  reason: fromFu?.reason || null,
                  type: fromFu?.type || null,
                  overdue: new Date(nextAt).getTime() < Date.now(),
                }
              : null,
          }
        : redactLeadSourceForTelecaller({
            ...row,
            // Built before redaction (lead_source / created_from are blanked below).
            lead_from: canSeeLeadSource ? leadSourceTag(row) : leadSourceTagWithoutChannel(row),
            assigned_telecaller_name:
              row?.assigned_telecaller?.full_name ||
              row?.assigned_telecaller_name ||
              null,
            message_preview: preview,
            history_preview: hist.slice(0, 3),
            is_whatsapp_lead: isWhatsappInbound,
            reminder: nextAt
              ? {
                  at: nextAt,
                  reason: fromFu?.reason || null,
                  type: fromFu?.type || null,
                  overdue: new Date(nextAt).getTime() < Date.now(),
                }
              : null,
          });
    });

    // "App user" badge: lead phone is a registered MyFNG app / website customer.
    // Managers get the customer id (link to App Customers); telecallers only get the flag.
    let custIndex: Awaited<ReturnType<typeof loadCustomerPhoneIndex>> | null = null;
    try {
      custIndex = await loadCustomerPhoneIndex(db);
    } catch (err) {
      console.warn('[crm/leads] app customer lookup skipped', err);
    }
    const withAppCustomer = (lead: any) => {
      const hit = custIndex?.get(last10Phone(lead?.customer_phone));
      if (!hit) return lead;
      return {
        ...lead,
        is_app_customer: true,
        app_customer_platform: hit.app_platform,
        ...(seesAll ? { app_customer_id: hit.id } : {}),
      };
    };
    let scoped = leads.map(withAppCustomer);
    if (bookingFilterOn) {
      scoped = filterBookingLeads(scoped, {
        source: sourceFilter,
        hasCoupon: couponFilter,
      });
      if (triggerFilter) {
        scoped = scoped.filter((row: any) => {
          const meta = row?.coupon_meta && typeof row.coupon_meta === 'object' ? row.coupon_meta : {};
          const id = String(meta.message_trigger_id || '').trim();
          const label = String(meta.message_trigger_label || '').trim();
          if (triggerFilter === 'NONE') return !id && !label;
          return id === triggerFilter || label === triggerFilter;
        });
      }
    }

    const filteredTotal = bookingFilterOn ? scoped.length : typeof count === 'number' ? count : scoped.length;
    const paged = bookingFilterOn ? scoped.slice(rangeFrom, rangeFrom + pageSize) : scoped;

    const scoreByLead = new Map<
      string,
      { conversion_score: number; temperature: string; ghost_risk: number; best_call_label: string | null }
    >();
    try {
      const scoreIds = canSeeCrmMlDl(roleCode) ? paged.map((r: any) => r.id).filter(Boolean) : [];
      if (scoreIds.length) {
        const { data: scoreRows } = await db
          .from('telecaller_lead_scores')
          .select('lead_id, conversion_score, temperature, ghost_risk, best_call_label')
          .in('lead_id', scoreIds);
        for (const row of scoreRows || []) {
          scoreByLead.set(String(row.lead_id), {
            conversion_score: Number(row.conversion_score) || 0,
            temperature: String(row.temperature || 'warm'),
            ghost_risk: Number(row.ghost_risk) || 0,
            best_call_label: row.best_call_label || null,
          });
        }
      }
    } catch {
      /* table may be missing until 354 */
    }

    const leadsWithScores = paged.map((row: any) => {
      const ml = scoreByLead.get(String(row.id));
      return ml ? { ...row, ml_score: ml } : row;
    });

    let leadsWithRepeat = leadsWithScores;
    try {
      leadsWithRepeat = await attachRepeatCustomerFlags(db, leadsWithScores);
    } catch (repeatErr) {
      console.warn('[crm/leads] repeat customer skipped', repeatErr);
    }
    try {
      leadsWithRepeat = await attachMembershipFlags(db, leadsWithRepeat);
    } catch (memberErr) {
      console.warn('[crm/leads] membership flag skipped', memberErr);
    }

    void healStaleFollowUps(db, {
      telecallerId: seesAll ? telecallerFilter || null : teleCallerId,
      completedBy: teleCallerId,
    }).catch((fuHealErr) => {
      console.warn('[crm/leads] stale follow-up heal skipped', fuHealErr);
    });

    let notCalled = 0;
    if (!wantOverview && !searching) {
      try {
        let notCalledQuery = db
          .from('service_leads')
          .select('id', { count: 'exact', head: true })
          .is('deleted_at', null)
          .is('last_call_at', null);
        notCalledQuery = applyAssigneeScope(notCalledQuery);
        notCalledQuery = applyCrmLeadDateRange(notCalledQuery, null, from, to, dateField);
        const notCalledRes = await notCalledQuery;
        if (!notCalledRes.error && typeof notCalledRes.count === 'number') {
          notCalled = notCalledRes.count;
        }
      } catch {
        /* count is optional */
      }
    }

    let scopeTotal = filteredTotal;
    if (!searching && filter && filter !== 'all') {
      let scopeQuery = db
        .from('service_leads')
        .select(`id${conditionPlan.select}`, { count: 'exact', head: true })
        .is('deleted_at', null);
      scopeQuery = applyAssigneeScope(scopeQuery);
      scopeQuery = conditionPlan.apply(scopeQuery);
      if (city) scopeQuery = applyCityFilter(scopeQuery, city);
      if (priority) scopeQuery = applyPriorityFilter(scopeQuery, priority);
      if (workshopId) scopeQuery = scopeQuery.eq('workshop_id', workshopId);
      scopeQuery = applyCrmLeadDateRange(scopeQuery, null, from, to, dateField);
      const scopeRes = await scopeQuery;
      if (!scopeRes.error && typeof scopeRes.count === 'number') scopeTotal = scopeRes.count;
    }

    return NextResponse.json({
      success: true,
      leads: leadsWithRepeat,
      total: filteredTotal,
      scope_total: scopeTotal,
      not_called: notCalled,
      page,
      page_size: pageSize,
      scope: seesAll ? 'all' : 'mine',
      assigned_telecaller_id: seesAll ? null : teleCallerId,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Failed' }, { status: 500 });
  }
}
