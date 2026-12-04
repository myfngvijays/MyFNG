-- CRM filters: manager bulk assign logs + status transition search

ALTER TABLE telecaller_lead_transfers
  ALTER COLUMN from_telecaller_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION crm_filter_status_transition(
  p_from text,
  p_to text,
  p_from_ts timestamptz DEFAULT NULL,
  p_to_ts timestamptz DEFAULT NULL
) RETURNS SETOF uuid
LANGUAGE sql
STABLE
AS $$
  SELECT sl.id
  FROM service_leads sl,
       LATERAL jsonb_array_elements(COALESCE(sl.coupon_meta->'profile_history', '[]'::jsonb)) AS elem
  WHERE sl.deleted_at IS NULL
    AND upper(coalesce(elem->>'status', '')) = upper(coalesce(p_to, ''))
    AND (
      p_from IS NULL
      OR p_from = ''
      OR upper(coalesce(elem->>'previous_status', '')) = upper(p_from)
    )
    AND (
      p_from_ts IS NULL
      OR (elem->>'at')::timestamptz >= p_from_ts
    )
    AND (
      p_to_ts IS NULL
      OR (elem->>'at')::timestamptz <= p_to_ts
    );
$$;

COMMENT ON FUNCTION crm_filter_status_transition IS 'Leads with a profile_history status change (optional from→to) in a time window';

-- Backfill recent manager bulk / assign activity into transfer log (for Assignee change filters)
INSERT INTO telecaller_lead_transfers (
  lead_id,
  from_telecaller_id,
  to_telecaller_id,
  transfer_type,
  reason,
  status,
  created_at
)
SELECT DISTINCT ON (sl.id, (elem->>'at'))
  sl.id,
  from_u.id,
  sl.assigned_telecaller_id,
  'TRANSFER',
  trim(split_part(coalesce(elem->>'summary', ''), E'\n', 2)),
  'COMPLETED',
  (elem->>'at')::timestamptz
FROM service_leads sl
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sl.coupon_meta->'profile_history', '[]'::jsonb)) AS elem
LEFT JOIN users_login from_u
  ON from_u.id IS NOT NULL
 AND lower(trim(from_u.full_name)) = lower(trim(coalesce(elem->>'previous_label', '')))
WHERE sl.deleted_at IS NULL
  AND sl.assigned_telecaller_id IS NOT NULL
  AND elem->>'event' = 'LEAD_ASSIGNED'
  AND coalesce(elem->>'previous_label', '') <> ''
  AND (elem->>'at')::timestamptz >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '30 days'
  AND from_u.id IS NOT NULL
  AND from_u.id <> sl.assigned_telecaller_id
  AND NOT EXISTS (
    SELECT 1
    FROM telecaller_lead_transfers t
    WHERE t.lead_id = sl.id
      AND t.to_telecaller_id = sl.assigned_telecaller_id
      AND t.from_telecaller_id IS NOT DISTINCT FROM from_u.id
      AND abs(extract(epoch FROM (t.created_at - (elem->>'at')::timestamptz))) < 120
  );