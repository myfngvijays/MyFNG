/**
 * CRM / WhatsApp client poll cadence (load tuning).
 * Keep in sync with apps/mobile/src/lib/crmPollIntervals.ts
 */
export const CRM_WHATSAPP_INBOX_POLL_MS = 9_000;
export const CRM_WHATSAPP_CHAT_POLL_MS = 7_000;
export const CRM_LEADS_LIST_POLL_MS = 35_000;

/** Purge whatsapp_webhook_events older than this (nightly cron). */
export const WHATSAPP_WEBHOOK_RETENTION_DAYS = 14;