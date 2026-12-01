import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { processInboundWhatsAppMessage, summarizeInboundWhatsAppResult } from '@/lib/whatsappAgents/router';
import {
  extractInboundBrainText,
  isBrainEligibleInboundType,
} from '@/lib/whatsappBotFlow/inboundMessage';
import { tryHandleMembershipClaimWhatsAppReply, extractMembershipClaimButtonId } from '@/lib/membership-claim-approval';
import {
  extractPricingPlanListReply,
  tryHandlePricingPlanListReply,
} from '@/lib/telecaller/handlePricingPlanListReply';
import {
  ensureWhatsAppInboundServiceLead,
  extractWhatsAppReferral,
} from '@/lib/whatsappAgents/inboundServiceLead';
import {
  applyBulkWhatsAppButtonReply,
  extractTemplateButtonLabel,
  markBulkAutoReply,
  resolveTemplateButtonReply,
  type TemplateButtonReply,
} from '@/lib/whatsapp/bulkButtonLead';
import { continueWaitingBotFlow } from '@/lib/whatsappBotFlow/executor';
import { getResolvedWhatsAppAgentsCredentials } from '@/lib/whatsappAgents/shared/envConfigStore';
import { resolveWaAccountSender, runWithWaSender } from '@/lib/services/whatsappService';
import { buildWhatsAppWebhookArchivePayload } from '@/lib/whatsapp/webhookEventArchive';

type WhatsAppStatus = {
  id?: string;
  status?: string;
  timestamp?: string;
  errors?: Array<{ title?: string; details?: string; code?: number }>;
};

type WhatsAppInboundMessage = {
  id?: string;
  from?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; mime_type?: string; sha256?: string; caption?: string };
  document?: { id?: string; mime_type?: string; sha256?: string; filename?: string; caption?: string };
  audio?: { id?: string; mime_type?: string };
  video?: { id?: string; mime_type?: string; caption?: string };
  interactive?: unknown;
  button?: unknown;
  referral?: unknown;
};

type WhatsAppCallEvent = {
  id?: string;
  call_id?: string;
  conversation_id?: string;
  direction?: string;
  event?: string;
  status?: string;
  from?: string;
  to?: string;
  timestamp?: string;
  started_at?: string;
  ended_at?: string;
  duration?: number | string;
  callback_requested?: boolean;
  error?: { message?: string; details?: string };
  session?: unknown;
  candidates?: unknown;
  recording?: unknown;
  recordings?: unknown;
};

function mapStatus(status: string | undefined): 'SENT' | 'DELIVERED' | 'VIEWED' | 'FAILED' {
  const normalized = String(status || '').toLowerCase();
  if (normalized === 'delivered') return 'DELIVERED';
  if (normalized === 'read') return 'VIEWED';
  if (normalized === 'failed' || normalized === 'undelivered') return 'FAILED';
  return 'SENT';
}

function mapCallDirection(direction: string | undefined): 'INBOUND' | 'OUTBOUND' | null {
  const normalized = String(direction || '').trim().toUpperCase();
  if (['INBOUND', 'USER_INITIATED', 'CUSTOMER_INITIATED'].includes(normalized)) return 'INBOUND';
  if (['OUTBOUND', 'BUSINESS_INITIATED', 'AGENT_INITIATED'].includes(normalized)) return 'OUTBOUND';
  return null;
}

function mapCallStatus(status: string | undefined, event: string | undefined): string {
  const normalized = String(status || '').trim().toLowerCase();
  const normalizedEvent = String(event || '').trim().toLowerCase();

  if (['terminate', 'terminated', 'hangup', 'ended', 'end', 'cancel', 'cancelled', 'canceled'].includes(normalizedEvent)) return 'ENDED';
  if (['ringing', 'ring', 'incoming'].includes(normalizedEvent)) return 'RINGING';
  if (['accept', 'accepted', 'answer', 'answered', 'connected', 'connect', 'pick', 'picked'].includes(normalizedEvent)) return 'ACCEPTED';
  if (['reject', 'rejected', 'declined', 'busy', 'busy_here'].includes(normalizedEvent)) return 'REJECTED';
  if (['missed', 'no_answer', 'not_answered', 'timeout', 'unanswered'].includes(normalizedEvent)) return 'MISSED';

  if (['initiated', 'dialing', 'calling'].includes(normalized)) return 'INITIATED';
  if (['ringing', 'ring'].includes(normalized)) return 'RINGING';
  if (['accepted', 'answered', 'connected', 'in_progress', 'ongoing', 'active'].includes(normalized)) return 'ACCEPTED';
  if (['ended', 'completed', 'hangup', 'terminated', 'cancel', 'cancelled', 'canceled'].includes(normalized)) return 'ENDED';
  if (['missed', 'no_answer', 'not_answered', 'timeout', 'unanswered'].includes(normalized)) return 'MISSED';
  if (['rejected', 'declined', 'busy', 'busy_here'].includes(normalized)) return 'REJECTED';
  if (['callback_requested', 'callback'].includes(normalized)) return 'CALLBACK_REQUESTED';
  if (['failed', 'error', 'undelivered'].includes(normalized)) return 'FAILED';
  return String(status || 'INITIATED').toUpperCase();
}

function parseIsoTimestamp(unixTimestamp: string | undefined): string | null {
  const ts = Number(unixTimestamp || '');
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return new Date(ts * 1000).toISOString();
}

function parseTimestampFlexible(input: unknown): string | null {
  if (input == null) return null;
  if (typeof input === 'number' || /^\d+$/.test(String(input))) {
    const n = Number(input);
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = n > 10_000_000_000 ? n : n * 1000;
    return new Date(ms).toISOString();
  }
  const str = String(input).trim();
  if (!str) return null;
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function normalizePhone(phone: unknown): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  return digits.startsWith('91') ? digits : `91${digits}`;
}

function extractCallEvents(changeValue: any): WhatsAppCallEvent[] {
  const directCalls = Array.isArray(changeValue?.calls) ? changeValue.calls : [];
  const nestedCalls = Array.isArray(changeValue?.statuses?.calls) ? changeValue.statuses.calls : [];
  const messageCalls = Array.isArray(changeValue?.messages?.calls) ? changeValue.messages.calls : [];

  const statusCalls: any[] = [];
  const statuses = Array.isArray(changeValue?.statuses) ? changeValue.statuses : [];
  for (const s of statuses) {
    if (s && String(s?.type || '').toLowerCase() === 'call') {
      statusCalls.push({
        id: s.id,
        call_id: s.id,
        status: s.status,
        event: String(s.status || '').toLowerCase(),
        direction: 'BUSINESS_INITIATED',
        from: s.recipient_id || changeValue?.metadata?.display_phone_number,
        to: s.recipient_id,
        timestamp: s.timestamp,
        session: s.session || null,
        candidates: s.candidates || null,
      });
    }
  }

  return [...directCalls, ...nestedCalls, ...messageCalls, ...statusCalls].filter(Boolean);
}

function extractRecordings(call: WhatsAppCallEvent): any[] {
  const one = call?.recording;
  const many = Array.isArray(call?.recordings) ? call.recordings : [];
  const output: any[] = [];
  if (one && typeof one === 'object') output.push(one);
  many.forEach((rec) => {
    if (rec && typeof rec === 'object') output.push(rec);
  });
  return output;
}

function extractSessionCandidates(call: WhatsAppCallEvent): any[] {
  const fromCall = Array.isArray(call?.candidates) ? call.candidates : [];
  const sessionObj = call?.session && typeof call.session === 'object' ? (call.session as any) : null;
  const fromSession = Array.isArray(sessionObj?.candidates) ? sessionObj.candidates : [];
  return [...fromCall, ...fromSession].filter(Boolean);
}

function signatureMatches(rawBody: string, signatureHeader: string, appSecret: string): boolean {
  const expected = `sha256=${crypto
    .createHmac('sha256', appSecret)
    .update(rawBody, 'utf8')
    .digest('hex')}`;

  try {
    return crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
  } catch {
    return false;
  }
}

function isSignatureValid(
  rawBody: string,
  signatureHeader: string | null,
  appSecrets: string[],
): boolean {
  const secrets = [...new Set(appSecrets.map((secret) => secret.trim()).filter(Boolean))];
  if (!secrets.length) return true;
  if (!signatureHeader?.startsWith('sha256=')) return false;
  return secrets.some((secret) => signatureMatches(rawBody, signatureHeader, secret));
}

/**
 * Meta redelivers the same inbound message (same wamid) when our response is slow,
 * and delivers it once per subscribed app. Each delivery used to run the bots again,
 * so one "Hi" got the MISA greeting several times. This returns true when this
 * wamid was already stored, i.e. an earlier delivery owns the bot reply.
 */
async function isInboundAlreadyStored(db: any, providerMessageId: string): Promise<boolean> {
  if (!providerMessageId) return false;
  const { data, error } = await db
    .from('whatsapp_messages')
    .select('id')
    .eq('provider_message_id', providerMessageId)
    .eq('direction', 'INBOUND')
    .limit(1);
  if (error) {
    console.error('[whatsapp-webhook] inbound dedupe lookup failed:', error.message || error);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

type InboundClaim = { status: 'claimed' | 'duplicate' | 'failed'; error?: unknown };

/**
 * Stores the inbound row and decides which delivery owns the bot reply.
 * - With the unique index on provider_message_id, a parallel duplicate fails with 23505.
 * - Without it (index never applied), every parallel delivery inserts; the oldest row wins
 *   and the others delete their own copy and skip the bots.
 */
async function claimInboundMessage(
  db: any,
  inboundRow: Record<string, unknown>,
  providerMessageId: string,
): Promise<InboundClaim> {
  const { data: inserted, error: insertError } = await db
    .from('whatsapp_messages')
    .insert(inboundRow)
    .select('id')
    .maybeSingle();

  if (insertError) {
    if (String(insertError.code || '') === '23505') return { status: 'duplicate' };
    return { status: 'failed', error: insertError };
  }
  if (!providerMessageId || !inserted?.id) return { status: 'claimed' };

  const { data: rows, error: listError } = await db
    .from('whatsapp_messages')
    .select('id, created_at')
    .eq('provider_message_id', providerMessageId)
    .eq('direction', 'INBOUND')
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(10);
  if (listError || !Array.isArray(rows) || rows.length <= 1) return { status: 'claimed' };
  if (rows[0]?.id === inserted.id) return { status: 'claimed' };

  await db.from('whatsapp_messages').delete().eq('id', inserted.id);
  return { status: 'duplicate' };
}

export async function GET(request: NextRequest) {
  const mode = request.nextUrl.searchParams.get('hub.mode');
  const verifyToken = request.nextUrl.searchParams.get('hub.verify_token');
  const challenge = request.nextUrl.searchParams.get('hub.challenge');

  const creds = await getResolvedWhatsAppAgentsCredentials();
  const expectedVerify =
    creds.whatsapp_webhook_verify_token || process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '';

  if (!expectedVerify) {
    return NextResponse.json({ error: 'Webhook verify token is not configured' }, { status: 500 });
  }

  if (mode === 'subscribe' && verifyToken === expectedVerify) {
    return new NextResponse(challenge || '', { status: 200 });
  }

  return NextResponse.json({ error: 'Webhook verification failed' }, { status: 403 });
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signatureHeader = request.headers.get('x-hub-signature-256');

  const creds = await getResolvedWhatsAppAgentsCredentials();
  const appSecrets = [
    creds.whatsapp_app_secret,
    process.env.WHATSAPP_APP_SECRET || '',
    process.env.WHATSAPP_APP_SECRET_2 || '',
  ];

  if (!isSignatureValid(rawBody, signatureHeader, appSecrets)) {
    return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 });
  }

  let body: any;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const { supabaseAdmin } = getSupabaseAdmin();
  const db: any = supabaseAdmin || (await createClient());
  const now = new Date().toISOString();
  const archivePayload = buildWhatsAppWebhookArchivePayload(body);
  const { data: webhookEvent, error: webhookInsertError } = await db
    .from('whatsapp_webhook_events')
    .insert({
      event_type: 'messages',
      payload: archivePayload,
      received_at: now,
      process_status: 'RECEIVED',
    })
    .select('id')
    .maybeSingle();

  if (webhookInsertError) {
    console.error('Failed to insert webhook event:', webhookInsertError);
    return NextResponse.json(
      { error: `Webhook insert failed: ${webhookInsertError.message || 'unknown db error'}` },
      { status: 500 }
    );
  }

  const entries = Array.isArray(body?.entry) ? body.entry : [];

  // Diagnostic: log all incoming webhook fields for debugging call events
  const allFields: string[] = [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const ch of changes) {
      allFields.push(String(ch?.field || 'unknown'));
    }
  }
  console.log('[webhook] Incoming webhook:', JSON.stringify({
    webhookId: webhookEvent?.id || null,
    entryCount: entries.length,
    fields: allFields,
    hasCallsField: allFields.includes('calls'),
    payload_snippet: JSON.stringify(body).slice(0, 1500),
  }));

  let updatedCount = 0;
  let invoiceUpdatedCount = 0;
  let skippedCount = 0;
  let inboundCount = 0;
  let failedCount = 0;
  let callUpdatedCount = 0;
  let recordingUpdatedCount = 0;
  const brainTasks: Array<Promise<{ phone: string; summary: string }>> = [];

  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const changeField = String(change?.field || '').trim().toLowerCase();
      if (changeField !== 'messages' && changeField !== 'calls') continue;

      const contacts = Array.isArray(change?.value?.contacts) ? change.value.contacts : [];
      const waMetadata = change?.value?.metadata || {};
      const replySender = await resolveWaAccountSender(waMetadata?.phone_number_id);
      const inboundMessages: WhatsAppInboundMessage[] = Array.isArray(change?.value?.messages)
        ? change.value.messages
        : [];

      for (const inbound of inboundMessages) {
        const providerMessageId = String(inbound?.id || '').trim();
        const senderPhone = String(inbound?.from || '').trim() || null;
        const messageType = String(inbound?.type || 'unknown').trim().toLowerCase();
        const statusAt = parseIsoTimestamp(inbound?.timestamp);
        const contactProfile = contacts.find((c: any) => c?.wa_id === inbound?.from);
        const profileName = contactProfile?.profile?.name || null;

        // Meta retry / second app subscription for a message we already handled → no bots again.
        if (await isInboundAlreadyStored(db, providerMessageId)) {
          skippedCount += 1;
          console.log('[whatsapp-webhook] duplicate inbound delivery skipped', {
            providerMessageId,
            senderPhone,
          });
          continue;
        }

        const membershipClaimButtonId = extractMembershipClaimButtonId(inbound);
        if (senderPhone && membershipClaimButtonId) {
          try {
            const handled = await tryHandleMembershipClaimWhatsAppReply({
              supabaseAdmin: db,
              senderPhone,
              buttonId: membershipClaimButtonId,
            });
            if (handled) {
              inboundCount += 1;
              continue;
            }
          } catch (claimButtonError: unknown) {
            const message =
              claimButtonError instanceof Error ? claimButtonError.message : String(claimButtonError);
            console.error('[whatsapp-webhook] membership claim button failed:', message);
          }
        }

        let pricingPlanPointsHandled = false;
        const pricingPlanReply = extractPricingPlanListReply(inbound);
        if (senderPhone && pricingPlanReply) {
          try {
            pricingPlanPointsHandled = await tryHandlePricingPlanListReply({
              senderPhone,
              reply: pricingPlanReply,
            });
            console.log('[whatsapp-webhook] pricing plan list reply', {
              senderPhone,
              id: pricingPlanReply.id,
              title: pricingPlanReply.title,
              handled: pricingPlanPointsHandled,
            });
          } catch (pricingPlanError: unknown) {
            const message =
              pricingPlanError instanceof Error ? pricingPlanError.message : String(pricingPlanError);
            console.error('[whatsapp-webhook] pricing plan list reply failed:', message);
          }
        }

        const brainText = extractInboundBrainText(inbound);
        const textBody =
          brainText ||
          (messageType === 'text'
            ? inbound?.text?.body || null
            : messageType === 'button'
              ? JSON.stringify(inbound?.button || {})
              : null);

        const mediaObj = (inbound as any)?.[messageType] || null;
        const mediaId =
          mediaObj && typeof mediaObj === 'object' ? String(mediaObj.id || '').trim() : '';
        const mediaCaption =
          mediaObj && typeof mediaObj === 'object'
            ? mediaObj.caption || null
            : null;

        const inboundRow = {
          provider_message_id: providerMessageId || null,
          direction: 'INBOUND',
          message_type: messageType.toUpperCase(),
          sender_phone: senderPhone,
          recipient_phone: waMetadata?.display_phone_number || null,
          text_body: textBody,
          media_url: mediaId ? `/api/whatsapp/media/${encodeURIComponent(mediaId)}` : null,
          media_mime_type: mediaObj && typeof mediaObj === 'object' ? mediaObj.mime_type || null : null,
          media_caption: mediaCaption,
          status: 'RECEIVED',
          status_at: statusAt || now,
          payload: inbound,
          meta: {
            profile_name: profileName,
            metadata: waMetadata || {},
          },
          updated_at: now,
        };

        // Insert-and-claim: only one delivery of a wamid runs the bots below.
        const claim = await claimInboundMessage(db, inboundRow, providerMessageId);
        if (claim.status === 'duplicate') {
          skippedCount += 1;
          console.log('[whatsapp-webhook] parallel duplicate inbound skipped', {
            providerMessageId,
            senderPhone,
          });
          continue;
        }
        if (claim.status === 'failed') {
          failedCount += 1;
          console.error('Failed to store inbound WhatsApp message:', {
            providerMessageId,
            insertError: claim.error,
          });
          continue;
        }

        inboundCount += 1;

        let campaignBotHandled = false;
        // Create / enrich telecaller booking lead for WhatsApp (+ Meta CTWA ads)
        if (senderPhone) {
          const referral = extractWhatsAppReferral(inbound);
          const ensureLead = async () => {
            try {
              const leadResult = await ensureWhatsAppInboundServiceLead({
                phone: senderPhone,
                profileName,
                messageText: brainText || textBody,
                referral,
                providerMessageId,
                inboundReceivedAt: statusAt || now,
                businessPhone: waMetadata?.display_phone_number || null,
              });
              console.log('[whatsapp-webhook] inbound service lead', {
                senderPhone,
                businessPhone: waMetadata?.display_phone_number || null,
                created: leadResult.created,
                leadId: leadResult.leadId,
                assignedTo: leadResult.assignedTo || null,
                skipped: leadResult.skipped || null,
                hasReferral: Boolean(referral),
              });
            } catch (leadErr: any) {
              console.error('[whatsapp-webhook] inbound service lead failed:', {
                senderPhone,
                error: leadErr?.message || leadErr,
              });
            }
          };

          // Template button: the published workflow for it answers first. A path without lead
          // blocks (e.g. "Not interested") must not reopen the lead as Fresh.
          let buttonReply: TemplateButtonReply | null = null;
          let buttonApplied = false;
          if (messageType === 'button') {
            try {
              buttonReply = await resolveTemplateButtonReply({ phone: senderPhone, inbound });
            } catch (resolveError: any) {
              console.error('[whatsapp-webhook] template button lookup failed:', resolveError?.message || resolveError);
            }
          }
          const skipLead = Boolean(buttonReply?.flow && !buttonReply.flow.touchesLead);
          if (!skipLead) await ensureLead();
          if (buttonReply?.flow) {
            const resolved = buttonReply;
            try {
              const result = await runWithWaSender(replySender, () =>
                applyBulkWhatsAppButtonReply({ phone: senderPhone, inbound, profileName, resolved }),
              );
              buttonApplied = true;
              campaignBotHandled = Boolean(result?.flowStarted);
            } catch (buttonError: any) {
              console.error('[whatsapp-webhook] template button flow failed:', buttonError?.message || buttonError);
            }
            if (skipLead && !campaignBotHandled) await ensureLead();
          }

          if (!campaignBotHandled) try {
            const continued = await runWithWaSender(replySender, () => continueWaitingBotFlow({
              phone: senderPhone,
              message: extractTemplateButtonLabel(inbound) || brainText || textBody || '',
              profileName,
              inboundReceivedAt: statusAt || now,
            }));
            if (continued.handled) campaignBotHandled = true;
          } catch (continueError: any) {
            console.error('[whatsapp-webhook] waiting flow failed:', continueError?.message || continueError);
          }
          if (!campaignBotHandled && !buttonApplied) try {
            const bulkButton = await runWithWaSender(replySender, () =>
              applyBulkWhatsAppButtonReply({ phone: senderPhone, inbound, profileName, resolved: buttonReply }),
            );
            campaignBotHandled = Boolean(bulkButton?.flowStarted);
            if (!extractTemplateButtonLabel(inbound) && textBody) {
              await markBulkAutoReply(senderPhone, textBody);
            }
          } catch (bulkButtonError: any) {
            console.error('[whatsapp-webhook] bulk button lead failed:', bulkButtonError?.message || bulkButtonError);
          }
        }

        if (
          senderPhone &&
          brainText &&
          isBrainEligibleInboundType(messageType) &&
          !pricingPlanPointsHandled &&
          !campaignBotHandled
        ) {
          brainTasks.push(
            runWithWaSender(replySender, () =>
            processInboundWhatsAppMessage({
              phone: senderPhone,
              message: brainText,
              profileName,
              inboundReceivedAt: statusAt || now,
            })
            )
              .then((result) => ({
                phone: senderPhone,
                summary: summarizeInboundWhatsAppResult(result),
              }))
              .catch((brainError) => {
                const message = String(brainError?.message || brainError || 'brain_error');
                console.error('WhatsApp AI brain auto-reply failed:', {
                  senderPhone,
                  error: message,
                });
                return { phone: senderPhone, summary: `error:${message.slice(0, 120)}` };
              }),
          );
        }
      }

      const statuses: WhatsAppStatus[] = Array.isArray(change?.value?.statuses) ? change.value.statuses : [];
      for (const statusItem of statuses) {
        const providerMessageId = String(statusItem?.id || '').trim();
        if (!providerMessageId) {
          skippedCount += 1;
          continue;
        }

        const mappedStatus = mapStatus(statusItem?.status);
        const statusAt = parseIsoTimestamp(statusItem?.timestamp);
        const errorMessage = statusItem?.errors?.[0]?.details || statusItem?.errors?.[0]?.title || null;

        await db
          .from('wa_bulk_recipients')
          .update({ delivery_status: mappedStatus })
          .eq('message_id', providerMessageId);

        // Update existing outbound/inbound archive row with latest delivery status.
        const { data: existingMsgRaw } = await db
          .from('whatsapp_messages')
          .select('id, status, status_at, meta, created_at')
          .eq('provider_message_id', providerMessageId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const existingMsg: any = existingMsgRaw;
        let updatedMsg: { id?: string } | null = null;

        if (existingMsg?.id) {
          const existingMeta =
            existingMsg?.meta && typeof existingMsg.meta === 'object' ? existingMsg.meta : {};
          const existingTimestamps =
            existingMeta?.status_timestamps && typeof existingMeta.status_timestamps === 'object'
              ? existingMeta.status_timestamps
              : {};
          const nextTimestamps: Record<string, string> = { ...existingTimestamps };

          // Preserve first known "sent_at" and append downstream status timestamps.
          if (!nextTimestamps.sent_at) {
            const fallbackSentAt = existingMsg?.created_at || existingMsg?.status_at || now;
            nextTimestamps.sent_at = String(fallbackSentAt);
          }
          if (mappedStatus === 'SENT') {
            nextTimestamps.sent_at = String(statusAt || nextTimestamps.sent_at || now);
          }
          if (mappedStatus === 'DELIVERED') {
            nextTimestamps.delivered_at = String(statusAt || now);
          }
          if (mappedStatus === 'VIEWED') {
            nextTimestamps.viewed_at = String(statusAt || now);
          }
          if (mappedStatus === 'FAILED') {
            nextTimestamps.failed_at = String(statusAt || now);
          }

          const statusMeta = change?.value?.metadata || {};
          const mergedMeta = {
            ...existingMeta,
            status_raw: statusItem?.status || existingMeta?.status_raw || null,
            status_timestamps: nextTimestamps,
            business_phone: existingMeta?.business_phone || statusMeta.display_phone_number || null,
            phone_number_id: existingMeta?.phone_number_id || statusMeta.phone_number_id || null,
          };

          const { data: updatedMsgRaw } = await db
            .from('whatsapp_messages')
            .update({
              status: mappedStatus,
              status_at: statusAt || now,
              error_message: mappedStatus === 'FAILED' ? errorMessage : null,
              meta: mergedMeta,
              updated_at: now,
            })
            .eq('id', existingMsg.id)
            .select('id')
            .maybeSingle();
          updatedMsg = updatedMsgRaw || null;
        }

        if (updatedMsg?.id) {
          updatedCount += 1;
        } else {
          // Keep unmatched status payload archived for tracing.
          await db.from('whatsapp_messages').insert({
            provider_message_id: providerMessageId,
            direction: 'STATUS',
            message_type: 'STATUS',
            status: mappedStatus,
            status_at: statusAt || now,
            error_message: mappedStatus === 'FAILED' ? errorMessage : null,
            payload: statusItem,
            meta: {
              status_raw: statusItem?.status || null,
            },
            updated_at: now,
          });
        }

        // Idempotency check: if status already matches and no new timestamps, skip update.
        const { data: existingLogRaw, error: existingError } = await db
          .from('invoice_sharing_logs')
          .select('id, sharing_status, delivered_at, viewed_at')
          .eq('provider_message_id', providerMessageId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const existingLog: any = existingLogRaw;

        if (existingError) {
          // Column may not exist before migration; keep webhook endpoint non-fatal.
          skippedCount += 1;
          continue;
        }

        if (!existingLog) {
          // Status can belong to non-invoice sends; don't treat as failure/skip.
          continue;
        }

        const nextUpdate: Record<string, unknown> = {
          sharing_status: mappedStatus,
          error_message: mappedStatus === 'FAILED' ? errorMessage || 'Message delivery failed' : null,
          webhook_payload: statusItem,
        };

        if (mappedStatus === 'DELIVERED' && statusAt && !existingLog.delivered_at) {
          nextUpdate.delivered_at = statusAt;
        }
        if (mappedStatus === 'VIEWED' && statusAt && !existingLog.viewed_at) {
          nextUpdate.viewed_at = statusAt;
        }

        const sameStatus = existingLog.sharing_status === mappedStatus;
        const noFreshTimestamp =
          (mappedStatus !== 'DELIVERED' || existingLog.delivered_at || !statusAt) &&
          (mappedStatus !== 'VIEWED' || existingLog.viewed_at || !statusAt);
        if (sameStatus && noFreshTimestamp) {
          skippedCount += 1;
          continue;
        }

        await db
          .from('invoice_sharing_logs')
          .update(nextUpdate)
          .eq('id', existingLog.id);
        invoiceUpdatedCount += 1;
      }

      const callEvents = extractCallEvents(change?.value);
      if (callEvents.length > 0) {
        console.log('[webhook] Call events received:', JSON.stringify({
          count: callEvents.length,
          field: changeField,
          events: callEvents.map((c: any) => ({
            call_id: c?.call_id || c?.id,
            status: c?.status,
            event: c?.event,
            direction: c?.direction,
            has_session: !!c?.session,
            session_sdp_type: c?.session?.sdp_type,
            session_sdp_len: c?.session?.sdp?.length || 0,
          })),
        }));
      }
      for (const callItem of callEvents) {
        const providerCallId = String(callItem?.call_id || callItem?.id || '').trim();
        const mappedCallStatus = mapCallStatus(callItem?.status, callItem?.event);
        const startedAt =
          parseTimestampFlexible(callItem?.started_at) ||
          parseTimestampFlexible(callItem?.timestamp) ||
          null;
        const isTerminated = ['ENDED', 'MISSED', 'REJECTED', 'FAILED'].includes(mappedCallStatus);
        const endedAt =
          parseTimestampFlexible(callItem?.ended_at) ||
          (isTerminated ? parseTimestampFlexible(callItem?.timestamp) || now : null);
        const durationRaw = Number(callItem?.duration);
        let durationSeconds = Number.isFinite(durationRaw) && durationRaw >= 0 ? Math.floor(durationRaw) : null;
        if (durationSeconds == null && startedAt && endedAt && isTerminated) {
          const diff = Math.floor((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 1000);
          if (Number.isFinite(diff) && diff >= 0) durationSeconds = diff;
        }
        const customerPhone =
          normalizePhone(callItem?.from) || normalizePhone(callItem?.to) || normalizePhone(change?.value?.from);
        if (!customerPhone) {
          skippedCount += 1;
          continue;
        }

        const errorMessage = String(
          callItem?.error?.details || callItem?.error?.message || ''
        ).trim() || null;

        const webhookDirection = mapCallDirection(callItem?.direction);
        const callPayload = {
          provider_call_id: providerCallId || null,
          provider_conversation_id: String(callItem?.conversation_id || '').trim() || null,
          ...(webhookDirection ? { direction: webhookDirection } : {}),
          call_status: mappedCallStatus,
          customer_phone: customerPhone,
          started_at: startedAt,
          ended_at: endedAt,
          duration_seconds: durationSeconds,
          callback_requested:
            Boolean(callItem?.callback_requested) || mappedCallStatus === 'CALLBACK_REQUESTED',
          recording_available: extractRecordings(callItem).length > 0,
          recording_count: extractRecordings(callItem).length,
          error_message: errorMessage,
          payload: callItem,
          meta: {
            source: 'webhook',
            field: change?.field || null,
            ...((['ACCEPTED', 'CONNECTED'].includes(mappedCallStatus)) ? { answered_at: now } : {}),
          },
          updated_at: now,
        };

        let callLogId: string | null = null;
        if (providerCallId) {
          const { data: existingByProvider } = await db
            .from('whatsapp_call_logs')
            .select('id, direction')
            .eq('provider_call_id', providerCallId)
            .maybeSingle();

          if (existingByProvider) {
            const updatePayload = { ...callPayload };
            if (existingByProvider.direction === 'OUTBOUND' && !webhookDirection) {
              delete (updatePayload as any).direction;
            }
            await db.from('whatsapp_call_logs').update(updatePayload).eq('id', existingByProvider.id);
            callLogId = existingByProvider.id;
          } else {
            // No row with this provider_call_id. Check for a recent outbound call
            // for this phone that has no provider_call_id yet (initiated from our UI).
            const twoMinAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
            const { data: recentOutbound } = await db
              .from('whatsapp_call_logs')
              .select('id, direction')
              .eq('customer_phone', customerPhone)
              .is('provider_call_id', null)
              .gte('created_at', twoMinAgo)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            if (recentOutbound) {
              const linkPayload = { ...callPayload, provider_call_id: providerCallId };
              if (recentOutbound.direction === 'OUTBOUND' && !webhookDirection) {
                delete (linkPayload as any).direction;
              }
              await db.from('whatsapp_call_logs').update(linkPayload).eq('id', recentOutbound.id);
              callLogId = recentOutbound.id;
            } else {
              const insertPayload = { ...callPayload, direction: webhookDirection || 'INBOUND' };
              const { data: inserted, error: insertError } = await db
                .from('whatsapp_call_logs')
                .insert(insertPayload)
                .select('id')
                .maybeSingle();
              if (insertError) {
                failedCount += 1;
                continue;
              }
              callLogId = inserted?.id || null;
            }
          }
        } else {
          // Provider sometimes omits call_id for status updates.
          // In that case, patch the most recent non-terminal call for this customer.
          const { data: latestByPhone } = await db
            .from('whatsapp_call_logs')
            .select('id, call_status, direction, updated_at')
            .eq('customer_phone', customerPhone)
            .order('updated_at', { ascending: false })
            .limit(1)
            .maybeSingle();

          const latestStatus = String(latestByPhone?.call_status || '').trim().toUpperCase();
          const canPatchLatest =
            Boolean(latestByPhone?.id) &&
            !['ENDED', 'FAILED', 'MISSED', 'REJECTED'].includes(latestStatus);

          if (canPatchLatest) {
            const patchPayload = { ...callPayload };
            if (latestByPhone.direction === 'OUTBOUND' && !webhookDirection) {
              delete (patchPayload as any).direction;
            }
            const { data: updated, error: updateError } = await db
              .from('whatsapp_call_logs')
              .update(patchPayload)
              .eq('id', latestByPhone.id)
              .select('id')
              .maybeSingle();
            if (updateError) {
              failedCount += 1;
              continue;
            }
            callLogId = updated?.id || null;
          } else {
            const insertPayload = { ...callPayload, direction: webhookDirection || 'INBOUND' };
            const { data: inserted, error: insertError } = await db
              .from('whatsapp_call_logs')
              .insert(insertPayload)
              .select('id')
              .maybeSingle();
            if (insertError) {
              failedCount += 1;
              continue;
            }
            callLogId = inserted?.id || null;
          }
        }
        callUpdatedCount += 1;

        const sessionObj = callItem?.session && typeof callItem.session === 'object' ? (callItem.session as any) : null;
        const providerSessionId = String(
          sessionObj?.id || sessionObj?.session_id || sessionObj?.provider_session_id || ''
        ).trim();
        const sessionSdp = String(sessionObj?.sdp || '').trim();
        const sessionSdpType = String(sessionObj?.sdp_type || '').trim().toLowerCase();
        if (callLogId && (providerSessionId || sessionSdp)) {
          const sessionState =
            mappedCallStatus === 'ACCEPTED'
              ? 'CONNECTED'
              : mappedCallStatus === 'ENDED'
              ? 'ENDED'
              : mappedCallStatus === 'FAILED'
              ? 'FAILED'
              : 'NEGOTIATING';
          const sessionPayload: Record<string, unknown> = {
            call_log_id: callLogId,
            provider_call_id: providerCallId || null,
            provider_session_id: providerSessionId || null,
            session_state: sessionState,
            payload: sessionObj || callItem,
            meta: {
              source: 'webhook',
              field: change?.field || null,
            },
            updated_at: now,
          };
          if (sessionSdp) {
            const isOutbound = webhookDirection === 'OUTBOUND';
            if (sessionSdpType === 'answer' || sessionSdpType === 'pranswer' || isOutbound) {
              sessionPayload.answer_sdp = sessionSdp;
              sessionPayload.answer_sdp_type = sessionSdpType || 'answer';
            } else {
              sessionPayload.offer_sdp = sessionSdp;
              sessionPayload.offer_sdp_type = sessionSdpType || 'offer';
            }
          }

          if (providerSessionId) {
            await db.from('whatsapp_call_sessions').upsert(sessionPayload, {
              onConflict: 'provider_session_id',
            });
          } else {
            await db.from('whatsapp_call_sessions').insert(sessionPayload);
          }
        }

        const sessionCandidates = extractSessionCandidates(callItem);
        if (callLogId && sessionCandidates.length > 0) {
          let targetSessionId = '';
          if (providerSessionId) {
            const { data: existingSession } = await db
              .from('whatsapp_call_sessions')
              .select('id')
              .eq('provider_session_id', providerSessionId)
              .maybeSingle();
            targetSessionId = String(existingSession?.id || '');
          } else {
            const { data: latestSession } = await db
              .from('whatsapp_call_sessions')
              .select('id')
              .eq('call_log_id', callLogId)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            targetSessionId = String(latestSession?.id || '');
          }
          if (targetSessionId) {
            for (const candidateItem of sessionCandidates) {
              const candidate = String(
                candidateItem?.candidate || candidateItem?.value || candidateItem || ''
              ).trim();
              if (!candidate) continue;
              await db.from('whatsapp_call_ice_candidates').insert({
                session_id: targetSessionId,
                direction: 'INBOUND',
                candidate,
                sdp_mid: candidateItem?.sdp_mid ? String(candidateItem.sdp_mid) : null,
                sdp_mline_index:
                  candidateItem?.sdp_mline_index != null &&
                  Number.isFinite(Number(candidateItem.sdp_mline_index))
                    ? Math.floor(Number(candidateItem.sdp_mline_index))
                    : null,
                payload: candidateItem && typeof candidateItem === 'object' ? candidateItem : {},
              });
            }
          }
        }

        const recordings = extractRecordings(callItem);
        for (const recording of recordings) {
          const providerRecordingId = String(
            recording?.id || recording?.recording_id || recording?.media_id || ''
          ).trim();
          const recordingUrl = String(recording?.url || recording?.recording_url || '').trim() || null;
          const recDurationRaw = Number(recording?.duration || recording?.duration_seconds);
          const recDuration =
            Number.isFinite(recDurationRaw) && recDurationRaw >= 0 ? Math.floor(recDurationRaw) : null;
          const recSizeRaw = Number(recording?.size || recording?.size_bytes);
          const recSize = Number.isFinite(recSizeRaw) && recSizeRaw >= 0 ? Math.floor(recSizeRaw) : null;

          const recordingPayload = {
            call_log_id: callLogId,
            provider_call_id: providerCallId || null,
            provider_recording_id: providerRecordingId || null,
            recording_url: recordingUrl,
            mime_type: String(recording?.mime_type || '').trim() || null,
            duration_seconds: recDuration,
            size_bytes: recSize,
            available_at: parseTimestampFlexible(recording?.available_at) || now,
            expires_at: parseTimestampFlexible(recording?.expires_at),
            payload: recording,
            meta: {
              source: 'webhook',
            },
            updated_at: now,
          };

          if (providerRecordingId) {
            await db
              .from('whatsapp_call_recordings')
              .upsert(recordingPayload, { onConflict: 'provider_recording_id' });
          } else {
            await db.from('whatsapp_call_recordings').insert(recordingPayload);
          }
          recordingUpdatedCount += 1;
        }
      }
    }
  }

  let brainProcessNote = '';
  if (brainTasks.length > 0) {
    const brainResults = await Promise.allSettled(brainTasks);
    brainProcessNote = brainResults
      .map((entry) =>
        entry.status === 'fulfilled' ? `${entry.value.phone}:${entry.value.summary}` : 'brain:rejected',
      )
      .join('; ');
    brainProcessNote = brainProcessNote ? `brain[${brainProcessNote}]` : '';
  }

  if (webhookEvent?.id) {
    const { error: webhookUpdateError } = await db
      .from('whatsapp_webhook_events')
      .update({
        processed_at: new Date().toISOString(),
        process_status: 'PROCESSED',
        process_note: `inbound:${inboundCount}, status_updated:${updatedCount}, invoice_updated:${invoiceUpdatedCount}, calls_updated:${callUpdatedCount}, recordings_updated:${recordingUpdatedCount}, skipped:${skippedCount}, failed:${failedCount}${brainProcessNote ? `, ${brainProcessNote}` : ''}`,
      })
      .eq('id', webhookEvent.id);
    if (webhookUpdateError) {
      console.error('Failed to update webhook event:', webhookUpdateError);
    }
  }

  return NextResponse.json({
    success: true,
    inbound: inboundCount,
    updated: updatedCount,
    calls_updated: callUpdatedCount,
    recordings_updated: recordingUpdatedCount,
    skipped: skippedCount,
    failed: failedCount,
  });
}
