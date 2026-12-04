import { NextRequest, NextResponse } from 'next/server';
import { createClientFromRequest } from '@/lib/supabase/server';
import { resolveUserProfile } from '@/lib/telecaller/resolveUserProfile';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { isServiceDoneResult, sendServiceDoneToWorkshopPanel } from '@/lib/crm/serviceDoneWebhook';

const STAFF = new Set(['TELECALLER', 'SUPER_ADMIN', 'LEAD_MANAGER', 'SUB_ADMIN']);

/** Manual retry — workshop-lead.php (myfngautocare bill awaiting). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const supabase = await createClientFromRequest(request);
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const profile = await resolveUserProfile(supabase, user);
    const role = String((profile?.roles as any)?.role_code || '');
    if (!STAFF.has(role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const leadId = String((await params).id || '').trim();
    if (!leadId) return NextResponse.json({ error: 'Missing lead id' }, { status: 400 });

    const body = await request.json().catch(() => ({}));
    const force = body?.force === true;

    const { supabaseAdmin } = getSupabaseAdmin();
    const db = supabaseAdmin ?? supabase;

    const { data: lead, error } = await db
      .from('service_leads')
      .select('id, status, coupon_meta')
      .eq('id', leadId)
      .maybeSingle();
    if (error || !lead) return NextResponse.json({ error: 'Lead not found' }, { status: 404 });

    const meta =
      lead.coupon_meta && typeof lead.coupon_meta === 'object' ? (lead.coupon_meta as Record<string, unknown>) : {};
    if (!isServiceDoneResult(meta.last_call_result) && !isServiceDoneResult(lead.status)) {
      return NextResponse.json(
        { error: 'Lead abhi Service Done nahi hai — pehle status Service Done save karein.' },
        { status: 400 },
      );
    }

    if (force) {
      const nextMeta = { ...meta };
      delete nextMeta.service_done_api_visit_at;
      nextMeta.service_done_api_at = null;
      nextMeta.service_done_api_error = null;
      await db.from('service_leads').update({ coupon_meta: nextMeta }).eq('id', leadId);
    }

    const actorName = String(profile?.full_name || '').trim() || null;
    const result = await sendServiceDoneToWorkshopPanel(db, leadId, { actorName });

    return NextResponse.json({
      success: result.ok,
      skipped: result.skipped || null,
      error: result.error || null,
      status: result.status ?? null,
    });
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Resend failed' }, { status: 500 });
  }
}