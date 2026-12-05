import {
  adminCrmMappedWorkshopStatus,
  buildAdminCrmStatusCouponMeta,
} from '@/lib/telecaller/leadDisplayStatus';
import { logLeadAssignActivity, resolveTelecallerDisplayName } from '@/lib/telecaller/leadActivityAudit';
import { logTelecallerLeadTransfer } from '@/lib/telecaller/logLeadTransfer';
import { queueLeadStatusApis } from '@/lib/crm/serviceDoneWebhook';
import { normalizeCrmResult } from '@/lib/crm/apiTemplateShared';

type LeadRow = {
  id: string;
  lead_number?: string | null;
  status?: string | null;
  coupon_meta?: Record<string, unknown> | null;
  assigned_telecaller_id?: string | null;
};

export type BulkLeadPatchInput = {
  crm_status?: string;
  lost_reason?: string;
  telecaller_id?: string | null;
  clear?: boolean;
  actorId: string;
  actorName: string;
};

export async function patchLeadsBulk(
  db: any,
  leads: LeadRow[],
  input: BulkLeadPatchInput,
): Promise<{ updated: number; errors: string[] }> {
  const errors: string[] = [];
  let updated = 0;
  const now = new Date().toISOString();
  const crmStatus = String(input.crm_status || '').trim().toUpperCase();
  const wantAssign = input.clear || Boolean(input.telecaller_id);
  const nextAssignee = input.clear ? null : input.telecaller_id ? String(input.telecaller_id) : undefined;

  let toName = '';
  if (nextAssignee) {
    toName = await resolveTelecallerDisplayName(db, nextAssignee);
  }

  for (const lead of leads) {
    try {
      const prevMeta =
        lead.coupon_meta && typeof lead.coupon_meta === 'object' && !Array.isArray(lead.coupon_meta)
          ? (lead.coupon_meta as Record<string, unknown>)
          : {};
      const patch: Record<string, unknown> = { updated_at: now };

      const prevAssignee = lead.assigned_telecaller_id ? String(lead.assigned_telecaller_id) : null;
      let assigneeChanged = false;
      if (wantAssign && nextAssignee !== undefined) {
        assigneeChanged = prevAssignee !== nextAssignee;
      }

      let statusLabel: string | null = null;
      if (crmStatus) {
        const built = buildAdminCrmStatusCouponMeta(prevMeta, crmStatus, {
          lostReason: input.lost_reason,
          actor: input.actorName,
          skipProfileHistory: Boolean(assigneeChanged && nextAssignee),
        });
        if (!built.ok) {
          errors.push(`${lead.lead_number || lead.id}: ${built.error}`);
          continue;
        }
        statusLabel = built.label;
        patch.coupon_meta = built.coupon_meta;
        const mapped = adminCrmMappedWorkshopStatus(crmStatus, lead.status);
        if (mapped) patch.status = mapped;
      }

      if (wantAssign && nextAssignee !== undefined) {
        patch.assigned_telecaller_id = nextAssignee;
        if (nextAssignee) patch.follow_up_required = true;
      }

      const hasWork =
        crmStatus || (wantAssign && nextAssignee !== undefined && prevAssignee !== nextAssignee);
      if (!hasWork) continue;

      const { error: upErr } = await db.from('service_leads').update(patch).eq('id', lead.id);
      if (upErr) {
        errors.push(`${lead.lead_number || lead.id}: ${upErr.message}`);
        continue;
      }
      updated += 1;

      // Bulk move into Service Done → post to myfngautocare, same as a single save.
      const nextResult = (patch.coupon_meta as Record<string, unknown> | undefined)?.last_call_result;
      if (normalizeCrmResult(nextResult) === 'SERVICE_DONE') queueLeadStatusApis(db, lead.id, prevMeta.last_call_result, nextResult, input.actorName);

      const bulkNote = `Bulk edit by ${input.actorName}`;
      if (assigneeChanged && nextAssignee) {
        const reason = [bulkNote, statusLabel ? `Status: ${statusLabel}` : null].filter(Boolean).join(' · ');
        await logTelecallerLeadTransfer(db, {
          lead_id: lead.id,
          from_telecaller_id: prevAssignee,
          to_telecaller_id: nextAssignee,
          reason,
          lead,
          created_at: now,
        });
      } else if (assigneeChanged && !nextAssignee && prevAssignee) {
        const fromName = await resolveTelecallerDisplayName(db, prevAssignee);
        await logLeadAssignActivity(lead.id, {
          fromName,
          toName: 'Unassigned',
          source: bulkNote,
        });
      }
    } catch (e: any) {
      errors.push(`${lead.lead_number || lead.id}: ${e?.message || 'failed'}`);
    }
  }

  return { updated, errors };
}