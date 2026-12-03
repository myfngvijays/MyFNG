/**
 * Submit UTILITY `full-booking-template-whatsapp` to Meta (6161 env WABA + wa_bulk_accounts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TEMPLATE = {
  template_name: 'full_booking_template_whatsapp',
  display_name: 'Telecaller Full App/Web Booking',
  language_code: 'en',
  category: 'UTILITY',
  header_text: 'Account update',
  body_text:
    'Hi {{1}},\n\n{{2}}\n\n{{3}}\n\nService pricing for this booking:\nOriginal price: {{4}}\nDiscount applied: {{5}}\nAmount booked at: {{6}}\n\nOpen your MyFNG telecaller account to review and confirm this assignment.',
  variable_keys: [
    'staff_name',
    'booking_headline',
    'lead_details_block',
    'original_price',
    'discount_summary',
    'booked_price',
  ],
  example_values: [
    'Priya',
    'A New App Booking',
    'Lead ID: L-10245\nCustomer: Rahul Sharma\nPhone: 9876543210\nCar: Maruti Swift\nCar No: MH12AB1234\nSchedule: Pickup 01 Dec 2026, 11:00 am\nLocation: Flat 12, Kalyan · PIN 421301',
    '₹4,999',
    'Coupon SAVE500 ₹500, Wallet ₹200',
    '₹4,299',
  ],
};

function loadEnvLocal() {
  const envPath = path.join(__dirname, '../.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

function isAlreadyExists(msg) {
  const n = String(msg || '').toLowerCase();
  return n.includes('already exists') || n.includes('already english content') || n.includes('already content for this template');
}

async function verifyTemplate(apiUrl, token, wabaId, name) {
  const url = `${apiUrl}/${wabaId}/message_templates?fields=id,name,status,category&limit=50&name=${encodeURIComponent(name)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(payload?.error?.message || 'verify failed');
  const data = Array.isArray(payload?.data) ? payload.data : [];
  return data.find((r) => String(r?.name || '').toLowerCase() === name.toLowerCase()) || null;
}

async function createOnMeta(apiUrl, token, wabaId) {
  const t = TEMPLATE;
  const res = await fetch(`${apiUrl}/${wabaId}/message_templates`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: t.template_name,
      language: t.language_code,
      category: t.category,
      components: [
        { type: 'HEADER', format: 'TEXT', text: t.header_text },
        { type: 'BODY', text: t.body_text, example: { body_text: [t.example_values] } },
      ],
    }),
    cache: 'no-store',
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = String(payload?.error?.error_user_msg || payload?.error?.message || 'create failed');
    if (!isAlreadyExists(msg)) throw new Error(msg);
  }
  const verified = await verifyTemplate(apiUrl, token, wabaId, t.template_name);
  if (!verified) throw new Error('Template missing after create');
  return verified;
}

async function resolveWaba(apiUrl, token, phoneNumberId, hint) {
  if (hint) {
    const ok = await verifyTemplate(apiUrl, token, hint, TEMPLATE.template_name).catch(() => null);
    if (ok !== null) return hint;
  }
  const url = `${apiUrl}/${phoneNumberId}?fields=whatsapp_business_account`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  const payload = await res.json().catch(() => ({}));
  const id = String(payload?.whatsapp_business_account?.id || '').replace(/\D/g, '');
  return id || hint || '';
}

async function pushOne(apiUrl, token, wabaId, label, results, pushed) {
  if (!wabaId) {
    results.push({ label, wabaId: '—', ok: false, message: 'Missing WABA id' });
    return;
  }
  if (pushed.has(wabaId)) {
    results.push({
      label,
      wabaId,
      ok: true,
      message: 'Same WABA — template already submitted (6161 + 00505 share one WABA)',
    });
    return;
  }
  pushed.add(wabaId);
  try {
    const existing = await verifyTemplate(apiUrl, token, wabaId, TEMPLATE.template_name);
    const verified = existing || (await createOnMeta(apiUrl, token, wabaId));
    results.push({
      label,
      wabaId,
      ok: true,
      metaStatus: String(verified.status || 'PENDING').toUpperCase(),
      message: existing ? `Already on Meta (${verified.status})` : `Submitted (${verified.status})`,
    });
  } catch (e) {
    results.push({ label, wabaId, ok: false, message: e?.message || 'push failed' });
  }
}

async function main() {
  loadEnvLocal();
  const apiUrl = String(process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v21.0').replace(/\/$/, '');
  const token = String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const wabaId = String(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').replace(/\D/g, '');
  const phoneId = String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').replace(/\D/g, '');
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!token || !url || !key) throw new Error('Missing WHATSAPP_ACCESS_TOKEN or Supabase env');

  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const t = TEMPLATE;
  await supabase.from('whatsapp_templates').upsert(
    {
      template_name: t.template_name,
      display_name: t.display_name,
      language_code: t.language_code,
      category: t.category,
      body_text: `${t.header_text}\n\n${t.body_text}`,
      variable_keys: t.variable_keys,
      example_values: t.example_values,
      is_active: true,
      meta: { purpose: 'telecaller_full_app_web_booking', status: 'NOT_SYNCED' },
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'template_name' },
  );

  const results = [];
  const pushed = new Set();
  const settingsWaba = await resolveWaba(apiUrl, token, phoneId, wabaId);
  await pushOne(apiUrl, token, settingsWaba, '+91 95949 96161 (settings)', results, pushed);

  const { data: bulkAccounts } = await supabase
    .from('wa_bulk_accounts')
    .select('label, display_phone, phone_number_id, waba_id, access_token, api_url, is_active')
    .order('created_at', { ascending: true });

  for (const account of bulkAccounts || []) {
    const phoneNumberId = String(account.phone_number_id || '').replace(/\D/g, '');
    const accToken = String(account.access_token || token).trim();
    const accApi = String(account.api_url || apiUrl).replace(/\/$/, '');
    const label = account.display_phone || account.label || 'Connected number';
    if (!phoneNumberId) {
      results.push({ label, wabaId: '—', ok: false, message: 'Missing phone_number_id' });
      continue;
    }
    const accWaba = await resolveWaba(
      accApi,
      accToken,
      phoneNumberId,
      String(account.waba_id || '').replace(/\D/g, ''),
    );
    await pushOne(accApi, accToken, accWaba, label, results, pushed);
  }

  const ok = results.filter((r) => r.ok).length;
  const out = {
    success: ok > 0,
    message: `${t.template_name} — ${ok}/${results.length} WABA push(es)`,
    wabaResults: results,
  };
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.success ? 0 : 1);
}

main().catch((e) => {
  console.error(e?.message || e);
  process.exit(1);
});