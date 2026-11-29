'use client';

import { useCallback, useEffect, useState } from 'react';
import { Copy, Loader2, RotateCcw, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { DEFAULT_LEADSHARE_TEMPLATE, LEADSHARE_TEMPLATE_VARIABLES } from '@/shared/telecaller/leadShareText';

export default function CrmLeadShareTemplateEditor() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [template, setTemplate] = useState(DEFAULT_LEADSHARE_TEMPLATE);
  const [defaultTemplate, setDefaultTemplate] = useState(DEFAULT_LEADSHARE_TEMPLATE);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/telecaller/crm/leadshare-template', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to load');
      setTemplate(String(data?.template || DEFAULT_LEADSHARE_TEMPLATE));
      setDefaultTemplate(String(data?.default_template || DEFAULT_LEADSHARE_TEMPLATE));
    } catch (e: any) {
      toast.error(e?.message || 'Could not load Leadshare template');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/telecaller/crm/leadshare-template', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Save failed');
      toast.success('Leadshare template saved');
      setTemplate(String(data?.template || template));
    } catch (e: any) {
      toast.error(e?.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const resetDefault = () => {
    setTemplate(defaultTemplate);
    toast.success('Reset to built-in default (Save to apply)');
  };

  const insertToken = (token: string) => {
    setTemplate((prev) => `${prev}${prev.endsWith('\n') ? '' : '\n'}${token}`);
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-slate-500 py-16 justify-center">
        <Loader2 className="h-5 w-5 animate-spin" />
        Loading…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        Telecallers use the <strong>Copy</strong> button on the Leads list. Text is filled from each lead and copied to
        clipboard for WhatsApp groups. <strong>Notes</strong> = Workshop Remark on the lead.{' '}
        <strong>Workshop</strong> = selected workshop name.
      </p>
      <textarea
        value={template}
        onChange={(e) => setTemplate(e.target.value)}
        rows={22}
        className="w-full min-h-[320px] rounded-xl border border-slate-200 bg-white p-3 font-mono text-[13px] leading-relaxed text-slate-800 shadow-sm focus:border-[#004AAD] focus:outline-none focus:ring-2 focus:ring-[#004AAD]/20"
        spellCheck={false}
      />
      <div className="flex flex-wrap gap-2">
        {LEADSHARE_TEMPLATE_VARIABLES.map((v) => (
          <button
            key={v.token}
            type="button"
            title={v.hint}
            onClick={() => insertToken(v.token)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-[#004AAD] hover:bg-[#E8F0FE]"
          >
            {v.token}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-xl bg-[#004AAD] px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Save template
        </button>
        <button
          type="button"
          onClick={resetDefault}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700"
        >
          <RotateCcw className="h-4 w-4" />
          Reset default
        </button>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(template);
            toast.success('Template copied');
          }}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700"
        >
          <Copy className="h-4 w-4" />
          Copy editor text
        </button>
      </div>
    </div>
  );
}