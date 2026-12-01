import { getResolvedWhatsAppAgentsCredentials } from '@/lib/whatsappAgents/shared/envConfigStore';

export type TemplateButtonInput = {
  type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER';
  text: string;
  url?: string;
  phone_number?: string;
};

export type BuildTemplateComponentsInput = {
  body_text: string;
  example_values?: string[];
  header_format?: '' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT';
  header_text?: string;
  header_handle?: string;
  footer?: string;
  buttons?: TemplateButtonInput[];
};

function metaAppId() {
  return String(process.env.META_APP_ID || process.env.FACEBOOK_APP_ID || '').trim();
}

export async function uploadWhatsAppTemplateSample(file: Buffer, mimeType: string) {
  const creds = await getResolvedWhatsAppAgentsCredentials(true);
  const accessToken = String(creds.whatsapp_access_token || '').trim();
  if (!accessToken) throw new Error('WHATSAPP_ACCESS_TOKEN is not configured');
  const appId = metaAppId();
  if (!appId) {
    throw new Error('Set META_APP_ID (Meta App ID) in env to create image/video/document templates.');
  }

  const apiUrl = String(creds.whatsapp_api_url || process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v21.0').replace(/\/$/, '');
  const fileLength = file.length;
  const fileType = mimeType || 'image/jpeg';

  const sessionUrl = `${apiUrl}/${appId}/uploads?file_length=${fileLength}&file_type=${encodeURIComponent(fileType)}&access_token=${encodeURIComponent(accessToken)}`;
  const sessionRes = await fetch(sessionUrl, { method: 'POST', cache: 'no-store' });
  const sessionJson = await sessionRes.json().catch(() => ({}));
  if (!sessionRes.ok) {
    const msg =
      String(sessionJson?.error?.error_user_msg || sessionJson?.error?.message || '').trim() ||
      'Meta upload session failed';
    throw new Error(msg);
  }

  const sessionId = String(sessionJson?.id || '').trim();
  if (!sessionId) throw new Error('Meta upload session id missing');

  const uploadRes = await fetch(`${apiUrl}/${sessionId}`, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${accessToken}`,
      file_offset: '0',
      'Content-Type': fileType,
    },
    body: new Uint8Array(file),
    cache: 'no-store',
  });
  const uploadJson = await uploadRes.json().catch(() => ({}));
  if (!uploadRes.ok) {
    const msg =
      String(uploadJson?.error?.error_user_msg || uploadJson?.error?.message || '').trim() ||
      'Meta media upload failed';
    throw new Error(msg);
  }

  const handle = String(uploadJson?.h || '').trim();
  if (!handle) throw new Error('Meta did not return a sample media handle');
  return handle;
}

function normalizeButtons(buttons: TemplateButtonInput[]) {
  const cleaned = buttons
    .map((button) => ({
      type: String(button.type || 'QUICK_REPLY').toUpperCase() as TemplateButtonInput['type'],
      text: String(button.text || '').trim().slice(0, 25),
      url: String(button.url || '').trim(),
      phone_number: String(button.phone_number || '').trim().replace(/\s+/g, ''),
    }))
    .filter((button) => button.text);

  if (!cleaned.length) return [];

  const hasQuick = cleaned.some((button) => button.type === 'QUICK_REPLY');
  const hasCta = cleaned.some((button) => button.type === 'URL' || button.type === 'PHONE_NUMBER');
  if (hasQuick && hasCta) {
    throw new Error('Use either Quick reply buttons or Call-to-action buttons — not both in one template.');
  }
  if (hasQuick && cleaned.length > 3) {
    throw new Error('Quick reply allows at most 3 buttons.');
  }
  if (hasCta && cleaned.length > 2) {
    throw new Error('Call-to-action allows at most 2 buttons.');
  }

  const metaButtons = cleaned.map((button) => {
    if (button.type === 'URL') {
      if (!/^https?:\/\//i.test(button.url)) throw new Error(`Button "${button.text}" needs a valid https URL.`);
      return { type: 'URL', text: button.text, url: button.url };
    }
    if (button.type === 'PHONE_NUMBER') {
      const digits = button.phone_number.replace(/\D/g, '');
      if (digits.length < 10) throw new Error(`Button "${button.text}" needs a phone number with country code.`);
      return { type: 'PHONE_NUMBER', text: button.text, phone_number: `+${digits}` };
    }
    return { type: 'QUICK_REPLY', text: button.text };
  });

  return [{ type: 'BUTTONS', buttons: metaButtons }];
}

export function buildWhatsAppTemplateComponents(input: BuildTemplateComponentsInput) {
  const components: Array<Record<string, unknown>> = [];
  const headerFormat = String(input.header_format || '').toUpperCase();

  if (headerFormat === 'TEXT') {
    const text = String(input.header_text || '').trim();
    if (!text) throw new Error('Header text is required for a text header.');
    components.push({ type: 'HEADER', format: 'TEXT', text: text.slice(0, 60) });
  } else if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(headerFormat)) {
    const handle = String(input.header_handle || '').trim();
    if (!handle) throw new Error('Upload a sample file for the media header before submitting.');
    components.push({
      type: 'HEADER',
      format: headerFormat,
      example: { header_handle: [handle] },
    });
  }

  const bodyText = String(input.body_text || '').trim();
  if (!bodyText) throw new Error('body_text is required');
  const exampleValues = Array.isArray(input.example_values)
    ? input.example_values.map((value) => String(value || '').trim()).filter(Boolean)
    : [];
  components.push({
    type: 'BODY',
    text: bodyText,
    ...(exampleValues.length ? { example: { body_text: [exampleValues] } } : {}),
  });

  const footer = String(input.footer || '').trim().slice(0, 60);
  if (footer) components.push({ type: 'FOOTER', text: footer });

  const buttonComponents = normalizeButtons(Array.isArray(input.buttons) ? input.buttons : []);
  components.push(...buttonComponents);

  return components;
}

export async function createWhatsAppTemplateOnMeta(payload: {
  template_name: string;
  language_code: string;
  category: string;
  components: Array<Record<string, unknown>>;
}) {
  const creds = await getResolvedWhatsAppAgentsCredentials(true);
  const accessToken = String(creds.whatsapp_access_token || '').trim();
  const wabaId = String(creds.whatsapp_business_account_id || '').trim();
  if (!accessToken) throw new Error('WHATSAPP_ACCESS_TOKEN is not configured');
  if (!wabaId) throw new Error('WHATSAPP_BUSINESS_ACCOUNT_ID is not configured');

  const apiUrl = String(creds.whatsapp_api_url || process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v21.0').replace(/\/$/, '');
  const response = await fetch(`${apiUrl}/${wabaId}/message_templates`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: payload.template_name,
      language: payload.language_code,
      category: payload.category,
      components: payload.components,
    }),
    cache: 'no-store',
  });

  const metaResult = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg =
      String(metaResult?.error?.error_user_msg || metaResult?.error?.message || '').trim() ||
      'Failed to create template on Meta';
    throw new Error(msg);
  }
  return metaResult;
}