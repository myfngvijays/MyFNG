/**
 * Submit UTILITY template `full_booking_template_whatsapp` to Meta (6161 + connected WABAs e.g. 00505).
 *
 * Usage:
 *   node --require ./scripts/register-script-stubs.cjs ./node_modules/tsx/dist/cli.mjs scripts/pushFullBookingWhatsAppTemplate.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureFullBookingWhatsAppTemplateOnMeta } from '../src/lib/services/ensureFullBookingWhatsAppTemplate';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

loadEnvLocal();

async function main() {
  const result = await ensureFullBookingWhatsAppTemplateOnMeta();
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.success ? 0 : 1);
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});