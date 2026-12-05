import {
  isServiceDoneReconfirmOnly,
  isServiceDoneResult,
} from './repeatServiceDoneGate';

function normalizeCrmResult(value: unknown): string {
  const v = String(value || '').trim().toUpperCase();
  return v === 'COMPLETED' ? 'SERVICE_DONE' : v;
}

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
  return false;
}

export function serviceDoneRequiredFieldLabels(lead: ServiceDoneLeadSnapshot): string[] {
  const missing: string[] = [];
  if (!str(lead.customer_name)) missing.push('Name');
  if (!/^[6-9]\d{9}$/.test(phone10(lead.customer_phone))) missing.push('Phone number');
  const reg = str(lead.vehicle_number).toUpperCase();
  if (!reg || reg === 'PENDING' || reg === 'NA') missing.push('Car number');
  if (!str(lead.vehicle_make) && !str(lead.vehicle_model)) missing.push('Car model');
  if (!str(lead.workshop_id)) missing.push('Workshop');
  // Package must be picked from the list; free text like "Car Service" is not enough.
  if (!parseLeadServiceIds(lead).length) missing.push('Service package');
  return missing;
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
  if (!restore && !/^\d{4}-\d{2}-\d{2}/.test(str(gate.nextMeta.service_done_at))) missing.push('Service date');
  if (!missing.length) return null;
  return `Service Done ke liye ye fill karein: ${missing.join(', ')}.`;
}