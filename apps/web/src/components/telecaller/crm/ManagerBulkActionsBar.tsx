'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, MessageCircle, Pencil, UserPlus, X } from 'lucide-react';
function crmStatusSelectClass(code?: string) {
  const c = String(code || '').toUpperCase();
  if (c === 'SERVICE_DONE' || c === 'BOOKING_CONFIRMED') return 'bg-emerald-100 text-emerald-900 border-emerald-200';
  if (c === 'LOST') return 'bg-rose-100 text-rose-900 border-rose-200';
  if (c === 'INTERESTED' || c === 'WILL_VISIT') return 'bg-amber-100 text-amber-950 border-amber-200';
  if (c === 'CALLBACK' || c === 'RINGING') return 'bg-violet-100 text-violet-900 border-violet-200';
  if (c === 'FRESH') return 'bg-blue-100 text-blue-800 border-blue-200';
  return 'bg-slate-100 text-slate-800 border-slate-200';
}

type Telecaller = { id: string; full_name: string | null };
type CrmStatus = { code: string; name: string };

type Props = {
  selectedIds: string[];
  telecallers: Telecaller[];
  /** Bulk WhatsApp — only for Lead Manager / Admin (never telecaller) */
  allowBulkWhatsApp: boolean;
  onClear: () => void;
  onDone: () => void;
};

export default function ManagerBulkActionsBar({
  selectedIds,
  telecallers,
  allowBulkWhatsApp,
  onClear,
  onDone,
}: Props) {
  const [bulkTcId, setBulkTcId] = useState('');
  const [bulkCrmStatus, setBulkCrmStatus] = useState('');
  const [crmStatuses, setCrmStatuses] = useState<CrmStatus[]>([]);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [waOpen, setWaOpen] = useState(false);
  const [waMode, setWaMode] = useState<'text' | 'template'>('text');
  const [waText, setWaText] = useState('');
  const [waTemplate, setWaTemplate] = useState('');
  const [templates, setTemplates] = useState<Array<{ template_name: string; display_name?: string }>>(
    [],
  );
  const [sendingWa, setSendingWa] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/lead-manager/statuses');
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        const rows = Array.isArray(json?.statuses) ? json.statuses : [];
        setCrmStatuses(
          rows
            .filter((r: any) => r?.is_active !== false && String(r?.code || '').trim())
            .map((r: any) => ({ code: String(r.code).toUpperCase(), name: String(r.name || r.code) })),
        );
      } catch {
        setCrmStatuses([
          { code: 'FRESH', name: 'Fresh' },
          { code: 'INTERESTED', name: 'Interested' },
          { code: 'CALLBACK', name: 'Follow-up' },
          { code: 'RINGING', name: 'Ringing' },
        ]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!waOpen || !allowBulkWhatsApp) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/whatsapp/templates');
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        const list = Array.isArray(json?.templates) ? json.templates : [];
        setTemplates(
          list
            .filter((t: any) => t?.is_active !== false)
            .map((t: any) => ({
              template_name: String(t.template_name || ''),
              display_name: t.display_name ? String(t.display_name) : undefined,
            }))
            .filter((t: any) => t.template_name),
        );
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [waOpen, allowBulkWhatsApp]);

  if (!selectedIds.length) return null;

  const runBulkPatch = async (opts?: { clear?: boolean }) => {
    const clear = Boolean(opts?.clear);
    if (!clear && !bulkTcId && !bulkCrmStatus) {
      setMsg('Pick lead status and/or telecaller');
      return;
    }
    setAssigning(true);
    setMsg(null);
    try {
      const res = await fetch('/api/lead-manager/bulk-assign-telecaller', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lead_ids: selectedIds,
          telecaller_id: clear ? undefined : bulkTcId || undefined,
          clear,
          crm_status: bulkCrmStatus || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Update failed');
      setMsg(json?.message || `Updated ${json?.updated || selectedIds.length}`);
      setBulkEditOpen(false);
      setBulkCrmStatus('');
      setBulkTcId('');
      onDone();
      onClear();
    } catch (e: any) {
      setMsg(e?.message || 'Update failed');
    } finally {
      setAssigning(false);
    }
  };

  const runBulkWa = async () => {
    if (!allowBulkWhatsApp) return;
    if (waMode === 'text' && !waText.trim()) {
      setMsg('Enter message text');
      return;
    }
    if (waMode === 'template' && !waTemplate) {
      setMsg('Pick a template');
      return;
    }
    if (selectedIds.length > 100) {
      setMsg('Max 100 leads per bulk WhatsApp');
      return;
    }
    if (!window.confirm(`Send WhatsApp to up to ${selectedIds.length} leads? DND numbers will be skipped.`)) {
      return;
    }
    setSendingWa(true);
    setMsg(null);
    try {
      const res = await fetch('/api/lead-manager/bulk-whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lead_ids: selectedIds,
          message_type: waMode,
          text: waMode === 'text' ? waText.trim() : undefined,
          template_name: waMode === 'template' ? waTemplate : undefined,
          language_code: 'en',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Bulk WhatsApp failed');
      setMsg(
        `Sent ${json.sent || 0} · DND skipped ${json.dnd_skipped || 0} · Failed ${json.failed || 0}`,
      );
      setWaOpen(false);
      onDone();
    } catch (e: any) {
      setMsg(e?.message || 'Bulk WhatsApp failed');
    } finally {
      setSendingWa(false);
    }
  };

  return (
    <>
      <div className="sticky top-2 z-20 rounded-2xl bg-gradient-to-r from-[#023D95] to-[#004AAD] text-white px-4 py-3 shadow-lg flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-bold shrink-0">{selectedIds.length} selected</span>
          {msg ? <span className="text-xs text-blue-100 truncate">{msg}</span> : null}
        </div>
        <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2">
          <button
            type="button"
            onClick={() => setBulkEditOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-white/15 border border-white/25 px-3 py-2 text-xs font-bold hover:bg-white/20"
          >
            <Pencil className="h-3.5 w-3.5" />
            Bulk edit
          </button>
          <select
            className="rounded-lg border-0 bg-white/15 px-3 py-2 text-xs font-semibold text-white min-w-[160px]"
            value={bulkTcId}
            onChange={(e) => setBulkTcId(e.target.value)}
          >
            <option value="" className="text-slate-900">
              Assign telecaller…
            </option>
            {telecallers.map((t) => (
              <option key={t.id} value={t.id} className="text-slate-900">
                {t.full_name || t.id.slice(0, 8)}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={assigning}
            onClick={() => void runBulkPatch()}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-white px-3 py-2 text-xs font-bold text-[#023D95] disabled:opacity-60"
          >
            {assigning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
            Assign
          </button>
          <button
            type="button"
            disabled={assigning}
            onClick={() => void runBulkPatch({ clear: true })}
            className="rounded-lg border border-white/40 px-3 py-2 text-xs font-semibold hover:bg-white/10 disabled:opacity-60"
          >
            Unassign
          </button>
          {allowBulkWhatsApp ? (
            <button
              type="button"
              onClick={() => setWaOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#25D366] px-3 py-2 text-xs font-bold text-white"
            >
              <MessageCircle className="h-3.5 w-3.5" /> Bulk WA
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClear}
            className="rounded-lg border border-white/40 px-3 py-2 text-xs font-semibold hover:bg-white/10"
          >
            Clear
          </button>
        </div>
      </div>

      {bulkEditOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setBulkEditOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white shadow-xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
              <button type="button" onClick={() => setBulkEditOpen(false)} className="p-1 rounded hover:bg-slate-100">
                <X className="w-4 h-4 text-slate-500" />
              </button>
              <p className="text-sm text-slate-700">
                Selected leads: <span className="font-bold">{selectedIds.length}</span>
              </p>
              <span className="w-6" />
            </div>
            <div className="p-4 space-y-4">
              <div className="rounded-xl border border-slate-200 p-3 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-medium text-slate-800">Update lead status</span>
                  <select
                    value={bulkCrmStatus}
                    onChange={(e) => setBulkCrmStatus(e.target.value)}
                    className={`text-[11px] font-semibold rounded-full pl-3 pr-8 py-1.5 border cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-400 max-w-[170px] ${
                      bulkCrmStatus ? crmStatusSelectClass(bulkCrmStatus) : 'bg-rose-50 text-rose-700 border-rose-200'
                    }`}
                  >
                    <option value="">Keep current</option>
                    {crmStatuses.map((s) => (
                      <option key={s.code} value={s.code}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100">
                  <span className="text-sm font-medium text-slate-800">Re/assign telecaller</span>
                  <select
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-800 max-w-[170px]"
                    value={bulkTcId}
                    onChange={(e) => setBulkTcId(e.target.value)}
                  >
                    <option value="">Keep current</option>
                    {telecallers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.full_name || t.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <p className="text-[10px] text-slate-500">
                New assignee ko puri lead history dikhegi. Activity me &quot;Lead reassigned …&quot; log hoga.
              </p>
              <button
                type="button"
                disabled={assigning || (!bulkCrmStatus && !bulkTcId)}
                onClick={() => void runBulkPatch()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-violet-700 hover:bg-violet-800 text-white text-sm font-bold py-3 disabled:opacity-60"
              >
                {assigning ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                PROCEED WITH {selectedIds.length} LEADS
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {waOpen && allowBulkWhatsApp ? (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl max-h-[90vh] overflow-auto">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-[#023D95]">
                Bulk WhatsApp · {selectedIds.length}
              </h3>
              <button type="button" onClick={() => setWaOpen(false)}>
                <X className="h-5 w-5 text-slate-400" />
              </button>
            </div>
            <p className="mb-3 text-xs text-slate-500">
              Lead Manager / Admin only. Numbers on DND list are skipped automatically.
            </p>
            <div className="mb-3 flex gap-2">
              <button
                type="button"
                onClick={() => setWaMode('text')}
                className={`flex-1 rounded-xl py-2 text-xs font-bold ${
                  waMode === 'text' ? 'bg-[#004AAD] text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                Text
              </button>
              <button
                type="button"
                onClick={() => setWaMode('template')}
                className={`flex-1 rounded-xl py-2 text-xs font-bold ${
                  waMode === 'template' ? 'bg-[#004AAD] text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                Template
              </button>
            </div>
            {waMode === 'text' ? (
              <textarea
                className="mb-3 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                rows={4}
                placeholder="Message…"
                value={waText}
                onChange={(e) => setWaText(e.target.value)}
              />
            ) : (
              <select
                className="mb-3 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold"
                value={waTemplate}
                onChange={(e) => setWaTemplate(e.target.value)}
              >
                <option value="">Select template…</option>
                {templates.map((t) => (
                  <option key={t.template_name} value={t.template_name}>
                    {t.display_name || t.template_name}
                  </option>
                ))}
              </select>
            )}
            {msg ? <p className="mb-2 text-xs font-semibold text-slate-600">{msg}</p> : null}
            <button
              type="button"
              disabled={sendingWa}
              onClick={() => void runBulkWa()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] py-3 text-sm font-bold text-white disabled:opacity-60"
            >
              {sendingWa ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageCircle className="h-4 w-4" />}
              {sendingWa ? 'Sending…' : 'Send'}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}