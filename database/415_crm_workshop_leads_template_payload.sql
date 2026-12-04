-- Fix Workshop-leads API template: 10-digit phone + repeat visit / bill awaiting fields for won-list.
UPDATE public.crm_api_templates
SET payload_template = $$
{
  "lead_phone": "{{Phone With Code}}",
  "lead_person_name": "{{Name}}",
  "workshop": "{{Workshop}}",
  "package": "{{PACKAGE}}",
  "pickupvisit": "{{PickupVisit}}",
  "remark": "{{REMARK}}",
  "model": "{{Model}}",
  "carno": "{{CARNO}}",
  "address": "{{ADDRESS}}",
  "plan": "{{Plan}}",
  "status": "Converted - Service Done",
  "lead_link": "{{Lead Number}}",
  "service_done": "{{Service Done}}",
  "system_note": "{{ACTION_text}}",
  "employe": "{{ASSIGNEE_EMAIL}}",
  "repeat_customer": "{{Repeat Customer}}",
  "lead_number": "{{Lead Number}}",
  "service_done_date": "{{Service Done YMD}}",
  "visit_key": "{{Visit Key}}",
  "billtracking": "{{Bill Tracking}}",
  "bill_upload": "{{Bill Upload}}",
  "pendingbillslink": "{{Pending Bills Link}}",
  "force_new_visit": "{{Force New Visit}}"
}
$$,
    updated_at = now()
WHERE trigger_status = 'SERVICE_DONE'
  AND deleted_at IS NULL
  AND lower(name) LIKE '%workshop%';