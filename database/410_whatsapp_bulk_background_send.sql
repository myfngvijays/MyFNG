-- Bulk WhatsApp: prepare and send large campaigns on the server.
-- Nothing here starts a send. A campaign already stuck on "sending" stays still until
-- someone presses Continue on it. No rows are deleted. Safe to re-run.

ALTER TABLE public.wa_bulk_campaigns
  ADD COLUMN IF NOT EXISTS header_image_url text,
  ADD COLUMN IF NOT EXISTS run_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pause_reason text,
  ADD COLUMN IF NOT EXISTS prepared_at timestamptz,
  ADD COLUMN IF NOT EXISTS prepare_cursor uuid,
  ADD COLUMN IF NOT EXISTS runner_id text,
  ADD COLUMN IF NOT EXISTS lease_until timestamptz;

ALTER TABLE public.wa_bulk_recipients
  ADD COLUMN IF NOT EXISTS contact_id uuid,
  ADD COLUMN IF NOT EXISTS delivery_status text,
  ADD COLUMN IF NOT EXISTS reply_kind text;

CREATE INDEX IF NOT EXISTS idx_wa_bulk_recipients_campaign_phone
  ON public.wa_bulk_recipients (campaign_id, phone);
-- Old rows have no contact_id, so this cannot fail on existing data.
CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_bulk_recipients_campaign_contact
  ON public.wa_bulk_recipients (campaign_id, contact_id);

-- Take or renew the right to run a campaign. Only one server process holds it.
-- Returns 'new', 'held', or null when it is not available.
CREATE OR REPLACE FUNCTION public.wa_bulk_lease(p_campaign uuid, p_runner text)
RETURNS text
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_prev text;
BEGIN
  SELECT runner_id INTO v_prev
  FROM wa_bulk_campaigns
  WHERE id = p_campaign
    AND run_requested
    AND status IN ('preparing', 'sending')
    AND (runner_id = p_runner OR lease_until IS NULL OR lease_until < now())
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  UPDATE wa_bulk_campaigns
  SET runner_id = p_runner, lease_until = now() + interval '2 minutes'
  WHERE id = p_campaign;
  RETURN CASE WHEN v_prev = p_runner THEN 'held' ELSE 'new' END;
END $$;

-- Add the next chunk of the segment to the recipient list. Repeating it never adds a number twice.
-- Returns how many segment contacts were looked at; 0 means the list is complete.
CREATE OR REPLACE FUNCTION public.wa_bulk_prepare_chunk(p_campaign uuid, p_runner text, p_limit int DEFAULT 2000)
RETURNS int
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_segment uuid;
  v_cursor uuid;
  v_last uuid;
  v_count int;
BEGIN
  SELECT segment_id, prepare_cursor INTO v_segment, v_cursor
  FROM wa_bulk_campaigns
  WHERE id = p_campaign AND runner_id = p_runner AND run_requested
    AND status IN ('preparing', 'sending')
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN -1;
  END IF;

  SELECT count(*), (array_agg(contact_id ORDER BY contact_id DESC))[1]
  INTO v_count, v_last
  FROM (
    SELECT contact_id
    FROM wa_bulk_segment_contacts
    WHERE segment_id = v_segment AND (v_cursor IS NULL OR contact_id > v_cursor)
    ORDER BY contact_id
    LIMIT p_limit
  ) page;

  IF v_count > 0 THEN
    INSERT INTO wa_bulk_recipients (campaign_id, contact_id, phone, name, status, error)
    SELECT p_campaign, c.id, c.phone, c.name,
      CASE WHEN d.phone_last10 IS NULL THEN 'pending' ELSE 'skipped' END,
      CASE WHEN d.phone_last10 IS NULL THEN NULL ELSE 'Do not disturb' END
    FROM wa_bulk_segment_contacts sc
    JOIN wa_bulk_contacts c ON c.id = sc.contact_id
    LEFT JOIN whatsapp_dnd_numbers d ON d.phone_last10 = right(c.phone, 10)
    WHERE sc.segment_id = v_segment
      AND (v_cursor IS NULL OR sc.contact_id > v_cursor)
      AND sc.contact_id <= v_last
      AND NOT EXISTS (
        SELECT 1 FROM wa_bulk_recipients r WHERE r.campaign_id = p_campaign AND r.phone = c.phone
      )
    ON CONFLICT DO NOTHING;
    UPDATE wa_bulk_campaigns SET prepare_cursor = v_last WHERE id = p_campaign;
  END IF;
  RETURN v_count;
END $$;

-- Close preparation: a number listed more than once keeps one row, the rest are skipped.
CREATE OR REPLACE FUNCTION public.wa_bulk_finish_prepare(p_campaign uuid, p_runner text)
RETURNS int
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_total int;
BEGIN
  PERFORM 1 FROM wa_bulk_campaigns
  WHERE id = p_campaign AND runner_id = p_runner AND run_requested
    AND status IN ('preparing', 'sending')
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN -1;
  END IF;

  UPDATE wa_bulk_recipients r
  SET status = 'skipped', error = 'Duplicate number'
  FROM (
    SELECT id, row_number() OVER (PARTITION BY phone ORDER BY (status = 'pending'), id) AS rn
    FROM wa_bulk_recipients
    WHERE campaign_id = p_campaign
  ) ranked
  WHERE r.id = ranked.id AND ranked.rn > 1 AND r.status = 'pending';

  SELECT count(*) INTO v_total FROM wa_bulk_recipients WHERE campaign_id = p_campaign;
  UPDATE wa_bulk_campaigns
  SET status = 'sending', prepared_at = now(), total = v_total
  WHERE id = p_campaign;
  RETURN v_total;
END $$;

-- Hand out recipients. A claimed row is never handed out again, so nobody gets two messages.
-- Stop and Pause take effect here at once.
CREATE OR REPLACE FUNCTION public.wa_bulk_claim(p_campaign uuid, p_runner text, p_limit int DEFAULT 40)
RETURNS TABLE (id uuid, phone text, name text)
LANGUAGE sql
SET search_path = public
AS $$
  WITH picked AS MATERIALIZED (
    SELECT q.id
    FROM wa_bulk_recipients q
    WHERE q.campaign_id = p_campaign AND q.status = 'pending'
      AND EXISTS (
        SELECT 1 FROM wa_bulk_campaigns c
        WHERE c.id = p_campaign AND c.status = 'sending' AND c.run_requested AND c.runner_id = p_runner
      )
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE wa_bulk_recipients r
  SET status = 'processing'
  FROM picked
  WHERE r.id = picked.id
  RETURNING r.id, r.phone, r.name;
$$;

-- All report numbers in one call.
CREATE OR REPLACE FUNCTION public.wa_bulk_campaign_stats(p_campaign uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'listed', count(*),
    -- WhatsApp can accept a message and report it failed later. That one was not sent.
    'sent', count(*) FILTER (WHERE status = 'sent' AND upper(coalesce(delivery_status, '')) <> 'FAILED'),
    'failed', count(*) FILTER (WHERE status = 'failed' OR (status = 'sent' AND upper(delivery_status) = 'FAILED')),
    'skipped', count(*) FILTER (WHERE status = 'skipped'),
    'pending', count(*) FILTER (WHERE status IN ('pending', 'processing')),
    'delivered', count(*) FILTER (WHERE upper(delivery_status) IN ('DELIVERED', 'VIEWED', 'READ')),
    'read', count(*) FILTER (WHERE upper(delivery_status) IN ('VIEWED', 'READ')),
    'auto', count(*) FILTER (WHERE reply_kind = 'auto'),
    'replied', count(*) FILTER (WHERE reply_kind IS DISTINCT FROM 'auto' AND btrim(coalesce(reply_button, '')) <> ''),
    'replies', coalesce((
      SELECT jsonb_object_agg(button, hits)
      FROM (
        SELECT btrim(reply_button) AS button, count(*) AS hits
        FROM wa_bulk_recipients
        WHERE campaign_id = p_campaign AND reply_kind IS DISTINCT FROM 'auto'
          AND btrim(coalesce(reply_button, '')) <> ''
        GROUP BY 1
      ) grouped
    ), '{}'::jsonb)
  )
  FROM wa_bulk_recipients
  WHERE campaign_id = p_campaign;
$$;

REVOKE ALL ON FUNCTION
  public.wa_bulk_lease(uuid, text),
  public.wa_bulk_prepare_chunk(uuid, text, int),
  public.wa_bulk_finish_prepare(uuid, text),
  public.wa_bulk_claim(uuid, text, int),
  public.wa_bulk_campaign_stats(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.wa_bulk_lease(uuid, text),
  public.wa_bulk_prepare_chunk(uuid, text, int),
  public.wa_bulk_finish_prepare(uuid, text),
  public.wa_bulk_claim(uuid, text, int),
  public.wa_bulk_campaign_stats(uuid)
TO service_role;

NOTIFY pgrst, 'reload schema';
