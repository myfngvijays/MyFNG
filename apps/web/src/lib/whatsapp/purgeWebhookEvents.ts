import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { WHATSAPP_WEBHOOK_RETENTION_DAYS } from '@/lib/telecaller/crmPollIntervals';

export async function purgeOldWhatsappWebhookEvents(retentionDays = WHATSAPP_WEBHOOK_RETENTION_DAYS) {
  const { supabaseAdmin, error: adminError } = getSupabaseAdmin();
  if (adminError || !supabaseAdmin) {
    return { ok: false as const, error: adminError || 'Admin client unavailable', deleted: 0, cutoff: null as string | null };
  }

  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  let deleted = 0;

  for (let i = 0; i < 40; i += 1) {
    const { data: rows, error: selErr } = await supabaseAdmin
      .from('whatsapp_webhook_events')
      .select('id')
      .lt('received_at', cutoff)
      .limit(500);
    if (selErr) {
      return { ok: false as const, error: selErr.message, deleted, cutoff };
    }
    const ids = (rows || []).map((r: { id: string }) => r.id).filter(Boolean);
    if (ids.length === 0) break;
    const { error: delErr } = await supabaseAdmin.from('whatsapp_webhook_events').delete().in('id', ids);
    if (delErr) {
      return { ok: false as const, error: delErr.message, deleted, cutoff };
    }
    deleted += ids.length;
    if (ids.length < 500) break;
  }

  return { ok: true as const, deleted, cutoff };
}