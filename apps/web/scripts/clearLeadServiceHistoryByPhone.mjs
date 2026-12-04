/**
 * Reset service-done / autocare API stamps on a lead (keeps the lead row). For CRM re-tests.
 *
 *   node scripts/clearLeadServiceHistoryByPhone.mjs --phone 8652710389 --dry-run
 *   node scripts/clearLeadServiceHistoryByPhone.mjs --phone 8652710389 --execute
 *   node scripts/clearLeadServiceHistoryByPhone.mjs --lead L-WA05064549 --execute
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadEnvLocal() {
  const envPath = path.join(__dirname, '../.env.local');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

function phone10(input) {
  return String(input || '').replace(/\D/g, '').slice(-10) || null;
}

function envOr(...names) {
  for (const n of names) {
    const v = process.env[n];
    if (v) return v;
  }
  return '';
}

const STRIP_META_KEYS = [
  'service_done_at',
  'service_visits',
  'service_done_api_at',
  'service_done_api_sent_at',
  'service_done_api_visit_at',
  'service_done_api_status',
  'service_done_api_error',
  'last_service_done_date',
  'service_done_api_workshop_id',
  'service_done_reconfirm',
];

const WORKSHOP_LOCKED_STATUSES = new Set([
  'COMPLETED',
  'WORK_COMPLETED',
  'QC_PENDING',
  'QC_APPROVED',
  'READY_FOR_BILLING',
  'READY_FOR_DELIVERY',
  'DELIVERED',
  'CLOSED',
]);

async function findLeads(supabase, { phone, leadNumber }) {
  if (leadNumber) {
    const { data, error } = await supabase
      .from('service_leads')
      .select('id, lead_number, customer_phone, customer_name, status, coupon_meta, completed_at')
      .eq('lead_number', leadNumber)
      .limit(5);
    if (error) throw error;
    return data || [];
  }
  const { data, error } = await supabase
    .from('service_leads')
    .select('id, lead_number, customer_phone, customer_name, status, coupon_meta, completed_at')
    .or(`customer_phone.eq.${phone},customer_phone.eq.91${phone},customer_phone.eq.+91${phone}`);
  if (error) throw error;
  return (data || []).filter((r) => phone10(r.customer_phone) === phone);
}

function buildFreshMeta(metaIn) {
  const meta =
    metaIn && typeof metaIn === 'object' && !Array.isArray(metaIn) ? { ...metaIn } : {};
  for (const k of STRIP_META_KEYS) delete meta[k];
  meta.repeat_customer = false;
  meta.last_call_result = 'INTERESTED';
  meta.last_call_label = 'Interested';
  meta.last_call_status = 'ANSWERED';
  meta.last_call_at = new Date().toISOString();
  return meta;
}

async function main() {
  loadEnvLocal();
  const args = process.argv.slice(2);
  const phone = phone10(args[args.indexOf('--phone') + 1]);
  const leadNumber = args.includes('--lead') ? String(args[args.indexOf('--lead') + 1] || '').trim() : '';
  const execute = args.includes('--execute');
  const dryRun = !execute;

  if (!phone && !leadNumber) {
    console.error('Usage: --phone 10-digit | --lead L-... [--execute]');
    process.exit(1);
  }

  const url = envOr('NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_URL');
  const key = envOr('SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY');
  if (!url || !key) {
    console.error('Missing Supabase env in apps/web/.env.local');
    process.exit(1);
  }

  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const leads = await findLeads(supabase, { phone, leadNumber });
  if (!leads.length) {
    console.error('No lead(s) found for', leadNumber || phone);
    process.exit(1);
  }

  console.log(`Found ${leads.length} lead(s). Reset → Interested, no service history.`);
  for (const lead of leads) {
    const meta = buildFreshMeta(lead.coupon_meta);
    const locked = WORKSHOP_LOCKED_STATUSES.has(String(lead.status || '').toUpperCase());
    const patch = {
      coupon_meta: meta,
      completed_at: null,
      is_incomplete: false,
      updated_at: new Date().toISOString(),
    };
    if (!locked) patch.status = 'NEW';
    else console.log('  (workshop status', lead.status, 'unchanged — CRM disposition set to Interested via coupon_meta)');
    console.log('—', lead.lead_number, lead.customer_name, lead.id, `(was ${lead.status})`);
    if (dryRun) continue;

    const { error: upErr } = await supabase.from('service_leads').update(patch).eq('id', lead.id);
    if (upErr) throw upErr;

    const { error: delRuns } = await supabase
      .from('crm_api_template_runs')
      .delete()
      .eq('lead_id', lead.id)
      .eq('trigger', 'SERVICE_DONE');
    if (delRuns && delRuns.code !== '42P01' && delRuns.code !== 'PGRST205') {
      console.warn('crm_api_template_runs delete:', delRuns.message);
    }
  }

  if (dryRun) {
    console.log('Dry run — pass --execute to apply.');
    return;
  }
  console.log('Done. Hard-refresh the lead drawer in CRM.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});