/**
 * Store smaller webhook rows for message traffic; keep full payload for call webhooks (SDP recovery).
 */
export function buildWhatsAppWebhookArchivePayload(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object') {
    return { _archive: 'compact', entry_count: 0, fields: [] as string[] };
  }
  const record = body as Record<string, unknown>;
  const entries = Array.isArray(record.entry) ? record.entry : [];
  const fields: string[] = [];
  let hasCalls = false;

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const changes = Array.isArray((entry as { changes?: unknown }).changes)
      ? (entry as { changes: unknown[] }).changes
      : [];
    for (const change of changes) {
      if (!change || typeof change !== 'object') continue;
      const field = String((change as { field?: unknown }).field || 'unknown').toLowerCase();
      fields.push(field);
      if (field === 'calls') hasCalls = true;
    }
  }

  if (hasCalls) {
    return record as Record<string, unknown>;
  }

  return {
    _archive: 'compact',
    object: record.object,
    entry_count: entries.length,
    fields,
  };
}