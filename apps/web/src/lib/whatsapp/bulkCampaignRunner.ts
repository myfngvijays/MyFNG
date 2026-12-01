/**
 * Prepares and sends bulk WhatsApp campaigns inside the server process.
 * The campaign row holds a lease, so only one of the PM2 processes runs it at a time.
 * A recipient is claimed before its message goes out and is never handed out twice.
 */
import { randomUUID } from 'crypto';
import { buildTemplateView } from '@/lib/whatsapp/templateView';
import { fillParams } from '@/lib/whatsapp/templateParams';
import { sendTemplateMessage, type WhatsAppSendResult } from '@/lib/services/whatsappService';

export const BULK_MIGRATION = 'database/410_whatsapp_bulk_background_send.sql';

const CLAIM_SIZE = 40;
const PARALLEL = 10;
const HEARTBEAT_MS = 30_000;
const COUNT_SYNC_MS = 5_000;
const RATE_WAIT_MS = 60_000;
const MAX_RATE_HITS = 5;
const UNCONFIRMED = 'Not confirmed: the server stopped while this was being sent';

type TemplateMeta = {
  header_image_url?: string;
  send_name?: string;
  raw?: { components?: Array<{ type?: string; format?: string }> };
} | null | undefined;

const running = new Set<string>();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function headerImageFrom(meta: TemplateMeta) {
  return String(meta?.header_image_url || '').trim();
}

export function templateNeedsImage(meta: TemplateMeta) {
  const header = meta?.raw?.components?.find((item) => String(item?.type || '').toUpperCase() === 'HEADER');
  return String(header?.format || '').toUpperCase() === 'IMAGE' || Boolean(headerImageFrom(meta));
}

export function chosenHeaderImage(body: { header_image_url?: string | null } | null | undefined, meta: TemplateMeta) {
  const requested = String(body?.header_image_url || '').trim();
  if (/^https?:\/\//i.test(requested)) return requested;
  return headerImageFrom(meta);
}

export async function loadActiveSender(db: any) {
  const row = await db
    .from('wa_bulk_accounts')
    .select('phone_number_id, access_token, api_url')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  if (row.error || !row.data?.access_token || !row.data?.phone_number_id) return undefined;
  return {
    phoneNumberId: String(row.data.phone_number_id),
    accessToken: String(row.data.access_token),
    apiUrl: String(row.data.api_url || 'https://graph.facebook.com/v25.0'),
  };
}

/** True when the 410 migration has not been run yet. */
export function bulkMigrationMissing(error: { message?: string; code?: string } | null | undefined) {
  if (!error) return false;
  const code = String(error.code || '');
  return (
    ['PGRST202', 'PGRST204', '42703', '42883'].includes(code) &&
    /wa_bulk_|run_requested|pause_reason|prepared_at|prepare_cursor|runner_id|lease_until|header_image_url|contact_id/i.test(String(error.message || ''))
  );
}

/** Why a template cannot go out in bulk, or '' when it can. */
export function templateBlockReason(row: { template_name?: string; category?: string; is_active?: boolean; meta?: any }) {
  const category = String(row.category || '').toUpperCase();
  const name = String(row.template_name || '').toLowerCase();
  if (category.includes('AUTH') || name.includes('otp') || name.startsWith('auth_')) {
    return 'OTP / authentication templates cannot be sent in bulk';
  }
  const metaStatus = String(row.meta?.status || '').toUpperCase();
  if (metaStatus && metaStatus !== 'APPROVED') return `Template is ${metaStatus}. Only approved templates can be sent.`;
  if (!metaStatus && row.is_active === false) return 'Template is not active';
  return '';
}

function errorCode(result: WhatsAppSendResult) {
  return Number((result.raw as any)?.error?.code || 0);
}

export function isRateLimited(result: WhatsAppSendResult) {
  if (result.success) return false;
  // 131056 is a limit on one number only, so it stays a failure of that number.
  const code = errorCode(result);
  if (code) return [4, 80007, 130429].includes(code);
  return result.statusCode === 429 || /rate limit/i.test(String(result.error || ''));
}

/** Account or template problems, where every further message would fail the same way. */
export function stopsCampaign(result: WhatsAppSendResult) {
  if (result.success) return false;
  const code = errorCode(result);
  if (!code) return result.statusCode === 401 || /is not configured/i.test(String(result.error || ''));
  return [10, 190, 368, 131031, 131042, 131048, 132001, 132007, 132015, 132016, 133010].includes(code);
}

async function pause(db: any, campaignId: string, runnerId: string, reason: string) {
  await db
    .from('wa_bulk_campaigns')
    .update({ run_requested: false, pause_reason: reason.slice(0, 300) })
    .eq('id', campaignId)
    .eq('runner_id', runnerId);
}

async function syncCounts(db: any, campaignId: string) {
  const stats = await db.rpc('wa_bulk_campaign_stats', { p_campaign: campaignId });
  if (stats.error) throw new Error(stats.error.message);
  const { sent, failed, skipped } = stats.data;
  await db.from('wa_bulk_campaigns').update({ sent, failed, skipped }).eq('id', campaignId);
  return stats.data as { listed: number; sent: number; failed: number; skipped: number; pending: number };
}

async function must<T>(query: PromiseLike<{ data: T; error: any }>): Promise<T> {
  const result = await query;
  if (result.error) throw new Error(result.error.message || 'Database error');
  return result.data;
}

/** The message is already out, so try hard to write down what happened to it. */
async function saveResult(db: any, rowId: string, values: Record<string, unknown>) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const saved = await db.from('wa_bulk_recipients').update(values).eq('id', rowId);
    if (!saved.error) return;
    await wait(500 * (attempt + 1));
  }
}

async function run(db: any, campaignId: string, runnerId: string) {
  const leased = await must<string | null>(db.rpc('wa_bulk_lease', { p_campaign: campaignId, p_runner: runnerId }));
  if (!leased) return;

  const heartbeat = setInterval(() => {
    void Promise.resolve(db.rpc('wa_bulk_lease', { p_campaign: campaignId, p_runner: runnerId })).catch(() => undefined);
  }, HEARTBEAT_MS);

  try {
    // Left over from a process that died mid-send. It may have gone out, so it is not sent again.
    await must(
      db.from('wa_bulk_recipients')
        .update({ status: 'failed', error: UNCONFIRMED })
        .eq('campaign_id', campaignId)
        .eq('status', 'processing'),
    );

    const campaign: any = await must(
      db.from('wa_bulk_campaigns')
        .select('id, name, segment_id, template_name, language_code, body_params, header_image_url, prepared_at, created_by')
        .eq('id', campaignId)
        .maybeSingle(),
    );
    if (!campaign) return;

    const template: any = await must(
      db.from('whatsapp_templates')
        .select('template_name, category, is_active, body_text, meta')
        .ilike('template_name', campaign.template_name)
        .maybeSingle(),
    );
    const blocked = template ? templateBlockReason(template) : 'Template not found. Sync templates first.';
    if (blocked) return await pause(db, campaignId, runnerId, blocked);
    const headerImageUrl = chosenHeaderImage(campaign, template.meta);
    if (templateNeedsImage(template.meta) && !headerImageUrl) {
      return await pause(db, campaignId, runnerId, 'This template needs a header image. Upload one before sending.');
    }

    if (!campaign.prepared_at) {
      for (;;) {
        const added = await must<number>(db.rpc('wa_bulk_prepare_chunk', { p_campaign: campaignId, p_runner: runnerId }));
        if (added < 0) return;
        if (added === 0) break;
      }
      const total = await must<number>(db.rpc('wa_bulk_finish_prepare', { p_campaign: campaignId, p_runner: runnerId }));
      if (total < 0) return;
      if (total === 0) return await pause(db, campaignId, runnerId, 'This segment has no contacts');
      await syncCounts(db, campaignId);
    }

    const params = Array.isArray(campaign.body_params) ? campaign.body_params.map((value: unknown) => String(value ?? '')) : [];
    const sendName = String(template.meta?.send_name || campaign.template_name);
    let lastSync = Date.now();
    let rateHits = 0;

    for (;;) {
      const rows = await must<Array<{ id: string; phone: string; name: string | null }>>(
        db.rpc('wa_bulk_claim', { p_campaign: campaignId, p_runner: runnerId, p_limit: CLAIM_SIZE }),
      );
      if (!rows?.length) break;

      const release = (ids: string[]) =>
        ids.length ? db.from('wa_bulk_recipients').update({ status: 'pending' }).in('id', ids).eq('status', 'processing') : null;

      let fieldsByPhone: Map<string, Record<string, string>>;
      let optedOut: Set<string>;
      let sender: Awaited<ReturnType<typeof loadActiveSender>>;
      try {
        const [contacts, dnd, active] = await Promise.all([
          must<any[]>(db.from('wa_bulk_contacts').select('phone, fields').in('phone', rows.map((row) => row.phone))),
          must<any[]>(db.from('whatsapp_dnd_numbers').select('phone_last10').in('phone_last10', rows.map((row) => row.phone.slice(-10)))),
          loadActiveSender(db),
        ]);
        fieldsByPhone = new Map((contacts || []).map((row) => [row.phone, row.fields || {}]));
        optedOut = new Set((dnd || []).map((row) => String(row.phone_last10)));
        sender = active;
      } catch (error) {
        // Nothing has been sent from this batch yet, so it is safe to hand back.
        await release(rows.map((row) => row.id));
        throw error;
      }

      const queue = [...rows];
      let limited = false;
      let blockedBy = '';
      let okCount = 0;
      let failCount = 0;
      let lastError = '';

      const worker = async () => {
        for (;;) {
          if (limited || blockedBy) return;
          const row = queue.shift();
          if (!row) return;
          if (optedOut.has(row.phone.slice(-10))) {
            await saveResult(db, row.id, { status: 'skipped', error: 'Do not disturb' });
            continue;
          }
          const filled = fillParams(params, row.name || '', fieldsByPhone.get(row.phone) || {});
          const result = await sendTemplateMessage({
            phoneNumber: row.phone,
            templateName: sendName,
            templateParams: filled,
            languageCode: campaign.language_code || 'en',
            headerImageUrl,
            sender,
          });
          if (isRateLimited(result)) {
            limited = true;
            queue.push(row);
            return;
          }
          if (stopsCampaign(result)) {
            // WhatsApp refused it outright, so this number can be tried again later.
            blockedBy = result.error || 'WhatsApp refused the message';
            queue.push(row);
            return;
          }
          const now = new Date().toISOString();
          if (result.success) okCount += 1;
          else {
            failCount += 1;
            lastError = result.error || 'Send failed';
          }
          await saveResult(db, row.id, {
            status: result.success ? 'sent' : 'failed',
            error: result.success ? null : lastError,
            message_id: result.messageId || null,
            sent_at: now,
          });
          // Archived as the customer saw it, so the chat can show the same message.
          const view = buildTemplateView(template, filled, headerImageUrl);
          await db.from('whatsapp_messages').insert({
            provider_message_id: result.messageId || null,
            direction: 'OUTBOUND',
            message_type: 'TEMPLATE',
            recipient_phone: row.phone,
            template_name: campaign.template_name,
            template_language: campaign.language_code || 'en',
            text_body: view.body || `Template: ${campaign.template_name}`,
            media_url: view.image || null,
            media_mime_type: view.image ? 'image/jpeg' : null,
            status: result.success ? 'SENT' : 'FAILED',
            status_at: now,
            error_message: result.success ? null : lastError,
            payload: { source: 'bulk', response: result.raw || null },
            meta: { source: 'bulk', campaign_id: campaignId, campaign_name: campaign.name, template_view: view, actor_id: campaign.created_by, phone_number_id: sender?.phoneNumberId || null },
            created_by: campaign.created_by,
            updated_at: now,
          });
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, worker));
      if (queue.length) await release(queue.map((row) => row.id));

      if (Date.now() - lastSync > COUNT_SYNC_MS || limited || blockedBy) {
        await syncCounts(db, campaignId);
        lastSync = Date.now();
      }
      if (blockedBy) return await pause(db, campaignId, runnerId, `WhatsApp: ${blockedBy}`);
      if (limited) {
        rateHits += 1;
        if (rateHits >= MAX_RATE_HITS) {
          return await pause(db, campaignId, runnerId, 'WhatsApp keeps limiting the speed. Continue after some time.');
        }
        await wait(RATE_WAIT_MS);
        continue;
      }
      rateHits = 0;
      // A whole batch failing means something is wrong beyond these numbers.
      if (!okCount && failCount >= CLAIM_SIZE / 2) {
        return await pause(db, campaignId, runnerId, `The last ${failCount} messages all failed: ${lastError}`);
      }
    }

    const stats = await syncCounts(db, campaignId);
    if (stats.pending === 0) {
      await db
        .from('wa_bulk_campaigns')
        .update({ status: 'completed', run_requested: false, pause_reason: null, finished_at: new Date().toISOString() })
        .eq('id', campaignId)
        .eq('runner_id', runnerId)
        .eq('status', 'sending');
    }
  } finally {
    clearInterval(heartbeat);
    // Let the next Continue start at once instead of waiting for the lease to run out.
    await db.from('wa_bulk_campaigns').update({ lease_until: null }).eq('id', campaignId).eq('runner_id', runnerId);
  }
}

/** Start the campaign in the background. Safe to call again: a running campaign is left alone. */
export function kickCampaign(db: any, campaignId: string) {
  if (running.has(campaignId)) return;
  running.add(campaignId);
  void run(db, campaignId, randomUUID())
    .catch((error) => console.error('[whatsapp-bulk] campaign', campaignId, error?.message || error))
    .finally(() => running.delete(campaignId));
}

/** Pick up campaigns that should be running but have no live process. */
export async function resumeWaitingCampaigns(db: any) {
  const found = await db
    .from('wa_bulk_campaigns')
    .select('id, lease_until')
    .eq('run_requested', true)
    .in('status', ['preparing', 'sending']);
  if (found.error) return { resumed: 0, error: found.error.message as string };
  const waiting = (found.data || []).filter(
    (row: { lease_until: string | null }) => !row.lease_until || new Date(row.lease_until).getTime() < Date.now(),
  );
  waiting.forEach((row: { id: string }) => kickCampaign(db, row.id));
  return { resumed: waiting.length };
}
