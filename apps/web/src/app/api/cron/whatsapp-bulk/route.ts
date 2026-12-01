import { NextRequest, NextResponse } from 'next/server';
import { assertCronAuth } from '@/lib/cron/assertCronAuth';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { resumeWaitingCampaigns } from '@/lib/whatsapp/bulkCampaignRunner';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Picks up bulk campaigns whose server process went away. Paused and stopped ones are left alone. */
export async function GET(request: NextRequest) {
  const authError = await assertCronAuth(request);
  if (authError) return NextResponse.json({ error: authError }, { status: 401 });
  const { supabaseAdmin, error } = getSupabaseAdmin();
  if (!supabaseAdmin) return NextResponse.json({ error }, { status: 500 });
  const result = await resumeWaitingCampaigns(supabaseAdmin);
  return NextResponse.json(result, { status: result.error ? 500 : 200 });
}
