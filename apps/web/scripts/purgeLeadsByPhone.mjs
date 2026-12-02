/**
 * Soft-delete every CRM lead for given phone(s). Won rows on myfngautocare are separate — remove those in audit UI.
 *
 *   node scripts/purgeLeadsByPhone.mjs --phone 8652710389 --phone 9594294017 --dry-run
 *   node scripts/purgeLeadsByPhone.mjs --phone 8652710389 --phone 9594294017 --execute
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadEnvLocal() {
  const envPath = path.join(__dirname, '../.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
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

function phonesFromArgs(argv) {
  const out = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--phone' && argv[i + 1]) out.add(phone10(argv[i + 1]));
  }
  return [...out].filter(Boolean);
}

async function leadsForPhone(supabase, phone) {
  const { data, error } = await supabase
    .from('service_leads')
    .select('id, lead_number, customer_phone, customer_name, status, deleted_at')
    .or(`customer_phone.eq.${phone},customer_phone.eq.91${phone},customer_phone.eq.+91${phone}`);
  if (error) throw error;
  return (data || []).filter((r) => phone10(r.customer_phone) === phone);
}

async function main() {
  loadEnvLocal();
  const args = process.argv.slice(2);
  const phones = phonesFromArgs(args);
  const execute = args.includes('--execute');
  if (!phones.length) {
    console.error('Usage: --phone 10-digit [--phone ...] [--execute]');
    process.exit(1);
  }

  const url = envOr('NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_URL');
  const key = envOr('SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY');
  if (!url || !key) {
    console.error('Missing Supabase env');
    process.exit(1);
  }

  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const now = new Date().toISOString();

  for (const phone of phones) {
    const leads = await leadsForPhone(supabase, phone);
    console.log(`\n${phone}: ${leads.length} lead(s)`);
    for (const lead of leads) {
      const tag = lead.deleted_at ? '(already deleted)' : '';
      console.log(' —', lead.lead_number, lead.customer_name, lead.id, tag);
      if (!execute || lead.deleted_at) continue;

      await supabase.from('crm_api_template_runs').delete().eq('lead_id', lead.id);
      const { error } = await supabase
        .from('service_leads')
        .update({ deleted_at: now, updated_at: now })
        .eq('id', lead.id);
      if (error) throw error;
    }
  }

  if (!execute) console.log('\nDry run — pass --execute to soft-delete.');
  else console.log('\nDone (CRM soft-delete). Clear myfngautocare won-list rows for these mobiles manually if needed.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});