/**
 * TeleCRM-style "Leadshare" clipboard text (WhatsApp group paste).
 * Web + mobile leads list use the same builder.
 */

export const CRM_LEADSHARE_SETTING_KEY = 'crm_leadshare_template';

export type LeadShareActor = {
  full_name?: string | null;
  phone?: string | null;
};

export const DEFAULT_LEADSHARE_TEMPLATE = `*Please find the lead details below:*

Name: {{SalesName}}
Sales Exe. Mobile: {{SalesMobile}}
*Pickup / Visit:* {{PickupVisit}}

*Customer Information:*

*Name:* {{CustomerName}}
*Car Number:* {{CarNumber}}
*Mobile Number:* {{MobileNumber}}
*Car Model:* {{CarModel}}

*Address:* {{Address}}

*Workshop:* {{Workshop}}

*Notes:* {{Notes}}

Best regards,
My FNG Team`;

/** Shown in the manager editor. */
export const LEADSHARE_TEMPLATE_VARIABLES: Array<{ token: string; hint: string }> = [
  { token: '{{SalesName}}', hint: 'Assigned telecaller name' },
  { token: '{{SalesMobile}}', hint: 'Assigned telecaller mobile' },
  { token: '{{PickupVisit}}', hint: 'Pickup or Visit' },
  { token: '{{CustomerName}}', hint: 'Customer name' },
  { token: '{{CarNumber}}', hint: 'Vehicle number' },
  { token: '{{MobileNumber}}', hint: 'Customer mobile with 91' },
  { token: '{{CarModel}}', hint: 'Make + model' },
  { token: '{{Address}}', hint: 'Customer address' },
  { token: '{{Notes}}', hint: 'Workshop notes (Workshop Remark on lead)' },
  { token: '{{Workshop}}', hint: 'Selected workshop name' },
];

const VAR_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

function varKey(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function str(v: unknown) {
  return String(v ?? '').trim();
}

function phoneWithCountry(phone: unknown) {
  const digits = String(phone || '').replace(/\D/g, '');
  const ten = digits.length > 10 ? digits.slice(-10) : digits;
  if (ten.length !== 10) return digits || '';
  return `91${ten}`;
}

function carModel(lead: Record<string, unknown>) {
  const parts = [lead.vehicle_make, lead.vehicle_model].map(str).filter((p) => p && p.toUpperCase() !== 'NA');
  return parts.join(' ');
}

function address(lead: Record<string, unknown>) {
  const meta = lead.coupon_meta && typeof lead.coupon_meta === 'object' ? (lead.coupon_meta as Record<string, unknown>) : {};
  const fromFields = [meta.flat_number, meta.area, meta.landmark, lead.city, lead.pincode].map(str).filter(Boolean).join(', ');
  return str(lead.customer_address) || str(lead.pickup_address) || fromFields;
}

function workshopNotes(lead: Record<string, unknown>) {
  const meta = lead.coupon_meta && typeof lead.coupon_meta === 'object' ? (lead.coupon_meta as Record<string, unknown>) : {};
  return str(meta.telecaller_remarks);
}

function workshopName(lead: Record<string, unknown>) {
  const ws = lead.workshop as { name?: string } | null | undefined;
  return str(ws?.name) || str(lead.workshop_name);
}

function pickupVisit(lead: Record<string, unknown>) {
  if (lead.pickup_required === true) return 'Pickup';
  if (lead.pickup_required === false) return 'Visit';
  return '';
}

function carNumber(lead: Record<string, unknown>) {
  const raw = str(lead.vehicle_number);
  if (!raw || raw.toUpperCase() === 'NA') return '';
  return raw.toUpperCase();
}

function salesActor(lead: Record<string, unknown>, actor?: LeadShareActor | null) {
  const assignee = lead.assigned_telecaller as { full_name?: string; phone?: string } | null | undefined;
  return {
    name: str(actor?.full_name) || str(assignee?.full_name) || 'MY FNG',
    phone: str(actor?.phone) || str(assignee?.phone) || '',
  };
}

export function buildLeadShareVariables(
  lead: Record<string, unknown>,
  actor?: LeadShareActor | null,
): Record<string, string> {
  const { name: salesName, phone: salesPhone } = salesActor(lead, actor);
  const customerName = str(lead.customer_name);
  const carNo = carNumber(lead);
  const mobile = phoneWithCountry(lead.customer_phone);
  const model = carModel(lead);
  const addr = address(lead);
  const notes = workshopNotes(lead);
  const workshop = workshopName(lead);
  const pv = pickupVisit(lead);

  const vars: Record<string, string> = {
    salesname: salesName,
    salesmobile: salesPhone,
    pickupvisit: pv,
    customername: customerName,
    carnumber: carNo,
    mobilenumber: mobile,
    carmodel: model,
    address: addr,
    notes,
    workshop,
    // TeleCRM-style aliases
    name: salesName,
    myname: salesName,
    phonewithcode: mobile,
    phone: mobile,
    carno: carNo,
    model,
    pickupvisitlabel: pv,
    remark: notes,
    telecallerremark: notes,
    workshopname: workshop,
  };
  return vars;
}

export function fillLeadShareTemplate(template: string, vars: Record<string, string>): string {
  return String(template || '').replace(VAR_RE, (_m, name: string) => vars[varKey(name)] ?? '');
}

export function buildLeadShareClipboardText(
  lead: Record<string, unknown>,
  actor?: LeadShareActor | null,
  template?: string | null,
): string {
  const tpl = (template || '').trim() || DEFAULT_LEADSHARE_TEMPLATE;
  const vars = buildLeadShareVariables(lead, actor);
  return fillLeadShareTemplate(tpl, vars);
}

export function normalizeLeadShareTemplate(raw: unknown): string {
  const t = String(raw ?? '').trim();
  return t || DEFAULT_LEADSHARE_TEMPLATE;
}