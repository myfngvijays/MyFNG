-- Optional: pick a running bulk campaign back up after a server restart or deploy,
-- even when nobody has the page open. Paused and stopped campaigns are left alone.
-- Replace YOUR_CRON_SECRET with the real CRON_SECRET before running. Do not commit the real secret.

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT jobid FROM cron.job WHERE jobname = 'whatsapp-bulk-resume' LOOP
    PERFORM cron.unschedule(r.jobid);
  END LOOP;
END $$;

SELECT cron.schedule(
  'whatsapp-bulk-resume',
  '*/2 * * * *',
  $$
  SELECT net.http_get(
    url := 'https://myfng.in/api/cron/whatsapp-bulk',
    headers := jsonb_build_object('Authorization', 'Bearer YOUR_CRON_SECRET'),
    timeout_milliseconds := 20000
  );
  $$
);
