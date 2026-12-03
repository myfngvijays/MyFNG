import 'server-only';
import { formatBookingCarLabel, formatPickupDatetime, type BookingConfirmedLead } from '@/lib/services/bookingConfirmedWhatsApp';
import { isFullAppWebBookingPayload } from '@/lib/full-app-web-booking';
import { getTelecallerNewLeadWhatsAppSettings } from '@/lib/services/telecallerNewLeadWhatsApp';
import { getTelecallerTeamleadsForTelecaller } from '@/lib/notifications';
import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { sendTemplateMessage } from '@/lib/services/whatsappService';

const WHATSAPP_API_URL = process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v21.0';
const WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN || '';
const WHATSAPP_BUSINESS_ACCOUNT_ID = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '';

export const TELECALLER_FULL_BOOKING_TEMPLATE = {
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
} as const;

const LEAD_SELECT =
  'id, lead_number, customer_name, customer_phone, vehicle_number, vehicle_make, vehicle_model, vehicle_variant, pickup_required, preferred_slot_start, preferred_date, preferred_time_slot, pickup_address, customer_address, pincode, city, created_from, lead_source, estimated_amount, actual_amount, discount_amount, coupon_code, meta';

function phone10(v: unknown): string {
  const d = String(v || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : d || '—';
}

function oneLine(s: unknown, max = 220): string {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || '—';
}

function formatInr(amount: unknown): string {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return '—';
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}

function leadMeta(lead: Record<string, unknown>, payload?: Record<string, unknown>): Record<string, unknown> {
  const fromLead =
    lead.meta && typeof lead.meta === 'object' && !Array.isArray(lead.meta)
      ? (lead.meta as Record<string, unknown>)
      : {};
  const fromPayload =
    payload?.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
      ? (payload.meta as Record<string, unknown>)
      : {};
  return { ...fromLead, ...fromPayload };
}

/** Original, discount breakdown, final booked amount (App / Web checkout). */
export function buildBookingPriceWhatsAppFields(
  lead: Record<string, unknown>,
  payload?: Record<string, unknown>,
): { original: string; discount: string; booked: string } {
  const meta = leadMeta(lead, payload);
  const bundle =
    meta.booking_membership_bundle && typeof meta.booking_membership_bundle === 'object'
      ? (meta.booking_membership_bundle as Record<string, unknown>)
      : {};
  const referral =
    meta.referral_reward && typeof meta.referral_reward === 'object'
      ? (meta.referral_reward as Record<string, unknown>)
      : {};

  const finalAmount = Number(
    lead.estimated_amount ?? lead.actual_amount ?? payload?.estimated_amount ?? payload?.actual_amount ?? 0,
  );
  const serviceSubtotal = Number(meta.service_subtotal ?? payload?.subtotal ?? 0);
  const couponOnLead = Number(lead.discount_amount ?? payload?.discount_amount ?? 0);
  const couponFromBundle = Number(bundle.coupon_discount ?? 0);
  const membershipDisc = Number(bundle.discount_amount ?? 0);
  const walletDisc = Number(meta.wallet_deduction ?? 0);
  const referralDisc = Number(referral.discount_amount ?? 0);

  const couponCode = String(lead.coupon_code ?? payload?.coupon_code ?? '').trim();

  let original = serviceSubtotal;
  if (!original || original <= 0) {
    const addedBack = couponOnLead + membershipDisc + walletDisc + referralDisc;
    original = finalAmount > 0 ? finalAmount + addedBack : finalAmount;
  }
  if (!original || original <= 0) original = finalAmount;

  const discountBits: string[] = [];
  const couponAmt = couponFromBundle || couponOnLead;
  if (couponAmt > 0) {
    discountBits.push(couponCode ? `Coupon ${couponCode} ${formatInr(couponAmt)}` : `Coupon ${formatInr(couponAmt)}`);
  }
  if (membershipDisc > 0 && membershipDisc !== couponAmt) {
    discountBits.push(`Membership bundle ${formatInr(membershipDisc)}`);
  }
  if (walletDisc > 0) discountBits.push(`Wallet ${formatInr(walletDisc)}`);
  if (referralDisc > 0) discountBits.push(`Referral ${formatInr(referralDisc)}`);

  const discount = discountBits.length ? oneLine(discountBits.join(', '), 180) : 'None';

  return {
    original: formatInr(original),
    discount,
    booked: formatInr(finalAmount > 0 ? finalAmount : original),
  };
}

export function appWebBookingHeadline(
  lead: { created_from?: unknown; lead_source?: unknown },
  payload?: Record<string, unknown>,
): string {
  const from = String(payload?.created_from ?? lead.created_from ?? '').toUpperCase();
  const src = String(payload?.lead_source ?? lead.lead_source ?? '').toUpperCase();
  if (/MOBILE|APP/.test(from) || /APP\s*BOOKING/i.test(src)) return 'A New App Booking';
  return 'A New Web Booking';
}

export function buildFullBookingStaffTemplateParams(input: {
  staffName: string;
  lead: BookingConfirmedLead & { created_from?: string | null; lead_source?: string | null } & Record<
      string,
      unknown
    >;
  payload?: Record<string, unknown>;
}): string[] {
  const isPickup = input.lead.pickup_required === true;
  const when = formatPickupDatetime(input.lead);
  const schedule = isPickup ? `Pickup: ${when}` : `Visit planned: ${when}`;
  const pin = String(input.lead.pincode || '').trim();
  const pinPart = pin ? `PIN ${pin}` : '';
  let location = '—';
  if (isPickup) {
    const addr = oneLine(input.lead.pickup_address || input.lead.customer_address);
    location = [addr, pinPart].filter((x) => x && x !== '—').join(' · ') || pinPart || '—';
  } else {
    const city = oneLine(input.lead.city, 80);
    location = [city, pinPart].filter(Boolean).join(' · ') || 'Workshop visit';
  }

  const pricing = buildBookingPriceWhatsAppFields(input.lead, input.payload);

  const detailsBlock = [
    `Lead ID: ${oneLine(input.lead.lead_number, 40)}`,
    `Customer: ${oneLine(input.lead.customer_name, 80)}`,
    `Phone: ${phone10(input.lead.customer_phone)}`,
    `Car: ${oneLine(formatBookingCarLabel(input.lead), 80)}`,
    `Car No: ${oneLine(String(input.lead.vehicle_number || '').toUpperCase(), 20)}`,
    `Schedule: ${oneLine(schedule, 120)}`,
    `Location: ${oneLine(location, 180)}`,
  ].join('\n');

  const detailsForWa = detailsBlock.trim().slice(0, 900) || '—';

  return [
    oneLine(input.staffName, 60) || 'Team',
    appWebBookingHeadline(input.lead, input.payload),
    detailsForWa,
    pricing.original,
    pricing.discount,
    pricing.booked,
  ];
}

async function getFullBookingTemplateStatus() {
  if (!WHATSAPP_ACCESS_TOKEN || !WHATSAPP_BUSINESS_ACCOUNT_ID) {
    return { canSendTemplate: false, metaStatus: null, metaCategory: null };
  }
  const url = `${WHATSAPP_API_URL}/${WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates?fields=id,name,status,category&limit=50&name=${encodeURIComponent(
    TELECALLER_FULL_BOOKING_TEMPLATE.template_name,
  )}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}` },
    cache: 'no-store',
  });
  const payload = await response.json().catch(() => ({}));
  const row = (Array.isArray(payload?.data) ? payload.data : []).find(
    (r: { name?: string }) =>
      String(r?.name || '').toLowerCase() === TELECALLER_FULL_BOOKING_TEMPLATE.template_name.toLowerCase(),
  );
  if (!row) return { canSendTemplate: false, metaStatus: 'MISSING', metaCategory: null };
  const metaStatus = String(row.status || '').toUpperCase();
  const metaCategory = String(row.category || '').toUpperCase();
  const isUtility = !metaCategory || metaCategory === 'UTILITY';
  return {
    canSendTemplate: metaStatus === 'APPROVED' && isUtility,
    metaStatus,
    metaCategory: metaCategory || null,
  };
}

async function sendFullBookingStaffMessage(
  phoneNumber: string,
  params: string[],
): Promise<{ success: boolean; error?: string; messageId?: string }> {
  const templateStatus = await getFullBookingTemplateStatus();
  if (!templateStatus.canSendTemplate) {
    return {
      success: false,
      error: `${TELECALLER_FULL_BOOKING_TEMPLATE.template_name} not approved on Meta (${templateStatus.metaStatus || 'missing'})`,
    };
  }
  const result = await sendTemplateMessage({
    phoneNumber,
    templateName: TELECALLER_FULL_BOOKING_TEMPLATE.template_name,
    templateParams: params,
    languageCode: TELECALLER_FULL_BOOKING_TEMPLATE.language_code,
  });
  return { success: result.success, error: result.error, messageId: result.messageId };
}

async function notifyOneStaffFullBookingWhatsApp(input: {
  recipientUserId: string;
  lead: BookingConfirmedLead & Record<string, unknown>;
  payload?: Record<string, unknown>;
}): Promise<{ sent: boolean; reason?: string }> {
  const settings = await getTelecallerNewLeadWhatsAppSettings();
  if (!settings.enabled) return { sent: false, reason: 'disabled' };

  const { supabaseAdmin } = getSupabaseAdmin();
  if (!supabaseAdmin) return { sent: false, reason: 'no_admin' };

  const { data: user } = await supabaseAdmin
    .from('users_login')
    .select('id, full_name, phone')
    .eq('id', input.recipientUserId)
    .maybeSingle();

  const phone = String(user?.phone || '').trim();
  if (!phone) return { sent: false, reason: 'staff_no_phone' };

  const params = buildFullBookingStaffTemplateParams({
    staffName: String(user?.full_name || 'Team'),
    lead: input.lead as BookingConfirmedLead & { created_from?: string | null; lead_source?: string | null },
    payload: input.payload,
  });

  const result = await sendFullBookingStaffMessage(phone, params);
  if (!result.success) {
    console.warn('[full-booking-staff-wa]', result.error);
    return { sent: false, reason: result.error };
  }
  return { sent: true };
}

/** Telecaller + team managers — full App/Web booking details on WhatsApp. */
export async function notifyFullBookingStaffWhatsAppSafe(input: {
  telecallerId: string;
  leadId: string;
  leadPayload?: Record<string, unknown>;
}): Promise<void> {
  const telecallerId = String(input.telecallerId || '').trim();
  const leadId = String(input.leadId || '').trim();
  if (!telecallerId || !leadId) return;

  const settings = await getTelecallerNewLeadWhatsAppSettings();
  if (!settings.enabled) return;

  const templateStatus = await getFullBookingTemplateStatus();
  if (!templateStatus.canSendTemplate) return;

  const { supabaseAdmin } = getSupabaseAdmin();
  if (!supabaseAdmin) return;

  const { data: lead } = await supabaseAdmin.from('service_leads').select(LEAD_SELECT).eq('id', leadId).maybeSingle();
  if (!lead) return;

  const mergedForGate = {
    ...(lead as Record<string, unknown>),
    ...(input.leadPayload || {}),
  };
  if (!isFullAppWebBookingPayload(mergedForGate)) return;

  await notifyOneStaffFullBookingWhatsApp({
    recipientUserId: telecallerId,
    lead: lead as BookingConfirmedLead & Record<string, unknown>,
    payload: input.leadPayload,
  });

  const managerIds = await getTelecallerTeamleadsForTelecaller(telecallerId);
  await Promise.allSettled(
    managerIds
      .filter((id) => String(id) !== telecallerId)
      .map((managerId) =>
        notifyOneStaffFullBookingWhatsApp({
          recipientUserId: String(managerId),
          lead: lead as BookingConfirmedLead & Record<string, unknown>,
          payload: input.leadPayload,
        }),
      ),
  );
}

export async function createTelecallerFullBookingTemplate(actorId?: string) {
  const { ensureFullBookingWhatsAppTemplateOnMeta } = await import(
    '@/lib/services/ensureFullBookingWhatsAppTemplate'
  );
  const result = await ensureFullBookingWhatsAppTemplateOnMeta(actorId);
  if (!result.success) {
    throw new Error(result.message);
  }
  return { wabaResults: result.wabaResults, message: result.message };
}

export async function getTelecallerFullBookingTemplateStatus() {
  return getFullBookingTemplateStatus();
}