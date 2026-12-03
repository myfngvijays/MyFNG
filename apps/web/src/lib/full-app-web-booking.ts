import { parseLeadServiceIds } from '@/lib/crm/serviceDoneRequiredFields';

const PLACEHOLDER_SERVICE =
  /^(whatsapp(\s+enquiry)?|incoming(\s+sarv)?\s+call|car[\s_]?service|home[\s_]?service|normal|service|rsa)$/i;

function leadMeta(payload: Record<string, unknown>): Record<string, unknown> {
  return payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
    ? (payload.meta as Record<string, unknown>)
    : {};
}

function couponMeta(payload: Record<string, unknown>): Record<string, unknown> {
  return payload.coupon_meta && typeof payload.coupon_meta === 'object' && !Array.isArray(payload.coupon_meta)
    ? (payload.coupon_meta as Record<string, unknown>)
    : {};
}

function hasBookedServiceSelection(payload: Record<string, unknown>): boolean {
  if (parseLeadServiceIds(payload as Record<string, unknown>).length > 0) return true;
  const st = String(payload.service_type || '')
    .trim()
    .replace(/_/g, ' ');
  if (!st || PLACEHOLDER_SERVICE.test(st)) return false;
  return true;
}

/**
 * Completed App / Website checkout (full booking) — not OTP stub, MISA, membership claim, or half draft.
 * Used for telecaller + manager `full_booking_template_whatsapp` only.
 */
export function isFullAppWebBookingPayload(payload: Record<string, unknown>): boolean {
  if (payload.is_incomplete === true) return false;

  const meta = leadMeta(payload);
  const cmeta = couponMeta(payload);

  if (meta.membership_claim) return false;
  if (cmeta.website_booking_abandoned === true) return false;
  if (meta.whatsapp_enquiry || meta.telecrm_whatsapp) return false;
  if (cmeta.whatsapp_enquiry || cmeta.telecrm_whatsapp) return false;

  const from = String(payload.created_from || '').toUpperCase();
  const src = String(payload.lead_source || '').toUpperCase();
  const hay = `${from} ${src}`;

  if (/MISA|TELECRM|SARV|INCOMING|WHATSAPP\s*ENQUIRY|MEMBERSHIP\s*CLAIM/i.test(hay)) return false;
  if (String(payload.description || '').toUpperCase().includes('[MEMBERSHIP CLAIM]')) return false;

  const appWebFrom = /^(MOBILE_APP|MOBILE_PUBLIC|WEB|WEBSITE|CUSTOMER_APP)$/.test(from);
  const appWebSrc = /APP\s*BOOKING|WEBSITE|DELHI_SERVICE/i.test(src);
  if (!appWebFrom && !appWebSrc) return false;

  const amount = Number(payload.estimated_amount ?? payload.actual_amount ?? 0);
  const hasPaidQuote = Number.isFinite(amount) && amount > 0;
  if (!hasPaidQuote) return false;

  const hasSlot = Boolean(
    String(payload.preferred_slot_start || payload.preferred_date || '').trim(),
  );
  if (!hasSlot) return false;

  if (!hasBookedServiceSelection(payload)) return false;

  return true;
}