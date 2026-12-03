import { NextRequest, NextResponse } from 'next/server';
import { createClientFromRequest } from '@/lib/supabase/server';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { notifyTelecallerNewLeadAssignedSafe } from '@/lib/notifications';
import { patchLeadsBulk } from '@/lib/lead-manager/bulkLeadPatch';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function requireLeadManager(request: NextRequest) {
  const supabase = await createClientFromRequest(request);
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) return { ok: false as const, status: 401, error: 'Unauthorized' };

  const { data: profile } = await supabase
    .from('users_login')
    .select('id, full_name, roles!role_id(role_code)')
    .eq('id', user.id)
    .maybeSingle();

  const roleCode = String((profile as { roles?: { role_code?: string } } | null)?.roles?.role_code || '')
    .trim()
    .toUpperCase();

  if (!['LEAD_MANAGER', 'SUPER_ADMIN', 'SUB_ADMIN'].includes(roleCode)) {
    return { ok: false as const, status: 403, error: 'Forbidden' };
  }

  return {
    ok: true as const,
    userId: String((profile as { id?: string } | null)?.id || user.id),
    fullName: String((profile as { full_name?: string } | null)?.full_name || 'Lead Manager'),
  };
}

/**
 * POST /api/lead-manager/bulk-assign-telecaller
 * Body: {
 *   lead_ids: string[],
 *   telecaller_id?: string,
 *   clear?: boolean,
 *   crm_status?: string,
 *   lost_reason?: string,
 *   notes?: string
 * }
 */
export async function POST(request: NextRequest) {
  try {
    const gate = await requireLeadManager(request);
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

    const body = await request.json().catch(() => ({}));
    const leadIds = Array.isArray(body?.lead_ids)
      ? body.lead_ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : [];
    const telecallerId = String(body?.telecaller_id || '').trim();
    const clear = Boolean(body?.clear);
    const crmStatus = String(body?.crm_status || '').trim();
    const lostReason = String(body?.lost_reason || '').trim();
    const notes = String(body?.notes || '').trim();

    if (!leadIds.length) {
      return NextResponse.json({ error: 'lead_ids required' }, { status: 400 });
    }
    if (leadIds.length > 200) {
      return NextResponse.json({ error: 'Max 200 leads per bulk assign' }, { status: 400 });
    }
    if (!clear && !telecallerId && !crmStatus) {
      return NextResponse.json({ error: 'Pick telecaller and/or lead status' }, { status: 400 });
    }
    if (!clear && telecallerId) {
      const { supabaseAdmin } = getSupabaseAdmin();
      if (!supabaseAdmin) {
        return NextResponse.json({ error: 'Admin client unavailable' }, { status: 500 });
      }
      const { data: telecaller } = await supabaseAdmin
        .from('users_login')
        .select('id, full_name, roles!role_id(role_code)')
        .eq('id', telecallerId)
        .maybeSingle();
      const tcRole = String(
        (telecaller as { roles?: { role_code?: string } } | null)?.roles?.role_code || '',
      ).toUpperCase();
      if (!telecaller || tcRole !== 'TELECALLER') {
        return NextResponse.json({ error: 'Target user is not a TELECALLER' }, { status: 400 });
      }
    }

    const { supabaseAdmin } = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return NextResponse.json({ error: 'Admin client unavailable' }, { status: 500 });
    }

    const { data: leads, error: leadErr } = await supabaseAdmin
      .from('service_leads')
      .select('id, lead_number, status, coupon_meta, assigned_telecaller_id')
      .in('id', leadIds)
      .is('deleted_at', null);

    if (leadErr) {
      return NextResponse.json({ error: leadErr.message }, { status: 500 });
    }

    const found = Array.isArray(leads) ? leads : [];
    if (!found.length) {
      return NextResponse.json({ error: 'No matching leads' }, { status: 404 });
    }

    const { updated, errors } = await patchLeadsBulk(supabaseAdmin, found, {
      crm_status: crmStatus || undefined,
      lost_reason: lostReason || undefined,
      telecaller_id: clear ? null : telecallerId || undefined,
      clear,
      actorId: gate.userId,
      actorName: gate.fullName,
    });

    if (!clear && telecallerId) {
      for (const lead of found) {
        const previous = lead.assigned_telecaller_id ? String(lead.assigned_telecaller_id) : null;
        if (previous === telecallerId) continue;
        void notifyTelecallerNewLeadAssignedSafe({
          leadId: String(lead.id),
          leadNumber: String(lead.lead_number || lead.id),
          telecallerId,
          previousTelecallerId: previous,
          assignedByName: gate.fullName,
          isReassignment: Boolean(previous && previous !== telecallerId),
          notes: notes || `Bulk assigned by ${gate.fullName}`,
        });
      }
    }

    const parts: string[] = [];
    if (crmStatus) parts.push(`status ${crmStatus}`);
    if (clear) parts.push('unassigned');
    else if (telecallerId) parts.push('assigned');
    const message =
      parts.length > 0
        ? `Updated ${updated} lead(s): ${parts.join(' · ')}`
        : `Updated ${updated} lead(s)`;

    return NextResponse.json({
      success: true,
      updated,
      skipped: leadIds.length - found.length,
      errors: errors.length ? errors.slice(0, 20) : undefined,
      message,
    });
  } catch (error: unknown) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 },
    );
  }
}