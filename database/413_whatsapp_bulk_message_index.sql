-- Every WhatsApp delivery update looks a recipient up by message_id, and every reply by phone.
-- Without these indexes each one reads the whole recipients table. Only adds indexes; safe to
-- run while a campaign is sending (writes wait for a moment while they build).

CREATE INDEX IF NOT EXISTS idx_wa_bulk_recipients_message_id
  ON public.wa_bulk_recipients (message_id)
  WHERE message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wa_bulk_recipients_phone_sent
  ON public.wa_bulk_recipients (phone, sent_at DESC)
  WHERE status = 'sent';
