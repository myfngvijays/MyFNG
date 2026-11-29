import 'server-only';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import {
  CRM_LEADSHARE_SETTING_KEY,
  DEFAULT_LEADSHARE_TEMPLATE,
  normalizeLeadShareTemplate,
} from '@/shared/telecaller/leadShareText';

export async function readLeadShareTemplateFromDb(): Promise<string> {
  const { supabaseAdmin, error } = getSupabaseAdmin();
  if (error || !supabaseAdmin) return DEFAULT_LEADSHARE_TEMPLATE;

  const { data } = await supabaseAdmin
    .from('system_settings')
    .select('setting_value')
    .eq('setting_key', CRM_LEADSHARE_SETTING_KEY)
    .maybeSingle();

  return normalizeLeadShareTemplate(data?.setting_value);
}

export async function writeLeadShareTemplateToDb(template: string, userId?: string | null): Promise<string | null> {
  const { supabaseAdmin, error } = getSupabaseAdmin();
  if (error || !supabaseAdmin) return error || 'Admin client unavailable';

  const value = normalizeLeadShareTemplate(template);
  const { error: upErr } = await supabaseAdmin.from('system_settings').upsert(
    {
      setting_key: CRM_LEADSHARE_SETTING_KEY,
      setting_value: value,
      setting_type: 'TEXT',
      category: 'CRM',
      description: 'Leadshare clipboard template for telecaller leads list (WhatsApp group paste)',
      is_editable: true,
      updated_by: userId || null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'setting_key' },
  );
  return upErr?.message || null;
}