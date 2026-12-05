import { NextRequest, NextResponse } from 'next/server';
import { createClientFromRequest } from '@/lib/supabase/server';
import { getRequestUser } from '@/lib/supabase/requestUser';
import { resolveUserProfile } from '@/lib/telecaller/resolveUserProfile';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import {
  crmSeesAllLeads,
  isTelecallerCrmRole,
  normalizeRoleCode,
} from '@/lib/telecaller/crmRoles';
import { applyCrmNewLeadFilter, excludeReopenedFresh } from '@/lib/telecaller/crmLeadFilters';
import { healStuckRingingFromActivity } from '@/lib/telecaller/healLeadDispositions';
import { healStaleFollowUps } from '@/lib/telecaller/crmFollowUpClose';
import { aggregateTelecallerLeadOps } from '@/lib/telecaller/telecallerLeadOpsAggregate';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function runInChunks<T>(fns: Array<() => Promise<T>>, chunkSize = 12): Promise<T[]> {
  const results: T[] = [];
  for (let i = 0; i < fns.length; i += chunkSize) {
    const chunk = await Promise.all(fns.slice(i, i + chunkSize).map((fn) => fn()));
    results.push(...chunk);
  }
  return results;
}

function countOf(
  res: { count?: number | null; error?: { message?: string } | null } | null | undefined,
  errors: string[],
) {
  if (res?.error) {
    errors.push(String(res.error.message || 'count failed'));
    return null;
  }
  return Number(res?.count || 0);
}

function n(v: number | null | undefined) {
  return v == null ? 0 : v;
}

/** Soonest pending reminders: today and upcoming first, then the most recent overdue. */
async function loadNearestReminders(db: any, teleCallerId: string, seesAll: boolean, todayStartIso: string) {
  const select =
    'id, scheduled_time, reason, priority, lead_id, telecaller_id, lead:service_leads(id, customer_name, customer_phone, city, vehicle_make, vehicle_model, assigned_telecaller_id)';
  const scoped = (q: any) => (seesAll ? q : q.eq('telecaller_id', teleCallerId));
  const base = () => scoped(db.from('telecaller_follow_ups').select(select).eq('status', 'PENDING'));
  const [upcomingRes, recentRes] = await Promise.all([
    base().gte('scheduled_time', todayStartIso).order('scheduled_time', { ascending: true }).limit(8),
    base().lt('scheduled_time', todayStartIso).order('scheduled_time', { ascending: false }).limit(8),
  ]);
  const rows = [...(upcomingRes.data || []), ...(recentRes.data || [])];
  if (!seesAll) {
    const { data: leads } = await db
      .from('service_leads')
      .select('id')
      .eq('assigned_telecaller_id', teleCallerId)
      .is('deleted_at', null)
      .order('updated_at', { ascending: false })
      .limit(150);
    const ids = (leads || []).map((row: { id?: string }) => String(row.id || '')).filter(Boolean);
    if (ids.length) {
      const { data: extra } = await db
        .from('telecaller_follow_ups')
        .select(select)
        .eq('status', 'PENDING')
        .in('lead_id', ids)
        .gte('scheduled_time', todayStartIso)
        .order('scheduled_time', { ascending: true })
        .limit(8);
      rows.push(...(extra || []));
    }
  }
  const now = Date.now();
  const seen = new Set<string>();
  const nearest = rows
    .filter((row: { id?: string; telecaller_id?: string | null; lead?: { assigned_telecaller_id?: string | null } }) => {
      const id = String(row.id || '');
      if (!id || seen.has(id)) return false;
      seen.add(id);
      if (seesAll) return true;
      const owner = String(row.telecaller_id || '');
      const assigned = String(row.lead?.assigned_telecaller_id || '');
      return !owner || owner === teleCallerId || assigned === teleCallerId;
    })
    .sort(
      (a: { scheduled_time?: string }, b: { scheduled_time?: string }) =>
        Math.abs(new Date(a.scheduled_time || 0).getTime() - now) -
        Math.abs(new Date(b.scheduled_time || 0).getTime() - now),
    )
    .slice(0, 6);
  return { data: nearest };
}

function dayBoundsFromParam(raw: string | null, fallbackYmd: string) {
  const v = String(raw || '').trim();
  if (!v) {
    return {
      start: `${fallbackYmd}T00:00:00.000+05:30`,
      end: `${fallbackYmd}T23:59:59.999+05:30`,
      ymd: fallbackYmd,
    };
  }
  // Full ISO already (from mobile CRM)
  if (v.includes('T')) {
    const ymd = v.slice(0, 10);
    return { start: v, end: v, ymd };
  }
  const ymd = v.slice(0, 10);
  return {
    start: `${ymd}T00:00:00.000+05:30`,
    end: `${ymd}T23:59:59.999+05:30`,
    ymd,
  };
}

function istYmdToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * GET /api/telecaller/crm/dashboard?from=&to=&all=1
 * Aggregated home KPIs + 7-day trend for Advanced CRM Home tab.
 */
export async function GET(request: NextRequest) {
  try {
    const supabase = await createClientFromRequest(request);
    const auth = await getRequestUser(supabase, request);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const user = auth.user;

    const { supabaseAdmin } = getSupabaseAdmin();
    const db = (supabaseAdmin ?? supabase) as any;
    void healStuckRingingFromActivity(db).catch((err) =>
      console.warn('[crm/dashboard] ringing heal skipped', err),
    );

    const profile = await resolveUserProfile(supabase, user, supabaseAdmin);
    const teleCallerId = String(profile?.id || '').trim();
    if (!teleCallerId) return NextResponse.json({ error: 'Profile not found' }, { status: 404 });

    const roleCode = normalizeRoleCode((profile as { roles?: { role_code?: string } })?.roles?.role_code);
    if (!isTelecallerCrmRole(roleCode)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const seesAll = crmSeesAllLeads(roleCode);
    const telecallerFilter = String(new URL(request.url).searchParams.get('telecaller_id') || '').trim();
    try {
      await healStaleFollowUps(db, {
        telecallerId: seesAll ? telecallerFilter || null : teleCallerId,
        completedBy: teleCallerId,
      });
    } catch (fuHealErr) {
      console.warn('[crm/dashboard] stale follow-up heal skipped', fuHealErr);
    }

    const url = new URL(request.url);
    const allTime =
      url.searchParams.get('all') === '1' ||
      url.searchParams.get('all_time') === '1' ||
      String(url.searchParams.get('preset') || '').toLowerCase() === 'all_time';

    const today = istYmdToday();
    const fromRaw = url.searchParams.get('from');
    const toRaw = url.searchParams.get('to');

    let rangeStart: string | null = null;
    let rangeEnd: string | null = null;
    let fromYmd = today;
    let toYmd = today;

    if (!allTime) {
      const fromB = dayBoundsFromParam(fromRaw, today);
      const toB = dayBoundsFromParam(toRaw, today);
      // When mobile sends full ISO start/end, use them directly
      if (fromRaw && fromRaw.includes('T') && toRaw && toRaw.includes('T')) {
        rangeStart = fromRaw;
        rangeEnd = toRaw;
        fromYmd = fromRaw.slice(0, 10);
        toYmd = toRaw.slice(0, 10);
      } else {
        rangeStart = fromB.start;
        rangeEnd = toB.end;
        fromYmd = fromB.ymd;
        toYmd = toB.ymd;
      }
    }

    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 6);
    const weekStartParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(weekAgo);
    const wg = (t: string) => weekStartParts.find((p) => p.type === t)?.value || '';
    const weekStart = `${wg('year')}-${wg('month')}-${wg('day')}`;

    // Telecallers only see leads assigned to them; Lead Manager / admins see full pool.
    const assignedToMe = teleCallerId;
    const applyAssignee = (q: any) => {
      if (seesAll) {
        if (telecallerFilter) return q.eq('assigned_telecaller_id', telecallerFilter);
        return q;
      }
      return q.or(
        `assigned_telecaller_id.eq.${assignedToMe},and(created_by_id.eq.${assignedToMe},assigned_telecaller_id.is.null)`,
      );
    };

    const applyCreatedRange = (q: any) => {
      if (rangeStart && rangeEnd) return q.gte('created_at', rangeStart).lte('created_at', rangeEnd);
      return q;
    };
    /** Disposition tiles (Interested / Callback / …) count by when the call result was set. */
    const applyActivityRange = (q: any) => {
      if (rangeStart && rangeEnd) return q.gte('last_call_at', rangeStart).lte('last_call_at', rangeEnd);
      return q;
    };
    const applyFuRange = (q: any) => {
      if (rangeStart && rangeEnd) {
        return q.gte('next_follow_up_at', rangeStart).lte('next_follow_up_at', rangeEnd);
      }
      return q;
    };
    const applyCallRange = (q: any) => {
      if (rangeStart && rangeEnd) return q.gte('created_at', rangeStart).lte('created_at', rangeEnd);
      return q;
    };
    const applyCallAssignee = (q: any) => {
      if (!seesAll) return q.eq('telecaller_id', teleCallerId);
      if (telecallerFilter) return q.eq('telecaller_id', telecallerFilter);
      return q;
    };

    const leadBase = () =>
      applyAssignee(
        db
          .from('service_leads')
          .select('id', { count: 'exact', head: true })
          .is('deleted_at', null),
      );

    const followUpBase = () =>
      applyAssignee(
        db
          .from('service_leads')
          .select('id', { count: 'exact', head: true })
          .eq('follow_up_required', true)
          .is('deleted_at', null),
      );

    const todayStartIso = `${today}T00:00:00.000+05:30`;
    const todayEndIso = `${today}T23:59:59.999+05:30`;
    const pendingFollowUpCount = () =>
      seesAll
        ? db.from('telecaller_follow_ups').select('id', { count: 'exact', head: true }).eq('status', 'PENDING')
        : db
            .from('telecaller_follow_ups')
            .select('id', { count: 'exact', head: true })
            .eq('telecaller_id', teleCallerId)
            .eq('status', 'PENDING');

    const metricsSelect =
      'date, total_calls, answered_calls, leads_created, leads_completed, call_to_lead_conversion_rate';

    const [
      totalLeads,
      newLeads,
      ringing,
      otherStatus,
      incomplete,
      interested,
      willVisit,
      callbackStatus,
      bookingConfirmed,
      inService,
      serviceDone,
      lost,
      overdueCallbacks,
      followUps,
      pendingReminders,
      callTotal,
      callAnswered,
      callDurRows,
      metrics,
      attendance,
      freshPreview,
      reminderRes,
      rankRes,
      inServicePreview,
      recentCallsRes,
    ] = await runInChunks([
      () => applyCreatedRange(leadBase()),
      () => applyCreatedRange(applyCrmNewLeadFilter(leadBase())),
      () => applyActivityRange(leadBase().filter('coupon_meta->>last_call_result', 'eq', 'RINGING')),
      () => applyActivityRange(leadBase().filter('coupon_meta->>last_call_result', 'eq', 'OTHER')),
      () => applyCreatedRange(leadBase().eq('is_incomplete', true)),
      () =>
        applyActivityRange(leadBase().filter('coupon_meta->>last_call_result', 'eq', 'INTERESTED')),
      () =>
        applyActivityRange(leadBase().filter('coupon_meta->>last_call_result', 'eq', 'WILL_VISIT')),
      () =>
        applyActivityRange(
          leadBase()
            .filter('coupon_meta->>last_call_result', 'eq', 'CALLBACK')
            .not(
              'status',
              'in',
              '(IN_PROGRESS,COMPLETED,READY_FOR_DELIVERY,DELIVERED,CLOSED,CANCELLED,REJECTED)',
            ),
        ),
      () => applyCreatedRange(excludeReopenedFresh(leadBase().eq('status', 'VALIDATED'))),
      () => applyCreatedRange(excludeReopenedFresh(leadBase().eq('status', 'IN_PROGRESS'))),
      () => applyCreatedRange(excludeReopenedFresh(leadBase().eq('status', 'COMPLETED'))),
      () => applyCreatedRange(excludeReopenedFresh(leadBase().eq('status', 'REJECTED'))),
      () => applyFuRange(followUpBase().lte('next_follow_up_at', new Date().toISOString())),
      () => pendingFollowUpCount().gte('scheduled_time', todayStartIso).lte('scheduled_time', todayEndIso),
      () => pendingFollowUpCount(),
      () =>
        applyCallRange(
          applyCallAssignee(db.from('telecaller_call_logs').select('id', { count: 'exact', head: true })),
        ),
      () =>
        applyCallRange(
          applyCallAssignee(
            db
              .from('telecaller_call_logs')
              .select('id', { count: 'exact', head: true })
              .eq('call_status', 'ANSWERED'),
          ),
        ),
      () =>
        applyCallRange(
          applyCallAssignee(
            db
              .from('telecaller_call_logs')
              .select('call_duration')
              .gt('call_duration', 0)
              .limit(80),
          ),
        ),
      () =>
        seesAll
          ? db
              .from('telecaller_performance_metrics')
              .select(metricsSelect)
              .gte('date', weekStart)
              .lte('date', today)
              .order('date', { ascending: true })
              .limit(400)
          : db
              .from('telecaller_performance_metrics')
              .select(metricsSelect)
              .eq('telecaller_id', teleCallerId)
              .gte('date', weekStart)
              .lte('date', today)
              .order('date', { ascending: true }),
      () =>
        seesAll
          ? Promise.resolve({ data: null })
          : db
              .from('telecaller_attendance')
              .select('*')
              .eq('telecaller_id', teleCallerId)
              .is('punch_out_at', null)
              .order('punch_in_at', { ascending: false })
              .limit(1)
              .then((r: { data?: any[] | null; error?: unknown }) => ({
                data: Array.isArray(r.data) ? r.data[0] || null : null,
              })),
      () =>
        applyCreatedRange(
          applyCrmNewLeadFilter(
            applyAssignee(
              db
                .from('service_leads')
                .select(
                  'id, lead_number, customer_name, customer_phone, city, created_at, vehicle_make, vehicle_model',
                )
                .is('deleted_at', null),
            ),
          ),
        )
          .order('created_at', { ascending: false })
          .limit(5),
      () => loadNearestReminders(db, teleCallerId, seesAll, todayStartIso),
      () =>
        db
          .from('telecaller_performance_metrics')
          .select('telecaller_id, total_calls')
          .eq('date', today)
          .order('total_calls', { ascending: false })
          .limit(80),
      () =>
        applyAssignee(
          db
            .from('service_leads')
            .select(
              'id, customer_name, customer_phone, city, vehicle_make, vehicle_model, vehicle_number, updated_at',
            )
            .eq('status', 'IN_PROGRESS')
            .is('deleted_at', null),
        )
          .order('updated_at', { ascending: false })
          .limit(4),
      () =>
        applyCallAssignee(
          db
            .from('telecaller_call_logs')
            .select(
              'id, call_status, call_duration, created_at, phone_number, lead_id, lead:service_leads(id, customer_name, customer_phone)',
            )
            .order('created_at', { ascending: false })
            .limit(4),
        ),
    ]);

    // Extra Lead Status codes the phone pipeline shows (Custom Repair / Appointment Scheduled).
    const [customRepair, appointmentScheduled] = await Promise.all([
      applyActivityRange(leadBase().filter('coupon_meta->>last_call_result', 'eq', 'CUSTOM_REPAIR')),
      applyActivityRange(leadBase().filter('coupon_meta->>last_call_result', 'eq', 'APPOINTMENT_SCHEDULED')),
    ]);
    const countErrors: string[] = [];
    const todayCalls = n(countOf(callTotal, countErrors));
    const answered = n(countOf(callAnswered, countErrors));
    const totalLeadsN = countOf(totalLeads, countErrors);
    const newLeadsN = countOf(newLeads, countErrors);
    if (countErrors.length >= 6 || (totalLeadsN == null && newLeadsN == null)) {
      return NextResponse.json(
        { error: 'Dashboard counts failed', details: countErrors.slice(0, 4).join('; ') },
        { status: 503 },
      );
    }
    const talkDurationSeconds = (Array.isArray(callDurRows?.data) ? callDurRows.data : []).reduce(
      (sum: number, c: { call_duration?: number }) => sum + (Number(c.call_duration) || 0),
      0,
    );

    const pendingRemindersRows = Array.isArray(reminderRes?.data) ? reminderRes.data : [];
    const nextCall = pendingRemindersRows[0] || null;
    const followupsDue: typeof pendingRemindersRows = [];
    const upcomingReminders = pendingRemindersRows.slice(0, 6);
    const rankRows = Array.isArray(rankRes?.data) ? rankRes.data : [];
    const leaderboardSize = rankRows.length;
    const idx = rankRows.findIndex((r: any) => String(r.telecaller_id) === teleCallerId);
    const myRank = idx >= 0 ? idx + 1 : null;
    const boardRows = rankRows.slice(0, 5);
    const boardIds = boardRows.map((r: { telecaller_id?: string }) => String(r.telecaller_id || '')).filter(Boolean);
    let nameById = new Map<string, string>();
    if (boardIds.length) {
      const { data: people } = await db.from('users_login').select('id, full_name').in('id', boardIds);
      nameById = new Map((people || []).map((p: { id: string; full_name?: string | null }) => [String(p.id), String(p.full_name || 'Telecaller')]));
    }
    const leaderboard = boardRows.map((r: { telecaller_id?: string; total_calls?: number; leads_completed?: number }, i: number) => ({
      rank: i + 1,
      telecaller_id: r.telecaller_id,
      name: nameById.get(String(r.telecaller_id)) || 'Telecaller',
      total_calls: Number(r.total_calls || 0),
      leads_completed: 0,
      is_me: String(r.telecaller_id) === teleCallerId,
    }));

    const seriesMap: Record<string, any> = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const keyParts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
      }).formatToParts(d);
      const g = (t: string) => keyParts.find((p) => p.type === t)?.value || '';
      const key = `${g('year')}-${g('month')}-${g('day')}`;
      seriesMap[key] = {
        date: key,
        label: g('weekday'),
        calls: 0,
        answered: 0,
        leads_created: 0,
        leads_completed: 0,
        conversion: 0,
      };
    }
    (metrics.data || []).forEach((m: any) => {
      const key = String(m.date).slice(0, 10);
      if (seriesMap[key]) {
        seriesMap[key].calls = Number(m.total_calls || 0);
        seriesMap[key].answered = Number(m.answered_calls || 0);
        seriesMap[key].leads_created = Number(m.leads_created || 0);
        seriesMap[key].leads_completed = Number(m.leads_completed || 0);
        seriesMap[key].conversion = Number(m.call_to_lead_conversion_rate || 0);
      }
    });

    const trend = Object.values(seriesMap);

    const teamOpsView = seesAll && !telecallerFilter;
    const telecallerLeadOps = await aggregateTelecallerLeadOps(db, {
      applyPeriod: (q) => {
        if (allTime) return q;
        if (rangeStart) q = q.gte('created_at', rangeStart);
        if (rangeEnd) q = q.lte('created_at', rangeEnd);
        return q;
      },
      assigneeId: teamOpsView ? null : telecallerFilter || teleCallerId,
    });

    if (!(metrics.data || []).length && todayCalls && fromYmd === today && toYmd === today && !allTime) {
      const todayPoint = trend[trend.length - 1] as any;
      if (todayPoint) {
        todayPoint.calls = todayCalls;
        todayPoint.answered = answered;
      }
    }

    return NextResponse.json({
      success: true,
      range: { from: fromYmd, to: toYmd, all_time: allTime },
      kpis: {
        total_leads: n(totalLeadsN),
        new_leads: n(newLeadsN),
        ringing: n(countOf(ringing, countErrors)),
        other: n(countOf(otherStatus, countErrors)),
        incomplete: n(countOf(incomplete, countErrors)),
        interested: n(countOf(interested, countErrors)),
        will_visit: n(countOf(willVisit, countErrors)),
        callbacks: n(countOf(callbackStatus, countErrors)),
        booking_confirmed: n(countOf(bookingConfirmed, countErrors)),
        custom_repair: n(countOf(customRepair, [])),
        appointment_scheduled: n(countOf(appointmentScheduled, [])),
        in_service: n(countOf(inService, countErrors)),
        service_done: n(countOf(serviceDone, countErrors)),
        lost: n(countOf(lost, countErrors)),
        // aliases / ops queues (still useful elsewhere)
        booked: n(countOf(bookingConfirmed, countErrors)),
        rejected: n(countOf(lost, countErrors)),
        overdue_callbacks: n(countOf(overdueCallbacks, countErrors)),
        followups_today: n(countOf(followUps, countErrors)),
        reminders_pending: n(countOf(pendingReminders, countErrors)),
        today_calls: todayCalls,
        answered_calls: answered,
        answer_rate: todayCalls ? Math.round((answered / todayCalls) * 100) : 0,
        talk_duration_seconds: talkDurationSeconds,
        avg_call_seconds: answered ? Math.round(talkDurationSeconds / answered) : 0,
        my_rank: myRank,
        leaderboard_size: leaderboardSize,
      },
      next_call: nextCall,
      followups_due: followupsDue,
      upcoming_reminders: upcomingReminders,
      fresh_leads: Array.isArray(freshPreview?.data) ? freshPreview.data : [],
      in_service_leads: Array.isArray(inServicePreview?.data) ? inServicePreview.data : [],
      recent_calls: Array.isArray(recentCallsRes?.data) ? recentCallsRes.data : [],
      leaderboard,
      trend,
      attendance: {
        is_punched_in: Boolean(attendance.data),
        open_session: attendance.data || null,
      },
      profile: {
        id: profile.id,
        name: (profile as any).full_name || null,
      },
      telecaller_lead_ops: telecallerLeadOps,
      telecaller_lead_ops_variant: teamOpsView ? 'admin' : 'self',
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Dashboard failed' }, { status: 500 });
  }
}
