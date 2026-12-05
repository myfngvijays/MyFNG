'use client';

import { useEffect, useMemo, useState } from 'react';
import { ClipboardList } from 'lucide-react';
import { cleanVehicleNumber } from '@/lib/vehicleNumber';
import { ADMIN_CRM_STATUS_OPTIONS, resolveAdminCrmStatusId } from '@/lib/telecaller/leadDisplayStatus';
import { PHONE_DIAL_EVENT } from '@/lib/telecaller/clickToCall';

type Row = {
  id: string;
  kind: string;
  at: string;
  title: string;
  body?: string | null;
  meta?: Record<string, unknown>;
};

type HistoryItem = {
  at?: string;
  summary?: string;
  event?: string | null;
  previous_label?: string | null;
};

type Task = { scheduled_time: string | null; reason: string | null; follow_up_type: string; bucket: string };


function shortAt(value?: string | null): string {
  const t = Date.parse(String(value || ''));
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
  return `${date}, ${time.toUpperCase()}`;
}

function ago(value?: string | null): string {
  const t = Date.parse(String(value || ''));
  if (!Number.isFinite(t)) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function clip(text: unknown, max = 90): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** "Status: Fresh → Lost · Already Service Done" / "Status changed from X → Fresh" → [from, to]. */
function statusStep(summary: string): [string, string] | null {
  for (const line of summary.split('\n')) {
    const m =
      line.match(/^\s*status:\s*(.+?)\s*→\s*(.+?)\s*$/i) ||
      line.match(/^\s*status changed from\s+(.+?)\s*→\s*(.+?)\s*$/i);
    if (m) return [m[1].trim(), m[2].trim()];
  }
  return null;
}

function isAnswered(meta: Record<string, unknown>): boolean {
  const st = String(meta.call_status || '').toUpperCase();
  const dur = Number(meta.duration || 0);
  return st === 'ANSWERED' || st === 'CONNECTED' || st === 'COMPLETED' || dur > 0;
}

/**
 * One-glance recap of a lead built from its Activity feed — status path, calls,
 * WhatsApp, details, remark and next task — so nobody has to scroll every row.
 */
export function LeadSummaryView({
  lead,
  rows,
  history,
  tasks,
  statusLabel,
  className = '',
}: {
  className?: string;
  lead: Record<string, any> | null;
  rows: Row[];
  history: HistoryItem[];
  tasks: Task[];
  statusLabel: string | null;
}) {
  const s = useMemo(() => {
    const meta = (lead?.coupon_meta && typeof lead.coupon_meta === 'object' ? lead.coupon_meta : {}) as Record<string, any>;

    // Status path, oldest → newest, without repeats in a row.
    const steps = [...history]
      .filter((h) => h?.at)
      .sort((a, b) => Date.parse(String(a.at)) - Date.parse(String(b.at)))
      .map((h) => statusStep(String(h.summary || '')))
      .filter((x): x is [string, string] => Boolean(x));
    const path: string[] = [];
    for (const [from, to] of steps) {
      if (!path.length) path.push(from);
      if (path[path.length - 1] !== to) path.push(to);
    }
    const shownPath = path.length > 6 ? ['…', ...path.slice(-5)] : path;

    const calls = rows.filter((r) => r.kind === 'call');
    const answered = calls.filter((r) => isAnswered(r.meta || {}));
    const lastCall = calls[0] || null;
    const lastAnswered = answered[0] || null;

    const wa = rows.filter((r) => r.kind === 'whatsapp');
    const lastIn = wa.find((r) => String(r.meta?.direction || '').toUpperCase() === 'INBOUND') || null;
    const lastOut = wa.find((r) => String(r.meta?.direction || '').toUpperCase() !== 'INBOUND') || null;

    const merged = history.filter((h) => h?.event === 'PHONE_DUPLICATE_MERGED').length;
    const reEnquiries = history.filter((h) => h?.event === 'REENQUIRY').length;

    const car = [lead?.vehicle_make, lead?.vehicle_model].map((v) => String(v || '').trim()).filter(Boolean).join(' ');
    const reg = cleanVehicleNumber(lead?.vehicle_number);
    const place = [meta.area || meta.pickup_area, lead?.pincode].map((v) => String(v || '').trim()).filter(Boolean).join(' · ');
    const workshop = String(lead?.workshop_name || lead?.workshop?.name || lead?.workshops?.name || meta.workshop_name || '').trim();
    const pkg = String(meta.package_label || '').trim();

    const remark = clip(lead?.notes || meta.telecaller_remarks || '', 140);
    const lostReason = String(meta.last_lost_reason || '').trim();

    const pricing = meta.pricing_share && typeof meta.pricing_share === 'object' ? meta.pricing_share : null;
    const pricingAt = String(meta.pricing_whatsapp_sent_at || '').trim();

    const openTasks = tasks
      .filter((t) => t.bucket !== 'closed' && t.scheduled_time)
      .sort((a, b) => Date.parse(String(a.scheduled_time)) - Date.parse(String(b.scheduled_time)));
    const nextTask = openTasks[0] || null;

    return {
      shownPath,
      calls,
      answered,
      lastCall,
      lastAnswered,
      lastIn,
      lastOut,
      waCount: wa.length,
      merged,
      reEnquiries,
      car,
      reg,
      place,
      workshop,
      pkg,
      remark,
      lostReason,
      pricing,
      pricingAt,
      nextTask,
      lateTasks: openTasks.filter((t) => t.bucket === 'late').length,
      createdAt: String(lead?.created_at || ''),
      source: String(lead?.lead_source || '').trim(),
      statusAt: String(meta.last_call_at || lead?.updated_at || ''),
    };
  }, [lead, rows, history, tasks]);

  const status = statusLabel || 'Fresh';
  const showLost = s.lostReason && /lost/i.test(status) && !status.includes(s.lostReason);

  // Plain-language brief, written like a note a teammate would leave.
  const brief: string[] = [];
  {
    const since = s.statusAt ? ` since ${ago(s.statusAt).replace(' ago', '')}` : '';
    const path = s.shownPath.length > 2 ? ` It went ${s.shownPath.join(' → ')}.` : '';
    brief.push(`Lead is ${showLost ? `Lost (${s.lostReason})` : status}${since}.${path}`);
  }
  if (s.calls.length) {
    const lastOk = s.lastCall ? isAnswered(s.lastCall.meta || {}) : false;
    const n = `${s.calls.length} call${s.calls.length > 1 ? 's' : ''}`;
    brief.push(
      s.answered.length
        ? `${n} made, ${s.answered.length} answered; last on ${shortAt(s.lastCall?.at)}${lastOk ? '' : ' was not answered'}.`
        : `${n} made, none answered yet (last ${shortAt(s.lastCall?.at)}).`,
    );
  } else {
    brief.push('No call made yet.');
  }
  if (s.remark) brief.push(`Note says “${clip(s.remark, 120)}”.`);
  if (s.lastIn) brief.push(`Customer last wrote “${clip(s.lastIn.body, 90)}” on ${shortAt(s.lastIn.at)}.`);
  if (s.pricing || s.pricingAt) brief.push(`Pricing link was sent${s.pricingAt ? ` on ${shortAt(s.pricingAt)}` : ''}.`);
  if (s.nextTask) {
    brief.push(
      `Next ${String(s.nextTask.follow_up_type || 'task').replace(/_/g, ' ').toLowerCase()} is ${shortAt(s.nextTask.scheduled_time)}${s.lateTasks ? ' — already late' : ''}.`,
    );
  }


  return (
    <div
      className={`flex flex-col rounded-xl border border-[#0A3A8C] bg-gradient-to-br from-[#0B3F96] via-[#08337A] to-[#05235A] px-3.5 py-3 text-white shadow-[0_8px_24px_-12px_rgba(5,35,90,0.7)] ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-sky-200">
          <ClipboardList className="h-3.5 w-3.5 text-[#0A88E5]" />
          Lead summary
        </span>
      </div>

      <p className="mt-2 text-[13px] leading-relaxed text-white/90">{brief.join(' ')}</p>
    </div>
  );
}

/** Summary that loads its own Activity feed — for places outside the Activity panel (lead form). */
export default function LeadSummaryCard({
  leadId,
  lead,
  statusLabel,
  className,
}: {
  className?: string;
  leadId: string;
  lead: Record<string, any> | null;
  /** Status picked in the form right now; falls back to the saved lead status. */
  statusLabel?: string | null;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loaded, setLoaded] = useState(false);
  const updatedAt = String(lead?.updated_at || '');

  useEffect(() => {
    if (!leadId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/telecaller/crm/lead-timeline?lead_id=${encodeURIComponent(leadId)}`);
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        const items = (Array.isArray(json?.items) ? json.items : []) as Row[];
        setRows([...items].sort((a, b) => Date.parse(String(b.at || '')) - Date.parse(String(a.at || ''))));
        setTasks(Array.isArray(json?.tasks) ? json.tasks : []);
      } catch {
        /* keep last summary */
      } finally {
        if (!cancelled) setLoaded(true);
      }
    };
    void load();
    const onDial = () => window.setTimeout(() => void load(), 8000);
    window.addEventListener(PHONE_DIAL_EVENT, onDial);
    return () => {
      cancelled = true;
      window.removeEventListener(PHONE_DIAL_EVENT, onDial);
    };
  }, [leadId, updatedAt]);

  const meta = lead?.coupon_meta && typeof lead.coupon_meta === 'object' ? (lead.coupon_meta as Record<string, any>) : {};
  const history = Array.isArray(meta.profile_history) ? (meta.profile_history as HistoryItem[]) : [];
  const savedId = lead ? resolveAdminCrmStatusId(lead) : '';
  const savedLabel = ADMIN_CRM_STATUS_OPTIONS.find((o) => o.id === savedId)?.label || String(meta.last_call_label || '') || null;

  if (!lead || !loaded) return null;
  return (
    <LeadSummaryView
      lead={lead}
      rows={rows}
      history={history}
      tasks={tasks}
      statusLabel={statusLabel || savedLabel}
      className={className}
    />
  );
}
