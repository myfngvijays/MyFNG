import 'server-only';
import { isServiceDoneReconfirmOnly } from '@/lib/crm/repeatServiceDoneGate';
import { importedRepeatChecked } from '@/lib/crm/repeatCustomer';
import { dayYmd } from '@/lib/crm/serviceVisits';

function str(v: unknown) {
  return String(v ?? '').trim();
}

function phone10(v: unknown) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length > 10 ? d.slice(-10) : d;
}

export function normalizeCrmResult(value: unknown): string {
  const v = String(value || '').trim().toUpperCase();
  return v === 'COMPLETED' ? 'SERVICE_DONE' : v;
}

export function serviceDoneVisitKey(meta: Record<string, any>): string {
  return String(meta.service_done_at || '').trim().slice(0, 10);
}

/** Lead already produced a row on myfngautocare (this lead record). */
export function priorWorkshopApiSent(meta: Record<string, any>): boolean {
  return Boolean(
    String(meta.service_done_api_sent_at || '').trim() ||
      String(meta.service_done_api_visit_at || '').trim(),
  );
}

/**
 * Same lead, another completed service → allow a new workshop-leads POST.
 * Repeat checkbox OR any earlier successful API send on this lead (first visit already went).
 */
export function allowAnotherServiceDoneApi(lead: Record<string, any>, meta: Record<string, any>): boolean {
  if (!priorWorkshopApiSent(meta)) return true;
  return importedRepeatChecked(lead);
}

/** Block only when this exact service_done date was already posted successfully. */
export function alreadySentThisServiceVisit(meta: Record<string, any>): boolean {
  const visitKey = serviceDoneVisitKey(meta);
  const sentVisitKey = String(meta.service_done_api_visit_at || '').trim().slice(0, 10);
  return Boolean(visitKey && sentVisitKey && visitKey === sentVisitKey);
}

export function becameServiceDone(prevResult: unknown, nextResult: unknown): boolean {
  const prev = normalizeCrmResult(prevResult);
  const next = normalizeCrmResult(nextResult);
  return next === 'SERVICE_DONE' && prev !== 'SERVICE_DONE';
}

/** Bypass send_once / allow another autocare row (repeat or already posted once). */
export function isReServiceDoneSend(
  prevResult: unknown,
  nextResult: unknown,
  lead: Record<string, any>,
  meta: Record<string, any>,
): boolean {
  const prev = normalizeCrmResult(prevResult);
  const next = normalizeCrmResult(nextResult);
  if (next !== 'SERVICE_DONE') return false;
  if (!allowAnotherServiceDoneApi(lead, meta)) return false;
  if (alreadySentThisServiceVisit(meta)) return false;
  if (prev !== 'SERVICE_DONE') return true;
  return true;
}

/** Whether workshop-leads API should run after this save. */
/**
 * Won-list / workshop-lead.php: new row should show Bill Uploading = Awaiting until workshop attaches a bill.
 * (TeleCRM fields billtracking / pendingbillslink — autocare maps these in workshop-lead.php.)
 */
export function workshopBillAwaitingFields(
  lead: Record<string, any>,
  meta: Record<string, any>,
): Record<string, string> {
  const repeat = importedRepeatChecked(lead) ? 'Yes' : 'No';
  const revisit = priorWorkshopApiSent(meta);
  const ymd = dayYmd(meta.service_done_at);
  const visitKey = [phone10(lead.customer_phone), str(lead.vehicle_number).toUpperCase(), ymd]
    .filter(Boolean)
    .join('|');
  return {
    lead_number: str(lead.lead_number),
    service_done_date: ymd,
    visit_key: visitKey,
    billtracking: 'Awaiting',
    bill_upload: 'No',
    bill_attached: 'No',
    pendingbillslink: '',
    force_new_visit: repeat === 'Yes' || revisit ? 'Yes' : 'No',
  };
}

function strId(v: unknown) {
  return String(v ?? '').trim();
}

/** Service Done + workshop changed on lead → push updated workshop to myfngautocare. */
export function serviceDoneWorkshopChanged(
  prevLead: Record<string, any> | null | undefined,
  nextLead: Record<string, any>,
  meta: Record<string, any>,
): boolean {
  if (!priorWorkshopApiSent(meta)) return false;
  const nextWs = strId(nextLead.workshop_id);
  if (!nextWs) return false;
  const prevWs = strId(prevLead?.workshop_id);
  const sentWs = strId(meta.service_done_api_workshop_id);
  if (prevWs && prevWs !== nextWs) return true;
  if (sentWs && sentWs !== nextWs) return true;
  return false;
}

export function needsServiceDoneApiSend(
  prevResult: unknown,
  nextResult: unknown,
  meta: Record<string, any>,
  lead: Record<string, any>,
  opts?: { skipServiceDoneApi?: boolean; prevLead?: Record<string, any> | null },
): boolean {
  if (opts?.skipServiceDoneApi || isServiceDoneReconfirmOnly(meta)) return false;
  const next = normalizeCrmResult(nextResult);
  if (next !== 'SERVICE_DONE') return false;
  const prev = normalizeCrmResult(prevResult);
  if (serviceDoneWorkshopChanged(opts?.prevLead, lead, meta)) return true;
  if (prev !== 'SERVICE_DONE') return true;
  return isReServiceDoneSend(prev, next, lead, meta);
}