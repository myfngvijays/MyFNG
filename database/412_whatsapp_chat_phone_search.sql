-- Keeps opening and searching a WhatsApp chat fast when the archive has lakhs of campaign messages.
-- Only adds indexes. Safe to re-run.

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
SET search_path = public, extensions;

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_sender_trgm
  ON public.whatsapp_messages USING gin (sender_phone gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_recipient_trgm
  ON public.whatsapp_messages USING gin (recipient_phone gin_trgm_ops);

RESET search_path;
