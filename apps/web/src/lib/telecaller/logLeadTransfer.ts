import { leadDisplayStatus } from '@/lib/telecaller/leadDisplayStatus';

/** Record assignee change for CRM filters (peer transfer + manager bulk/single assign). */
export async function logTelecallerLeadTransfer(
  db: any,
  input: {
    lead_id: string;
    from_telecaller_id: string | null;
    to_telecaller_id: string | null;
    transfer_type?: 'TRANSFER' | 'SHARE' | 'ESCALATE';
    reason?: string | null;
    lead?: { status?: string | null; coupon_meta?: unknown; is_incomplete?: boolean | null };
    created_at?: string;
  },
): Promise<void> {
  const leadId = String(input.lead_id || '').trim();
  const toId = input.to_telecaller_id ? String(input.to_telecaller_id).trim() : '';
  const fromId = input.from_telecaller_id ? String(input.from_telecaller_id).trim() : '';
  if (!leadId || !toId || (fromId && fromId === toId)) return;

  const lead = input.lead || {};
  const statusSnapshot = leadDisplayStatus(lead);
  const row: Record<string, unknown> = {
    lead_id: leadId,
    from_telecaller_id: fromId || null,
    to_telecaller_id: toId,
    transfer_type: input.transfer_type || 'TRANSFER',
    reason: input.reason || null,
    status: 'COMPLETED',
    lead_status_at_transfer: String(lead.status || '').trim() || null,
    lead_display_status_at_transfer: statusSnapshot || null,
  };
  if (input.created_at) row.created_at = input.created_at;

  const { error } = await db.from('telecaller_lead_transfers').insert([row]);
  if (error) console.warn('[logLeadTransfer] insert failed', leadId, error.message);
}