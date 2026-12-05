import {
  isServiceDoneReconfirmOnly,
  isServiceDoneResult,
} from '@/lib/crm/repeatServiceDoneGate';
import { normalizeCrmResult } from '@/lib/crm/apiTemplateShared';

function str(v: unknown) {
  return String(v ?? '').trim();
}

function phone10(v: unknown) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length > 10 ? d.slice(-10) : d;
}

export type ServiceDoneLeadSnapshot = {
  customer_name?: string | null;
  customer_phone?: string | null;
  vehicle_number?: string | null;
  vehicle_make?: string | null;
  vehicle_model?: string | null;
  workshop_id?: string | null;
  service_type?: string | null;
  service_type_ids?: unknown;
  subservice_ids?: unknown;
};

export function parseLeadServiceIds(lead: ServiceDoneLeadSnapshot): string[] {
  const buckets = [lead.service_type_ids, lead.subservice_ids];
  const out: string[] = [];
  for (const raw of buckets) {
    if (Array.isArray(raw)) {
      for (const id of raw) {
        const s = str(id);
        if (s) out.push(s);
      }
      continue;
    }
    if (typeof raw === 'string' && raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            const s = str(id);
            if (s) out.push(s);
          }
        }
      } catch {
        /* ignore */
      }
    }
  }
  return out;
}

/** Requires full profile before every Service Done that posts to autocare (restore included). */
export function mustValidateServiceDoneProfile(input: {
  prevResult?: unknown;
  nextMeta: Record<string, any>;
  serviceDoneMode?: string;
  serviceDoneReconfirm?: boolean;
}): boolean {
  if (!isServiceDoneResult(input.nextMeta.last_call_result)) return false;
  const prev = normalizeCrmResult(input.prevResult);
  const next = normalizeCrmResult(input.nextMeta.last_call_result);
  if (prev !== 'SERVICE_DONE') return true;
  if (input.serviceDoneMode === 'new_visit') return true;
  if (next === 'SERVICE_DONE' && prev === 'SERVICE_DONE') return false;
  return true;
}

export function serviceDoneRequiredFieldLabels(lead: ServiceDoneLeadSnapshot): string[] {
  const missing: string[] = [];
  if (!str(lead.customer_name)) missing.push('Name');
  if (!/^[6-9]\d{9}$/.test(phone10(lead.customer_phone))) missing.push('Phone number');
  const reg = str(lead.vehicle_number).toUpperCase();
  if (!reg || reg === 'PENDING' || reg === 'NA') missing.push('Car number');
  if (!str(lead.vehicle_make) && !str(lead.vehicle_model)) missing.push('Car model');
  if (!str(lead.workshop_id)) missing.push('Workshop');
  // Package must be picked from the list; free text like "Car Service" / "WhatsApp Enquiry" is not enough.
  if (!parseLeadServiceIds(lead).length) missing.push('Service package');
  return missing;
}

export function leadRowForServiceDoneCheck(
  lead: Record<string, any>,
  patch?: Record<string, any> | null,
): ServiceDoneLeadSnapshot {
  const p = patch && typeof patch === 'object' ? patch : {};
  return {
    customer_name: p.customer_name ?? lead.customer_name,
    customer_phone: p.customer_phone ?? lead.customer_phone,
    vehicle_number: p.vehicle_number ?? lead.vehicle_number,
    vehicle_make: p.vehicle_make ?? lead.vehicle_make,
    vehicle_model: p.vehicle_model ?? lead.vehicle_model,
    workshop_id: p.workshop_id ?? lead.workshop_id,
    service_type: p.service_type ?? lead.service_type,
    service_type_ids: p.service_type_ids ?? lead.service_type_ids,
    subservice_ids: p.subservice_ids ?? lead.subservice_ids,
  };
}

export function bodyPatchForServiceDoneCheck(body: Record<string, any> | null | undefined) {
  const b = body && typeof body === 'object' ? body : {};
  const patch: Record<string, unknown> = {};
  const copy = (key: string) => {
    if (b[key] !== undefined) patch[key] = b[key];
  };
  for (const key of [
    'customer_name',
    'customer_phone',
    'vehicle_number',
    'vehicle_make',
    'vehicle_model',
    'workshop_id',
    'service_type',
    'service_type_ids',
    'subservice_ids',
  ]) {
    copy(key);
  }
  if (Array.isArray(b.service_types)) patch.service_type_ids = b.service_types;
  if (Array.isArray(b.service_addons)) patch.subservice_ids = b.service_addons;
  return patch;
}

export function serviceDoneRequiredFieldsMessage(
  lead: ServiceDoneLeadSnapshot,
  gate: {
    prevResult?: unknown;
    nextMeta: Record<string, any>;
    serviceDoneMode?: string;
    serviceDoneReconfirm?: boolean;
  },
): string | null {
  if (!mustValidateServiceDoneProfile(gate)) return null;
  const missing = serviceDoneRequiredFieldLabels(lead);
  const restore =
    gate.serviceDoneReconfirm || gate.serviceDoneMode === 'restore' || isServiceDoneReconfirmOnly(gate.nextMeta);
  // Restore uses the earlier service date; every other Service Done needs a date picked.
  if (!restore && !/^\d{4}-\d{2}-\d{2}/.test(str(gate.nextMeta.service_done_at))) missing.push('Service date');
  if (!missing.length) return null;
  return `Service Done ke liye ye fill karein: ${missing.join(', ')}.`;
}