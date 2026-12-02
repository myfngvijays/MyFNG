/**
 * CRM / WhatsApp client poll cadence (load tuning).
 * Keep in sync with apps/mobile/src/lib/crmPollIntervals.ts
 */
export const CRM_WHATSAPP_INBOX_POLL_MS = 12_000;
export const CRM_WHATSAPP_CHAT_POLL_MS = 9_000;
export const CRM_LEADS_LIST_POLL_MS = 45_000;
/** Legacy dial-session banner — phone handoff is primary; keep rare. */
export const CRM_DIAL_SESSION_POLL_MS = 25_000;

/** Purge whatsapp_webhook_events older than this (nightly cron). */
export const WHATSAPP_WEBHOOK_RETENTION_DAYS = 14;