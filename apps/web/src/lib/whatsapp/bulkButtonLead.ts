import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { findLatestServiceLeadByPhone } from '@/lib/service-lead-reopen';
import { fillNewLeadFromHistory } from '@/lib/telecaller/phoneLeadGuard';
import { addLeadTags, ensureTagIdsByNames } from '@/lib/telecaller/crmLeadTagsApply';
import {
  branchTouchesLead,
  canStartFromButton,
  templateButtonBranch,
} from '@/lib/whatsappBotFlow/templateButtonFlow';
import { normalizeBotFlowGraph } from '@/lib/whatsappBotFlow/validation';

function phone91(raw: string) {
  const digits = String(raw || '').replace(/\D/g, '');
  const last10 = digits.slice(-10);
  if (last10.length !== 10) return '';
  return `91${last10}`;
}

export function looksLikeAutoReply(text: string) {
  return /auto[\s-]?reply|automatic reply|currently unavailable|out of office|will get back|i'?m driving|away from (my )?phone|thank you for (your|the) message|can'?t talk right now|not available right now/i.test(text);
}

export async function markBulkAutoReply(rawPhone: string, text: string) {
  const phone = phone91(rawPhone);
  const body = String(text || '').trim();
  if (!phone || !looksLikeAutoReply(body)) return { matched: false };
  const { supabaseAdmin } = getSupabaseAdmin();
  if (!supabaseAdmin) return { matched: false };
  const db = supabaseAdmin as any;
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const last10 = phone.slice(-10);
  const recipients = await db
    .from('wa_bulk_recipients')
    .select('id, phone, sent_at')
    .eq('status', 'sent')
    .gte('sent_at', since)
    .order('sent_at', { ascending: false })
    .limit(40);
  const recipient = (recipients.data || []).find((row: { phone?: string }) => String(row.phone || '').replace(/\D/g, '').endsWith(last10));
  if (!recipient?.id) return { matched: false };
  const updated = await db.from('wa_bulk_recipients').update({
    reply_kind: 'auto',
    reply_button: body.slice(0, 80),
    replied_at: new Date().toISOString(),
  }).eq('id', recipient.id);
  if (updated.error && /reply_kind/i.test(updated.error.message || '')) {
    await db.from('wa_bulk_recipients').update({
      reply_button: `Auto replied: ${body}`.slice(0, 80),
      replied_at: new Date().toISOString(),
    }).eq('id', recipient.id);
  }
  return { matched: true };
}

type ButtonFlow = { flowId: string; touchesLead: boolean };

/**
 * Which workflow answers this template button.
 * 1. The one chosen under Campaign buttons, when it is live and has this button.
 * 2. Otherwise any published workflow whose first block is this template with this button wired.
 */
async function resolveTemplateButtonFlow(
  db: any,
  templateName: string,
  button: string,
  autoMatch: boolean,
): Promise<ButtonFlow | null> {
  const wanted = button.trim().toLowerCase();
  const sentName = templateName.trim();
  if (!wanted || !sentName) return null;

  // Bulk copies of a template keep their own name and the Meta name in meta.send_name.
  const [byName, bySendName, mappings] = await Promise.all([
    db.from('whatsapp_templates').select('template_name, meta').eq('template_name', sentName).limit(5),
    db.from('whatsapp_templates').select('template_name, meta').eq('meta->>send_name', sentName).limit(20),
    db.from('wa_bulk_button_flows').select('template_name, button_text, bot_flow_id'),
  ]);
  const names = new Set<string>([sentName.toLowerCase()]);
  for (const row of [...(byName.data || []), ...(bySendName.data || [])]) {
    for (const name of [row?.template_name, row?.meta?.send_name]) {
      const clean = String(name || '').trim().toLowerCase();
      if (clean) names.add(clean);
    }
  }

  const { loadPublishedFlowById } = await import('@/lib/whatsappBotFlow/executor');
  const mapped = (mappings.data || []).find(
    (row: { template_name?: string; button_text?: string; bot_flow_id?: string }) =>
      row.bot_flow_id
      && names.has(String(row.template_name || '').trim().toLowerCase())
      && String(row.button_text || '').trim().toLowerCase() === wanted,
  );
  if (mapped) {
    const loaded = await loadPublishedFlowById(String(mapped.bot_flow_id));
    if (loaded && canStartFromButton(loaded.graph, button)) {
      return { flowId: loaded.flowId, touchesLead: branchTouchesLead(loaded.graph, button) };
    }
  }
  if (!autoMatch) return null;

  const flows = await db
    .from('bot_flows')
    .select('id, active_version_id')
    .eq('status', 'PUBLISHED')
    .not('active_version_id', 'is', null)
    .limit(500);
  if (flows.error) console.error('[template-button-flow] flows lookup failed', flows.error.message);
  const versionIds: string[] = (flows.data || []).map((row: { active_version_id: string }) => row.active_version_id);
  const matches: Array<{ flow: ButtonFlow; publishedAt: string }> = [];
  for (let i = 0; i < versionIds.length; i += 100) {
    const versions = await db
      .from('bot_flow_versions')
      .select('bot_flow_id, graph_json, published_at')
      .in('id', versionIds.slice(i, i + 100))
      .eq('status', 'PUBLISHED');
    if (versions.error) console.error('[template-button-flow] versions lookup failed', versions.error.message);
    for (const row of versions.data || []) {
      const graph = normalizeBotFlowGraph(row.graph_json);
      if (!templateButtonBranch(graph, names, button)) continue;
      matches.push({
        flow: { flowId: String(row.bot_flow_id), touchesLead: branchTouchesLead(graph, button) },
        publishedAt: String(row.published_at || ''),
      });
    }
  }
  // Several workflows for one template: the one published last wins.
  matches.sort((x, y) => y.publishedAt.localeCompare(x.publishedAt));
  if (matches.length) return matches[0].flow;
  return null;
}

export function extractTemplateButtonLabel(inbound: any): string {
  const button = inbound?.button;
  if (button && typeof button === 'object') {
    const text = String(button.text || button.payload || '').trim();
    if (text) return text;
  }
  const reply = inbound?.interactive?.button_reply;
  if (reply && typeof reply === 'object') {
    return String(reply.title || reply.id || '').trim();
  }
  return '';
}

type CampaignRow = { id: string; name?: string; template_name?: string; button_map?: unknown };

export type TemplateButtonReply = {
  db: any;
  label: string;
  phone: string;
  templateName: string;
  recipient: { id: string; campaign_id?: string | null; name?: string | null; sent_at?: string | null } | null;
  campaign: CampaignRow | null;
  flow: ButtonFlow | null;
};

/** Finds the template this button belongs to and the workflow that should answer it. Changes nothing. */
export async function resolveTemplateButtonReply(input: {
  phone: string;
  inbound: any;
}): Promise<TemplateButtonReply | null> {
  const label = extractTemplateButtonLabel(input.inbound);
  const phone = phone91(input.phone);
  if (!label || !phone) return null;

  const { supabaseAdmin } = getSupabaseAdmin();
  if (!supabaseAdmin) return null;
  const db = supabaseAdmin as any;

  const isTemplateButton = String(input.inbound?.type || '').toLowerCase() === 'button';
  // WhatsApp says which message the button was on; only guess from recent sends without it.
  const contextId = isTemplateButton ? String(input.inbound?.context?.id || '').trim() : '';
  let recipient: TemplateButtonReply['recipient'] = null;
  let templateName = '';
  if (contextId) {
    const [sentTo, sentMessage] = await Promise.all([
      db.from('wa_bulk_recipients').select('id, campaign_id, name, sent_at').eq('message_id', contextId).limit(1),
      db.from('whatsapp_messages').select('template_name').eq('provider_message_id', contextId).limit(1),
    ]);
    recipient = sentTo.data?.[0] || null;
    templateName = String(sentMessage.data?.[0]?.template_name || '').trim();
  }

  const last10 = phone.slice(-10);
  if (!recipient && !templateName) {
    const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const recipients = await db
      .from('wa_bulk_recipients')
      .select('id, campaign_id, name, sent_at')
      .eq('phone', phone)
      .eq('status', 'sent')
      .gte('sent_at', since)
      .order('sent_at', { ascending: false })
      .limit(8);
    recipient = recipients.data?.[0] || null;
  }

  let campaign: CampaignRow | null = null;
  if (recipient?.campaign_id) {
    const campaigns = await db
      .from('wa_bulk_campaigns')
      .select('id, name, template_name, button_map')
      .eq('id', recipient.campaign_id)
      .maybeSingle();
    campaign = campaigns.data || null;
  }

  if (!templateName && contextId && campaign?.template_name) {
    templateName = String(campaign.template_name).trim();
  }
  if (!templateName) {
    const recentTemplate = await db
      .from('whatsapp_messages')
      .select('template_name, created_at')
      .eq('direction', 'OUTBOUND')
      .eq('message_type', 'TEMPLATE')
      .or(`recipient_phone.eq.${phone},recipient_phone.eq.${last10},recipient_phone.eq.91${last10}`)
      .order('created_at', { ascending: false })
      .limit(6);
    const sentTemplate = (recentTemplate.data || []).find((row: { template_name?: string }) => String(row.template_name || '').trim());
    const campaignAt = recipient?.sent_at ? new Date(recipient.sent_at).getTime() : 0;
    const templateAt = sentTemplate?.created_at ? new Date(sentTemplate.created_at).getTime() : 0;
    templateName =
      templateAt >= campaignAt && sentTemplate?.template_name
        ? String(sentTemplate.template_name).trim()
        : String(campaign?.template_name || sentTemplate?.template_name || '').trim();
  }
  if (!templateName) return null;

  const flow = await resolveTemplateButtonFlow(db, templateName, label, isTemplateButton);
  return { db, label, phone, templateName, recipient, campaign, flow };
}

export async function applyBulkWhatsAppButtonReply(input: {
  phone: string;
  inbound: any;
  profileName?: string | null;
  resolved?: TemplateButtonReply | null;
}) {
  const reply = input.resolved || (await resolveTemplateButtonReply(input));
  if (!reply) return { matched: false };
  const { db, label, phone, templateName, recipient, campaign } = reply;
  const flowId = reply.flow?.flowId || null;

  const wanted = label.toLowerCase();
  const buttonMap = (Array.isArray(campaign?.button_map) ? campaign?.button_map : []) as any[];
  const mapping = buttonMap.find(
    (item: any) => String(item?.text || '').trim().toLowerCase() === wanted,
  );
  const createsLead = mapping?.action === 'create_lead';
  const tag = String(mapping?.tag || label).trim() || label;
  let createdLeadId: string | null = null;

  if (recipient?.id) {
    await db
      .from('wa_bulk_recipients')
      .update({ reply_button: label, replied_at: new Date().toISOString() })
      .eq('id', recipient.id);
  }

  // The workflow decides what happens. The default lead steps below run only when none did.
  let flowStarted = false;
  try {
    if (flowId) {
      const contact = await db.from('wa_bulk_contacts').select('name, fields').eq('phone', phone).maybeSingle();
      const fields = contact.data?.fields && typeof contact.data.fields === 'object' ? contact.data.fields : {};
      const { executeBotFlow } = await import('@/lib/whatsappBotFlow/executor');
      const { DEFAULT_WHATSAPP_BRAIN_CONFIG } = await import('@/lib/whatsappBotFlow/brainConfig');
      const run = await executeBotFlow({
        phone,
        message: label,
        profileName: input.profileName || contact.data?.name || recipient?.name || null,
        config: DEFAULT_WHATSAPP_BRAIN_CONFIG,
        inboundReceivedAt: new Date().toISOString(),
        flowId,
        forceStart: true,
        extraVariables: {
          name: String(contact.data?.name || recipient?.name || input.profileName || ''),
          button: label,
          template: templateName,
          ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, String(value ?? '')])),
        },
      });
      flowStarted = Boolean(run.ran || run.handled || run.sent);
      if (!flowStarted) console.error('[bulk-button-flow] not started', { flowId, templateName, label, reason: run.skippedReason });
    }
  } catch (error) {
    console.error('[bulk-button-flow]', error);
  }

  if (createsLead && !flowStarted) {
  const phone10 = phone.slice(-10);
  const contact = await db.from('wa_bulk_contacts').select('name, fields').eq('phone', phone).maybeSingle();
  const fields = contact.data?.fields && typeof contact.data.fields === 'object' ? contact.data.fields : {};
  const carNumber = String(fields.car_number || fields.vehicle_number || fields.car_no || '').trim();
  let lead = await findLatestServiceLeadByPhone(db, phone10);
  const note = `WhatsApp button “${label}” on ${templateName}`;
  if (!lead?.id) {
    const now = new Date().toISOString();
    const fresh: Record<string, unknown> = {
        lead_number: `L-WA${Date.now().toString().slice(-8)}`,
        lead_type: 'NORMAL',
        lead_source: 'WhatsApp',
        created_from: 'WHATSAPP',
        status: 'NEW',
        customer_name: contact.data?.name || input.profileName || recipient?.name || `WhatsApp ${phone10.slice(-4)}`,
        customer_phone: phone10,
        vehicle_number: carNumber ? carNumber.slice(0, 20) : 'NA',
        service_type: 'Car Service',
        description: note,
        problem_description: label,
        lead_priority: 'NORMAL',
        telecaller_remarks: note,
        coupon_meta: {
          whatsapp_bulk: true,
          whatsapp_button: label,
          last_call_label: label,
          bulk_campaign_id: campaign?.id || null,
        },
        created_at: now,
        updated_at: now,
    };
    await fillNewLeadFromHistory(db, fresh);
    const inserted = await db
      .from('service_leads')
      .insert(fresh)
      .select('id, lead_number, coupon_meta')
      .maybeSingle();
    lead = inserted.data;
    createdLeadId = lead?.id ? String(lead.id) : null;
  } else {
    const prev =
      lead.coupon_meta && typeof lead.coupon_meta === 'object' && !Array.isArray(lead.coupon_meta)
        ? lead.coupon_meta
        : {};
    await db
      .from('service_leads')
      .update({
        problem_description: label,
        telecaller_remarks: note,
        lead_source: lead.lead_source || 'WhatsApp',
        coupon_meta: {
          ...prev,
          whatsapp_bulk: true,
          whatsapp_button: label,
          last_call_label: label,
          bulk_campaign_id: campaign?.id || null,
        },
        updated_at: new Date().toISOString(),
      })
      .eq('id', lead.id);
    createdLeadId = String(lead.id);
  }

  if (lead?.id) {
    try {
      const tagIds = await ensureTagIdsByNames([tag, 'WhatsApp Bulk'], { parentName: 'WhatsApp Bulk' });
      if (tagIds.length) await addLeadTags(String(lead.id), tagIds);
    } catch {
      // Tagging is extra. The lead row is the part TeleCRM needs.
    }
  }
  }

  if (!flowStarted && !/not\s*interested/i.test(label)) {
    try {
      const { markWhatsAppLeadFresh } = await import('@/lib/whatsappBotFlow/executor');
      await markWhatsAppLeadFresh(phone, {
        name: String(input.profileName || recipient?.name || ''),
        button: label,
        template: templateName,
      });
    } catch (error) {
      console.error('[bulk-button-fresh]', error);
    }
  }

  return { matched: true, leadId: createdLeadId, button: label, flowId, flowStarted };
}
