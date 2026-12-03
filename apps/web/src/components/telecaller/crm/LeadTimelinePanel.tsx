'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckSquare, Clock, History, Loader2, Plus, X } from 'lucide-react';
import { formatDateTimeIST } from '@/lib/utils';
import { createClient } from '@/lib/supabase/client';
import CompactCrmActivityRow, {
  type CompactActivityRowModel,
} from '@/components/telecaller/crm/CompactCrmActivityRow';
import { ADMIN_CRM_STATUS_OPTIONS, resolveAdminCrmStatusId } from '@/lib/telecaller/leadDisplayStatus';
import { looksLikeRingingText } from '@/lib/telecaller/callDisposition';
import CallReminderForm, { type CallReminderDraft } from '@/components/telecaller/crm/CallReminderForm';
import { istDateTimeToIso, istHm, istYmd } from '@/lib/telecaller/crmDateRange';
import { PHONE_DIAL_EVENT } from '@/lib/telecaller/clickToCall';

type ProfileHistoryItem = {
  at?: string;
  summary?: string;
  remark?: string | null;
  status?: string | null;
  event?: string | null;
  previous_status?: string | null;
  previous_label?: string | null;
  workshop_name?: string | null;
  city?: string | null;
  pincode?: string | null;
  lost_reason?: string | null;
};

type TaskRow = {
  id: string;
  follow_up_type: string;
  status: string;
  scheduled_time: string | null;
  reason: string | null;
  priority: string;
  bucket: 'late' | 'active' | 'closed';
};

type TimelineApiItem = {
  id: string;
  kind: 'call' | 'followup' | 'whatsapp' | 'system' | 'booking';
  at: string;
  title: string;
  body?: string | null;
  meta?: Record<string, unknown>;
};

type CallLog = {
  id: string;
  call_status?: string | null;
  call_duration?: number | null;
  outcome?: string | null;
  notes?: string | null;
  customer_response?: string | null;
  created_at?: string | null;
  call_recording_url?: string | null;
  telecaller?: { full_name?: string | null } | null;
  telecaller_name?: string | null;
};

function getLeadCouponMeta(lead: Record<string, any> | null | undefined) {
  return lead?.coupon_meta && typeof lead.coupon_meta === 'object' && !Array.isArray(lead.coupon_meta)
    ? (lead.coupon_meta as Record<string, unknown>)
    : {};
}

function getProfileHistory(lead: Record<string, any> | null | undefined): ProfileHistoryItem[] {
  const meta = getLeadCouponMeta(lead);
  return Array.isArray(meta.profile_history) ? (meta.profile_history as ProfileHistoryItem[]) : [];
}

function prettifyDisposition(value?: string | null) {
  const text = String(value || '').trim();
  if (!text) return null;
  return text.replace(/_/g, ' ');
}

function fmtAt(value?: string | null) {
  const raw = formatDateTimeIST(value || null);
  if (!raw || raw === '—') return '—';
  // Compact: "11-08-2026 06:55 PM" → "11 Aug, 6:55 PM"
  const m = raw.match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return raw;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = months[Number(m[2]) - 1] || m[2];
  const hour = String(Number(m[4]));
  return `${m[1]} ${month}, ${hour}:${m[5]} ${m[6].toUpperCase()}`;
}

/**
 * TeleCRM / Admin-style Activity timeline + Task tabs on lead detail.
 * Merges profile_history updates + call logs (with recording Play) newest-first.
 */
export default function LeadTimelinePanel({
  leadId,
  lead = null,
  callLogs: callLogsProp,
  refreshKey = 0,
  openTaskSignal = 0,
}: {
  leadId: string;
  /** Lead row — used for coupon_meta.profile_history + latest status summary */
  lead?: Record<string, any> | null;
  /** Optional prefetched logs; otherwise fetched from /api/telecaller/calls */
  callLogs?: CallLog[];
  /** Bump from parent after logging a call / follow-up so feed reloads. */
  refreshKey?: number;
  /** Increment from parent (Task quick action) → open Task tab + add form */
  openTaskSignal?: number;
}) {
  const [tab, setTab] = useState<'history' | 'tasks'>('history');
  const [callLogs, setCallLogs] = useState<CallLog[]>(
    Array.isArray(callLogsProp) ? callLogsProp : [],
  );
  const [loadingLogs, setLoadingLogs] = useState(!Array.isArray(callLogsProp));
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [timelineItems, setTimelineItems] = useState<TimelineApiItem[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [showAddTask, setShowAddTask] = useState(false);
  const [savingTask, setSavingTask] = useState(false);
  const [taskForm, setTaskForm] = useState<CallReminderDraft>({
    follow_up_type: 'CALLBACK',
    scheduled_time: '',
    reason: '',
    priority: 'NORMAL',
  });
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<CallReminderDraft>({
    follow_up_type: 'CALLBACK',
    scheduled_time: '',
    reason: '',
    priority: 'NORMAL',
  });
  const [removingTaskId, setRemovingTaskId] = useState<string | null>(null);
  const [pinnedActivityIds, setPinnedActivityIds] = useState<Set<string>>(() => new Set());

  const togglePinActivity = useCallback((id: string) => {
    setPinnedActivityIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const loadCalls = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await fetch(`/api/telecaller/calls/${encodeURIComponent(leadId)}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(json?.call_logs)) {
        setCallLogs(json.call_logs);
      } else if (Array.isArray(callLogsProp)) {
        setCallLogs(callLogsProp);
      } else {
        setCallLogs([]);
      }
    } catch {
      setCallLogs(Array.isArray(callLogsProp) ? callLogsProp : []);
    } finally {
      setLoadingLogs(false);
    }
  }, [leadId, callLogsProp]);

  const loadTasks = useCallback(async () => {
    setLoadingTasks(true);
    try {
      const res = await fetch(
        `/api/telecaller/crm/lead-timeline?lead_id=${encodeURIComponent(leadId)}`,
      );
      const json = await res.json().catch(() => ({}));
      setTasks(Array.isArray(json?.tasks) ? json.tasks : []);
      setTimelineItems(Array.isArray(json?.items) ? json.items : []);
    } catch {
      setTasks([]);
      setTimelineItems([]);
    } finally {
      setLoadingTasks(false);
    }
  }, [leadId]);

  useEffect(() => {
    void loadCalls();
    void loadTasks();
  }, [loadCalls, loadTasks, refreshKey]);

  useEffect(() => {
    const onDial = () => {
      window.setTimeout(() => {
        void loadTasks();
        void loadCalls();
      }, 1200);
      window.setTimeout(() => {
        void loadTasks();
        void loadCalls();
      }, 8000);
    };
    window.addEventListener(PHONE_DIAL_EVENT, onDial);
    return () => window.removeEventListener(PHONE_DIAL_EVENT, onDial);
  }, [loadTasks, loadCalls]);

  useEffect(() => {
    if (!openTaskSignal) return;
    setTab('tasks');
    setShowAddTask(true);
  }, [openTaskSignal]);

  useEffect(() => {
    if (Array.isArray(callLogsProp) && callLogsProp.length > 0 && callLogs.length === 0) {
      setCallLogs(callLogsProp);
    }
  }, [callLogsProp, callLogs.length]);

  const couponMeta = getLeadCouponMeta(lead);
  const profileHistory = getProfileHistory(lead);
  const crmStatusId = resolveAdminCrmStatusId(lead);
  const latestLabel =
    ADMIN_CRM_STATUS_OPTIONS.find((opt) => opt.id === crmStatusId)?.label ||
    prettifyDisposition(
      (couponMeta.last_call_label as string) || (couponMeta.last_call_result as string) || null,
    );
  const latestRemark =
    String((lead as any)?.telecaller_remarks || couponMeta.telecaller_remarks || '').trim() || null;

  const activityFeed = useMemo(() => {
    type FeedItem =
      | { kind: 'update'; at: number; key: string; entry: ProfileHistoryItem }
      | { kind: 'call'; at: number; key: string; log: CallLog };

    const items: FeedItem[] = [];

    profileHistory.forEach((entry, index) => {
      const t = entry.at ? Date.parse(String(entry.at)) : NaN;
      items.push({
        kind: 'update',
        at: Number.isFinite(t) ? t : 0,
        key: `upd-${entry.at || 'x'}-${index}`,
        entry,
      });
    });

    callLogs.forEach((log, index) => {
      const t = log?.created_at ? Date.parse(String(log.created_at)) : NaN;
      items.push({
        kind: 'call',
        at: Number.isFinite(t) ? t : 0,
        key: `call-${log?.id || index}`,
        log,
      });
    });

    items.sort((a, b) => b.at - a.at);
    return items;
  }, [profileHistory, callLogs]);

  const pinnedStatusLabel =
    crmStatusId && crmStatusId !== 'FRESH'
      ? latestLabel
      : looksLikeRingingText(latestRemark)
        ? 'Ringing'
        : null;
  const pinnedStatusAt = String(
    couponMeta.last_call_at || (lead as any)?.updated_at || profileHistory[0]?.at || '',
  );
  const latestFieldLog = profileHistory.find((entry) => {
    const summary = String(entry.summary || '');
    return entry.event === 'FIELDS' || summary.includes('→');
  });
  const fieldLines = String(latestFieldLog?.summary || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const statusChangeLine =
    fieldLines.find((line) => /^status:/i.test(line) || /^status changed from\b/i.test(line)) || '';
  const detailLines = fieldLines.filter((line) => line !== statusChangeLine);
  const statusTransition = statusChangeLine.replace(/^status:\s*/i, '');
  const pinnedStatusTitle = statusChangeLine
    ? statusChangeLine
    : statusTransition
      ? `Status: ${statusTransition}`
      : `Lead updated · ${pinnedStatusLabel}`;
  const pinnedStatusRow = pinnedStatusLabel
    ? {
        id: `disp-pinned-${leadId}`,
        kind: 'system' as const,
        at: pinnedStatusAt || new Date().toISOString(),
        title: pinnedStatusTitle,
        body: [
          ...detailLines,
          latestRemark &&
          latestRemark !== statusTransition.split('→')[0]?.trim() &&
          latestRemark !== pinnedStatusLabel &&
          !detailLines.includes(latestRemark)
            ? latestRemark
            : null,
        ]
          .filter(Boolean)
          .join('\n'),
        meta: { status: crmStatusId || 'RINGING', status_label: pinnedStatusLabel },
      }
    : null;

  const displayTimelineItems = useMemo(() => {
    return timelineItems
      .filter((it) => {
        const title = String(it.title || '').toLowerCase();
        const id = String(it.id || '');
        return !(id.startsWith('disp-') || title.startsWith('lead updated ·'));
      })
      .sort((a, b) => Date.parse(String(b.at || '')) - Date.parse(String(a.at || '')));
  }, [timelineItems]);

  const usingApiFeed = timelineItems.length > 0;

  const feedRows = useMemo((): CompactActivityRowModel[] => {
    const rows: CompactActivityRowModel[] = [];

    if (pinnedStatusRow) {
      rows.push({
        id: pinnedStatusRow.id,
        kind: 'system',
        at: pinnedStatusRow.at,
        title: String(pinnedStatusRow.title || 'Update'),
        body: pinnedStatusRow.body,
        meta: pinnedStatusRow.meta,
      });
    }

    if (usingApiFeed) {
      for (const it of displayTimelineItems) {
        rows.push({
          id: it.id,
          kind: it.kind,
          at: it.at,
          title: it.title,
          body: it.body,
          meta: it.meta,
        });
      }
    } else {
      for (const item of activityFeed) {
        if (item.kind === 'call') {
          const log = item.log;
          rows.push({
            id: item.key,
            kind: 'call',
            at: String(log.created_at || ''),
            title: 'Call',
            body: log.notes,
            meta: {
              call_log_id: log.id,
              call_status: log.call_status,
              outcome: log.outcome,
              duration: log.call_duration,
              has_call_recording: Boolean(log.call_recording_url),
              call_recording_url: log.call_recording_url,
              by: log.telecaller?.full_name || log.telecaller_name,
            },
          });
        } else {
          const entry = item.entry;
          rows.push({
            id: item.key,
            kind: 'update',
            at: String(entry.at || ''),
            title: String(entry.summary || entry.status || entry.event || 'Update'),
            body: entry.remark || entry.lost_reason || null,
            meta: {
              event: entry.event || null,
              by: String((entry as any).by_name || (entry as any).by || '').trim() || null,
            },
          });
        }
      }
    }

    const seen = new Set<string>();
    return rows
      .filter((row) => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return Boolean(row.at) || row.kind === 'call';
      })
      .sort((a, b) => Date.parse(String(b.at || '')) - Date.parse(String(a.at || '')));
  }, [pinnedStatusRow, usingApiFeed, displayTimelineItems, activityFeed]);

  const sortedFeedRows = useMemo(() => {
    if (pinnedActivityIds.size === 0) return feedRows;
    const pinned = feedRows.filter((r) => pinnedActivityIds.has(r.id));
    const rest = feedRows.filter((r) => !pinnedActivityIds.has(r.id));
    return [...pinned, ...rest];
  }, [feedRows, pinnedActivityIds]);

  const feedCount = feedRows.length;
  const hasAny =
    feedCount > 0 || Boolean(latestLabel) || Boolean(latestRemark);

  const taskBuckets = useMemo(() => {
    const late = tasks.filter((t) => t.bucket === 'late');
    const active = tasks.filter((t) => t.bucket === 'active');
    const closed = tasks.filter((t) => t.bucket === 'closed');
    return { late, active, closed };
  }, [tasks]);

  const addTask = async () => {
    if (!taskForm.scheduled_time) {
      alert('Pick due date/time');
      return;
    }
    setSavingTask(true);
    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error('Not signed in');

      const phone = String(user.phone || '').replace(/\D/g, '').slice(-10);
      const email = String(user.email || '').trim();
      let telecallerId: string | null = null;
      if (email) {
        const { data } = await supabase.from('users_login').select('id').eq('email', email).maybeSingle();
        telecallerId = data?.id ? String(data.id) : null;
      }
      if (!telecallerId && phone) {
        const { data } = await supabase.from('users_login').select('id').eq('phone', phone).maybeSingle();
        telecallerId = data?.id ? String(data.id) : null;
      }
      if (!telecallerId) {
        const { data } = await supabase.from('users_login').select('id').eq('id', user.id).maybeSingle();
        telecallerId = data?.id ? String(data.id) : user.id;
      }

      const scheduledRaw = String(taskForm.scheduled_time || '');
      const scheduledIso = istDateTimeToIso(
        scheduledRaw.slice(0, 10),
        scheduledRaw.includes('T') ? scheduledRaw.slice(11, 16) : '',
      );
      if (!scheduledIso) {
        alert('Pick due date/time');
        return;
      }
      const { error } = await supabase.from('telecaller_follow_ups').insert([
        {
          lead_id: leadId,
          telecaller_id: telecallerId,
          follow_up_type: taskForm.follow_up_type,
          scheduled_time: scheduledIso,
          reason: taskForm.reason || null,
          priority: taskForm.priority,
          status: 'PENDING',
        },
      ]);
      if (error) throw new Error(error.message);

      await supabase
        .from('service_leads')
        .update({ follow_up_required: true, next_follow_up_at: scheduledIso })
        .eq('id', leadId);

      setTaskForm({
        follow_up_type: 'CALLBACK',
        scheduled_time: '',
        reason: '',
        priority: 'NORMAL',
      });
      setShowAddTask(false);
      setTab('tasks');
      await loadTasks();
    } catch (e: any) {
      alert(e?.message || 'Failed to create task');
    } finally {
      setSavingTask(false);
    }
  };

  const beginEditTask = (t: TaskRow) => {
    if (editingTaskId === String(t.id)) {
      setEditingTaskId(null);
      return;
    }
    const when = t.scheduled_time ? new Date(t.scheduled_time) : null;
    setEditForm({
      follow_up_type: t.follow_up_type || 'CALLBACK',
      scheduled_time: when && !Number.isNaN(when.getTime()) ? `${istYmd(when)}T${istHm(when).slice(0, 5)}` : '',
      reason: t.reason || '',
      priority: t.priority || 'NORMAL',
    });
    setShowAddTask(false);
    setEditingTaskId(String(t.id));
  };

  const updateTask = async (t: TaskRow) => {
    const raw = String(editForm.scheduled_time || '');
    const scheduledIso = istDateTimeToIso(raw.slice(0, 10), raw.includes('T') ? raw.slice(11, 16) : '');
    if (!scheduledIso) {
      alert('Pick due date/time');
      return;
    }
    const moved = Date.parse(scheduledIso) !== Date.parse(String(t.scheduled_time || ''));
    setSavingTask(true);
    try {
      const supabase = createClient();
      const { data, error } = await (supabase.from('telecaller_follow_ups') as any)
        .update({
          follow_up_type: editForm.follow_up_type,
          scheduled_time: scheduledIso,
          reason: editForm.reason || null,
          priority: editForm.priority,
          // A new time must ring again.
          ...(moved ? { reminder_sent: false } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', t.id)
        .select('id');
      if (error) throw new Error(error.message);
      // No row back: the reminder belongs to another telecaller, so the database did not change it.
      if (!data?.length) throw new Error('This reminder belongs to another telecaller, so it was not changed.');

      const nextDue = tasks
        .filter((x) => x.bucket !== 'closed' && String(x.id) !== String(t.id) && x.scheduled_time)
        .map((x) => String(x.scheduled_time))
        .concat(scheduledIso)
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
      const { error: leadError } = await (supabase.from('service_leads') as any)
        .update({ follow_up_required: true, next_follow_up_at: nextDue })
        .eq('id', leadId);
      setEditingTaskId(null);
      await loadTasks();
      if (leadError) alert(`Reminder updated, but the follow-up list was not: ${leadError.message}`);
    } catch (e: any) {
      alert(e?.message || 'Could not update reminder');
    } finally {
      setSavingTask(false);
    }
  };

  /** Remove a reminder (late / active / closed). Delete; if RLS blocks delete, mark it CANCELLED. */
  const removeTask = async (t: TaskRow) => {
    const what = String(t.follow_up_type || 'Task').replace(/_/g, ' ');
    if (!window.confirm(`Remove this ${what} reminder${t.scheduled_time ? ` (due ${fmtAt(t.scheduled_time)})` : ''}?`)) return;
    setRemovingTaskId(String(t.id));
    try {
      const supabase = createClient();
      const { error } = await supabase.from('telecaller_follow_ups').delete().eq('id', t.id);
      if (error) {
        const { error: cancelErr } = await (supabase.from('telecaller_follow_ups') as any)
          .update({ status: 'CANCELLED', updated_at: new Date().toISOString() })
          .eq('id', t.id);
        if (cancelErr) throw new Error(cancelErr.message || 'Could not remove reminder');
      }
      // No pending reminder left → clear the lead's follow-up flag so it leaves the follow-up list.
      const stillPending = tasks.some((x) => String(x.id) !== String(t.id) && x.bucket !== 'closed');
      if (!stillPending) {
        await (supabase.from('service_leads') as any)
          .update({ follow_up_required: false, next_follow_up_at: null })
          .eq('id', leadId);
      }
      setTasks((prev) => prev.filter((x) => String(x.id) !== String(t.id)));
      if (editingTaskId === String(t.id)) setEditingTaskId(null);
      await loadTasks();
      void loadCalls();
    } catch (e: any) {
      alert(e?.message || 'Could not remove reminder');
    } finally {
      setRemovingTaskId(null);
    }
  };

  const renderTaskGroup = (
    label: string,
    color: string,
    rows: TaskRow[],
    defaultOpen?: boolean,
  ) => (
    <details open={defaultOpen || rows.length > 0} className="rounded-xl border border-slate-200 bg-white">
      <summary className={`cursor-pointer select-none px-3 py-2 text-xs font-black uppercase tracking-wide ${color}`}>
        {label} ({rows.length})
      </summary>
      {rows.length === 0 ? (
        <p className="px-3 pb-3 text-[11px] text-slate-400">None</p>
      ) : (
        <ul className="divide-y divide-slate-100 px-1 pb-2">
          {rows.map((t) => (
            <li key={t.id} className="px-2 py-2.5">
             <div className="flex items-start gap-2">
              <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold text-slate-800">
                  {String(t.follow_up_type || 'Task').replace(/_/g, ' ')}
                </p>
                {t.reason ? (
                  <p className="text-[11px] text-slate-600 mt-0.5 line-clamp-2">{t.reason}</p>
                ) : (
                  <p className="text-[11px] text-slate-400 mt-0.5">No description</p>
                )}
                <p className="text-[10px] text-slate-400 mt-1">
                  Due {t.scheduled_time ? fmtAt(t.scheduled_time) : '—'}
                </p>
              </div>
              <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                {t.status}
              </span>
              {t.bucket !== 'closed' ? (
                <button
                  type="button"
                  onClick={() => beginEditTask(t)}
                  className="inline-flex h-6 shrink-0 items-center rounded-lg px-2 text-[11px] font-bold text-[#004AAD] hover:bg-blue-50"
                >
                  Modify
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void removeTask(t)}
                disabled={removingTaskId === String(t.id)}
                aria-label="Remove reminder"
                title="Remove reminder"
                className="-mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
              >
                {removingTaskId === String(t.id) ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <X className="h-3.5 w-3.5" />
                )}
              </button>
             </div>
              {editingTaskId === String(t.id) ? (
                <div className="mt-2">
                  <CallReminderForm
                    value={editForm}
                    onChange={setEditForm}
                    onSubmit={() => {
                      if (savingTask) return;
                      void updateTask(t);
                    }}
                    onCancel={() => setEditingTaskId(null)}
                    submitLabel={savingTask ? 'Saving…' : 'Update reminder'}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </details>
  );

  return (
    <div
      id={`lead-timeline-${leadId}`}
      className="min-w-0 w-full rounded-2xl border border-teal-200 bg-teal-50/50 p-3 shadow-sm sm:p-4"
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex rounded-xl bg-white/80 p-0.5 text-[11px] font-bold ring-1 ring-teal-100">
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 ${
              tab === 'history' ? 'bg-teal-700 text-white shadow-sm' : 'text-teal-900'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            Activity
            {feedCount > 0 ? (
              <span
                className={`rounded-full px-1.5 text-[10px] ${
                  tab === 'history' ? 'bg-teal-600 text-white' : 'bg-teal-100 text-teal-800'
                }`}
              >
                {feedCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => setTab('tasks')}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 ${
              tab === 'tasks' ? 'bg-teal-700 text-white shadow-sm' : 'text-teal-900'
            }`}
          >
            <CheckSquare className="h-3.5 w-3.5" />
            Task
            {tasks.filter((t) => t.bucket !== 'closed').length > 0 ? (
              <span className="rounded-full bg-[#004AAD] px-1.5 text-[10px] text-white">
                {tasks.filter((t) => t.bucket !== 'closed').length}
              </span>
            ) : null}
          </button>
        </div>
        {tab === 'tasks' ? (
          <button
            type="button"
            onClick={() => {
              setEditingTaskId(null);
              setShowAddTask((v) => !v);
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-[#004AAD] px-2 py-1 text-[11px] font-bold text-white"
          >
            <Plus className="h-3.5 w-3.5" /> Action
          </button>
        ) : null}
      </div>

      {tab === 'history' ? (
        <>
          {loadingTasks && profileHistory.length === 0 && callLogs.length === 0 ? (
            <div className="flex justify-center py-6 text-teal-600">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : !hasAny ? (
            <p className="text-center text-[11px] text-slate-500 py-4">
              No telecaller activity logged for this lead yet.
            </p>
          ) : (
            <div className="overflow-x-hidden rounded-lg border border-teal-100 bg-white px-2 pb-1">
              <ul className="divide-y divide-slate-100">
                {sortedFeedRows.map((row) => (
                  <CompactCrmActivityRow
                    key={row.id}
                    row={row}
                    pinned={pinnedActivityIds.has(row.id)}
                    onTogglePin={togglePinActivity}
                  />
                ))}
              </ul>
            </div>
          )}
        </>
      ) : loadingTasks ? (
        <div className="flex justify-center py-6 text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : (
        <div className="space-y-2">
          {showAddTask ? (
            <div className="mb-2">
              <p className="mb-1.5 text-xs text-slate-500">
                Create Followup for:{' '}
                <span className="font-bold text-violet-700">Me</span>
              </p>
              <CallReminderForm
                value={taskForm}
                onChange={setTaskForm}
                onSubmit={() => {
                  if (savingTask) return;
                  void addTask();
                }}
                onCancel={() => setShowAddTask(false)}
                submitLabel={savingTask ? 'Saving…' : 'Schedule reminder'}
              />
            </div>
          ) : null}
          {renderTaskGroup('Late', 'text-rose-700', taskBuckets.late)}
          {renderTaskGroup('Active', 'text-violet-700', taskBuckets.active, true)}
          {renderTaskGroup('Closed', 'text-emerald-700', taskBuckets.closed)}
        </div>
      )}

    </div>
  );
}
