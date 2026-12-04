import 'server-only';
import { normalizeCrmResult } from '@/lib/crm/apiTemplateShared';
import { isServiceDoneReconfirmOnly } from '@/lib/crm/repeatServiceDoneGate';
import { importedRepeatChecked } from '@/lib/crm/repeatCustomer';
import { dayYmd, serviceDoneIstLabel } from '@/lib/crm/serviceVisits';

export { normalizeCrmResult };

function str(v: unknown) {
  return String(v ?? '').trim();
}

function phone10(v: unknown) {
  const d = String(v || '').replace(/\D/g, '');
  return d.length > 10 ? d.slice(-10) : d;
}

/** workshop-lead.php keys rows the same way as TeleCRM (91 + 10 digits). */
export function autocareLeadPhone(v: unknown): string {
  const p10 = phone10(v);
  if (!p10) return '';
  return p10.startsWith('91') && p10.length === 12 ? p10 : `91${p10}`;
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
  if (importedRepeatChecked(lead)) return true;
  const visitKey = serviceDoneVisitKey(meta);
  const sentVisitKey = String(meta.service_done_api_visit_at || '').trim().slice(0, 10);
  if (visitKey && sentVisitKey && visitKey !== sentVisitKey) return true;
  return false;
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
 *
 * Autocare "Repeat History & Commission" needs multiple won rows per carno (old visits must not be UPDATED away).
 * Repeat Service Done should INSERT via `force_new_visit` on the PHP side; MyFNG always sends visit_key + full customer fields.
 */
export function workshopBillAwaitingFields(
  lead: Record<string, any>,
  meta: Record<string, any>,
): Record<string, string> {
  const repeat = importedRepeatChecked(lead) ? 'Yes' : 'No';
  const revisit = priorWorkshopApiSent(meta);
  const isRepeatVisit = repeat === 'Yes' || revisit;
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
    // Repeat: autocare must INSERT a new won row (bill awaiting, list top) — never UPDATE old bill-uploaded visit.
    force_new_visit: isRepeatVisit ? 'Yes' : 'No',
    preserve_previous_visits: isRepeatVisit ? 'Yes' : 'No',
    insert_new_won_row: isRepeatVisit ? 'Yes' : 'No',
  };
}

export function isWorkshopLeadPhpUrl(url: string): boolean {
  return /workshop-lead\.php/i.test(String(url || ''));
}

/** Won-list “package” column is usually vehicle/plan category (TeleCRM), not CRM service label. */
export function autocareWonListPackage(lead: Record<string, any>, meta: Record<string, any>): string {
  return (
    str(meta.autocare_package) ||
    str(meta.telecrm_package) ||
    str(meta.vehicle_class) ||
    str(lead.service_type)
  );
}

export function workshopLeadCanonicalFields(
  lead: Record<string, any>,
  opts: { workshopName?: string | null; assigneeEmail?: string | null } = {},
): Record<string, string> {
  const meta = lead.coupon_meta && typeof lead.coupon_meta === 'object' ? lead.coupon_meta : {};
  const bill = workshopBillAwaitingFields(lead, meta);
  const address =
    str(lead.customer_address) ||
    str(lead.pickup_address) ||
    [meta.flat_number, meta.area, meta.landmark, lead.city, lead.pincode].map(str).filter(Boolean).join(', ');
  const model = [lead.vehicle_make, lead.vehicle_model]
    .map(str)
    .filter((v) => v && v.toUpperCase() !== 'NA')
    .join(' ');
  const carNo = str(lead.vehicle_number);
  const doneLabel = serviceDoneIstLabel(dayYmd(meta.service_done_at));
  const workshop =
    str(opts.workshopName) ||
    str(lead._workshop_name) ||
    str(meta.telecrm_workshop) ||
    str(meta.workshop);
  return {
    lead_phone: autocareLeadPhone(lead.customer_phone),
    lead_person_name: str(lead.customer_name),
    workshop,
    package: autocareWonListPackage(lead, meta),
    pickupvisit: lead.pickup_required ? 'Pickup' : 'Visit',
    remark: str(meta.telecaller_remarks) || str(lead.notes),
    model,
    carno: carNo.toUpperCase() === 'NA' ? '' : carNo.toUpperCase(),
    address,
    plan: str(meta.plan || meta.membership_plan || meta.plan_name),
    repeat_customer: importedRepeatChecked(lead) ? 'Yes' : 'No',
    ...(doneLabel ? { service_done: doneLabel } : {}),
    employe: str(opts.assigneeEmail) || str(lead._assignee_email),
    ...bill,
  };
}

/**
 * workshop-lead.php upserts by phone/car — partial JSON overwrites name, package, model.
 * Always overlay full CRM fields after the template render (never trust sparse bodies).
 */
export function applyWorkshopLeadPhpPayload(
  body: Record<string, unknown>,
  lead: Record<string, any>,
  opts: { workshopName?: string | null; assigneeEmail?: string | null } = {},
): Record<string, unknown> {
  const canonical = workshopLeadCanonicalFields(lead, opts);
  const status = String(body.status || '').trim() || 'Converted - Service Done';
  const keepNote = str(body.system_note);
  return {
    ...body,
    ...canonical,
    status,
    ...(keepNote ? { system_note: keepNote } : {}),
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
  if (!sentWs && nextWs) return true;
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