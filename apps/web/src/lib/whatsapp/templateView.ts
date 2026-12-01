/** What the customer saw when a template was sent: picture, full text, footer and buttons. */
import { whatsAppTemplateParams } from '@/lib/whatsapp/visibleMessageText';
import { fillParams } from '@/lib/whatsapp/templateParams';

export type TemplateView = {
  body: string;
  header: string;
  footer: string;
  image: string;
  buttons: Array<{ text: string; type: string }>;
};

type TemplateRow = { template_name?: string | null; category?: string | null; body_text?: string | null; meta?: any };

function hasVariables(text: string) {
  return /\{\{\s*\d+\s*\}\}/.test(text);
}

export function buildTemplateView(template: TemplateRow, params: string[], headerImageUrl = ''): TemplateView {
  const components: any[] = Array.isArray(template.meta?.raw?.components) ? template.meta.raw.components : [];
  const part = (type: string) => components.find((item) => String(item?.type || '').toUpperCase() === type);
  const header = part('HEADER');
  const buttons = part('BUTTONS')?.buttons;
  const format = String(header?.format || '').toUpperCase();
  const image = headerImageUrl || String(template.meta?.header_image_url || '');
  return {
    body: String(template.body_text || '').replace(/\{\{\s*(\d+)\s*\}\}/g, (_, index) => params[Number(index) - 1] ?? ''),
    header: format === 'TEXT' && !hasVariables(String(header?.text || '')) ? String(header?.text || '') : '',
    footer: String(part('FOOTER')?.text || ''),
    image: !format || format === 'IMAGE' ? image : '',
    buttons: (Array.isArray(buttons) ? buttons : [])
      .map((button: any) => ({ text: String(button?.text || '').trim(), type: String(button?.type || '').toUpperCase() }))
      .filter((button) => button.text),
  };
}

function isArchiveLabel(row: any) {
  const text = String(row?.text_body || '').trim();
  return !text || /^template:\s*/i.test(text);
}

async function rowsIn(db: any, table: string, columns: string, column: string, values: string[]): Promise<any[]> {
  const wanted = Array.from(new Set(values.filter(Boolean)));
  if (!wanted.length) return [];
  const result = await db.from(table).select(columns).in(column, wanted);
  return result.error ? [] : result.data || [];
}

/** Add `template_view` to sent templates, including ones archived only as "Template: name". */
async function withTemplateViews(db: any, rows: any[]): Promise<any[]> {
  const isTemplate = (row: any) => row?.template_name && String(row.direction || '').toUpperCase() === 'OUTBOUND';
  const sent = rows.filter((row) => isTemplate(row) && !row.meta?.template_view);
  const campaignIds = sent.map((row) => String(row.meta?.campaign_id || ''));
  const [templates, campaigns, recipients] = await Promise.all([
    rowsIn(db, 'whatsapp_templates', 'template_name, category, body_text, meta', 'template_name', sent.map((row) => String(row.template_name))),
    rowsIn(db, 'wa_bulk_campaigns', '*', 'id', campaignIds),
    rowsIn(db, 'wa_bulk_recipients', 'message_id, name, phone', 'message_id', sent.filter((row) => row.meta?.campaign_id).map((row) => String(row.provider_message_id || ''))),
  ]);
  const contacts = await rowsIn(db, 'wa_bulk_contacts', 'phone, fields', 'phone', recipients.map((row) => String(row.phone || '')));
  const templateByName = new Map(templates.map((row) => [String(row.template_name).toLowerCase(), row]));
  const campaignById = new Map(campaigns.map((row) => [String(row.id), row]));
  const recipientByMessage = new Map(recipients.map((row) => [String(row.message_id), row]));
  const fieldsByPhone = new Map(contacts.map((row) => [String(row.phone), row.fields || {}]));

  return rows.map((row) => {
    if (!isTemplate(row)) return row;
    if (row.meta?.template_view) return { ...row, template_view: row.meta.template_view };
    const template = templateByName.get(String(row.template_name).toLowerCase());
    if (!template || String(template.category || '').toUpperCase().includes('AUTH')) return row;

    let params = whatsAppTemplateParams(row);
    const campaign = campaignById.get(String(row.meta?.campaign_id || ''));
    const recipient = recipientByMessage.get(String(row.provider_message_id || ''));
    if (!params.length && campaign && Array.isArray(campaign.body_params)) {
      // Without the recipient row the {{name}} style values are not known, so leave that text alone.
      const needsPerson = campaign.body_params.some((value: unknown) => /\{\{/.test(String(value ?? '')));
      if (recipient || !needsPerson) {
        params = fillParams(campaign.body_params.map((value: unknown) => String(value ?? '')), String(recipient?.name || ''), fieldsByPhone.get(String(recipient?.phone || '')) || {});
      }
    }
    const view = buildTemplateView(template, params, String(campaign?.header_image_url || ''));
    const known = params.length > 0 || !hasVariables(String(template.body_text || ''));
    if (!known || (!isArchiveLabel(row) && !params.length)) view.body = '';
    return { ...row, template_view: view };
  });
}

function quoteOf(row: any) {
  const view: TemplateView | undefined = row.template_view;
  const text = String(view?.body || row.text_body || row.media_caption || row.template_name || '').trim();
  return {
    id: row.id as string,
    text: text.slice(0, 160),
    image: Boolean(view?.image || String(row.media_mime_type || '').startsWith('image/')),
    outbound: String(row.direction || '').toUpperCase() === 'OUTBOUND',
  };
}

/** Sent templates as the customer saw them, and each button tap with the message it answers. */
export async function attachChatDetails(db: any, messages: any[]): Promise<any[]> {
  const rows = await withTemplateViews(db, messages);
  const byProviderId = new Map(rows.filter((row) => row.provider_message_id).map((row) => [String(row.provider_message_id), row]));
  const contextId = (row: any) =>
    String(row?.direction || '').toUpperCase() === 'INBOUND' ? String(row?.payload?.context?.id || '').trim() : '';
  const missing = rows.map(contextId).filter((id) => id && !byProviderId.has(id));
  if (missing.length) {
    const older = await rowsIn(db, 'whatsapp_messages', 'id, provider_message_id, direction, template_name, text_body, media_caption, media_mime_type, payload, meta', 'provider_message_id', missing);
    (await withTemplateViews(db, older)).forEach((row) => byProviderId.set(String(row.provider_message_id), row));
  }

  return rows.map((row) => {
    const next = { ...row };
    const view: TemplateView | undefined = row.template_view;
    if (view?.body) next.text_body = view.body;
    if (view?.image && !row.media_url) {
      next.media_url = view.image;
      next.media_mime_type = row.media_mime_type || 'image/jpeg';
    }
    const tapped = String(row.payload?.button?.text || row.payload?.interactive?.button_reply?.title || '').trim();
    if (tapped && String(row.direction || '').toUpperCase() === 'INBOUND') {
      next.text_body = tapped;
      next.button_reply = true;
    }
    const answered = byProviderId.get(contextId(row));
    if (answered) next.reply_to = quoteOf(answered);
    return next;
  });
}
