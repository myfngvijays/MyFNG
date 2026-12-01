'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Calendar, ChevronDown, Eye, Grid3X3, List, Plus, RefreshCcw, Search, Trash2 } from 'lucide-react';
import ToggleSwitch from '@/components/shared/ToggleSwitch';
import WhatsAppTemplatePreviewModal, {
  WhatsAppTemplateBubble,
} from '@/components/shared/WhatsAppTemplatePreviewModal';
import { templateMatchesWaAccount } from '@/lib/whatsapp/accountSelection';
import WhatsAppAccountSwitch, { useWhatsAppAccount } from '@/components/whatsapp/WhatsAppAccountSwitch';

type TemplateRow = {
  id: string;
  template_name: string;
  display_name: string | null;
  language_code: string;
  category: string;
  body_text: string;
  variable_keys: string[];
  example_values: string[];
  is_active: boolean;
  meta?: {
    status?: string;
    template_id?: string;
    source?: string;
    crm_telecaller?: boolean | string | number;
    account_phone?: string;
    phone_number_id?: string;
  } | null;
  created_at: string;
  updated_at: string;
};

/** Matches GET /api/whatsapp/templates telecaller filter — explicit Telecaller ON only. */
function isShownToTelecaller(row: TemplateRow): boolean {
  if (row.is_active === false) return false;
  const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
  return meta.crm_telecaller === true || meta.crm_telecaller === '1' || meta.crm_telecaller === 1;
}

/** Push is for drafts not yet linked / rejected by Meta / missing on current WABA. */
function canPushTemplateToMeta(row: TemplateRow) {
  const status = String(row.meta?.status || '').toUpperCase();
  const source = String(row.meta?.source || '').toLowerCase();
  if (status === 'NOT_ON_WABA') return true;
  if (['APPROVED', 'PENDING', 'IN_APPEAL', 'PAUSED', 'DISABLED'].includes(status)) {
    return false;
  }
  return (
    ['', 'NOT_SYNCED', 'REJECTED', 'LOCAL_DRAFT'].includes(status) ||
    source === 'local_draft'
  );
}

type ViewMode = 'list' | 'grid';
type DateField = 'created' | 'updated';

type ColumnVisibility = {
  preview: boolean;
  waba: boolean;
  createdBy: boolean;
  createdOn: boolean;
  lastUpdated: boolean;
};

const DEFAULT_COLUMNS: ColumnVisibility = {
  preview: true,
  waba: true,
  createdBy: true,
  createdOn: true,
  lastUpdated: true,
};

function toYmd(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseRowDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return toYmd(date);
}

function timeValue(value: string | null | undefined) {
  const time = new Date(value || 0).getTime();
  return Number.isFinite(time) ? time : 0;
}

function templateTitle(row: { display_name?: string | null; template_name: string }) {
  const display = String(row.display_name || '').trim();
  const name = String(row.template_name || '').trim();
  const bare = name.replace(/__\d{4,6}$/i, '');
  if (display && (display.toLowerCase() === name.toLowerCase() || display.toLowerCase() === bare.toLowerCase())) {
    return { title: display, subtitle: '' };
  }
  if (display && display.toLowerCase() !== name.toLowerCase()) {
    return { title: display, subtitle: name };
  }
  return { title: display || bare || name, subtitle: '' };
}

function categoryTone(category: string) {
  const value = String(category || '').toUpperCase();
  if (value === 'UTILITY') return 'bg-purple-100 text-purple-700';
  if (value === 'MARKETING') return 'bg-orange-100 text-orange-700';
  if (value === 'AUTHENTICATION') return 'bg-sky-100 text-sky-700';
  return 'bg-gray-100 text-gray-600';
}

function metaStatusText(row: { meta?: { status?: string } | null }) {
  const status = String(row.meta?.status || 'NOT_SYNCED').toUpperCase();
  if (status === 'APPROVED') return 'Approved';
  if (status === 'PENDING') return 'Pending';
  if (status === 'NOT_ON_WABA') return 'Missing';
  return status.replaceAll('_', ' ');
}

function metaStatusTone(row: { meta?: { status?: string } | null }) {
  const status = String(row.meta?.status || '').toUpperCase();
  if (status === 'APPROVED') return 'bg-emerald-50 text-emerald-700';
  if (status === 'PENDING') return 'bg-amber-50 text-amber-800';
  if (status === 'REJECTED') return 'bg-red-50 text-red-700';
  return 'bg-gray-100 text-gray-600';
}

type TemplateAudience = 'bulk' | 'customer' | 'admin';

const AUDIENCE_ORDER: TemplateAudience[] = ['bulk', 'customer', 'admin'];

const AUDIENCE_LABEL: Record<TemplateAudience, { title: string; hint: string; badge: string; chipOn: string }> = {
  bulk: {
    title: 'Bulk WhatsApp promotion',
    hint: 'Campaign send, including today’s test template',
    badge: 'bg-blue-100 text-blue-800',
    chipOn: 'border-blue-300 bg-blue-50 text-blue-800',
  },
  customer: {
    title: 'Customers',
    hint: 'Sent to customers',
    badge: 'bg-emerald-100 text-emerald-800',
    chipOn: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  },
  admin: {
    title: 'Admin',
    hint: 'Alerts that come to the team',
    badge: 'bg-slate-200 text-slate-800',
    chipOn: 'border-slate-400 bg-slate-100 text-slate-800',
  },
};

function templateAudience(templateName: string): TemplateAudience {
  const name = String(templateName || '').trim().toLowerCase();
  if (
    name === 'service_button_test' ||
    name.startsWith('myfng_service_enquiry') ||
    name.startsWith('myfng_previous_enquiry')
  ) {
    return 'bulk';
  }
  if (/google_ads|openai_balance|system_health|admin_daily|telecaller_lead|shift_report|funds_alert/.test(name)) {
    return 'admin';
  }
  return 'customer';
}

function audienceShort(audience: TemplateAudience) {
  if (audience === 'bulk') return 'Promotion';
  if (audience === 'admin') return 'Admin';
  return 'Customer';
}

type TemplateLanguage = {
  code: string;
  label: string;
};

const SUPPORTED_TEMPLATE_LANGUAGES: TemplateLanguage[] = [
  { code: 'en', label: 'English (India-friendly)' },
  { code: 'en_IN', label: 'English (India)' },
  { code: 'hi', label: 'Hindi' },
  { code: 'mr', label: 'Marathi' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'bn', label: 'Bengali' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'ur', label: 'Urdu' },
  { code: 'as', label: 'Assamese' },
  { code: 'or', label: 'Odia' },
];

function normalizeTemplateNameClient(input: string) {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

export default function WhatsAppTemplateManager() {
  const waAccount = useWhatsAppAccount();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [repushing, setRepushing] = useState(false);
  const [ensuringOtp, setEnsuringOtp] = useState(false);
  const [ensuringPricingBtn, setEnsuringPricingBtn] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createStep, setCreateStep] = useState<1 | 2 | 3>(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [audienceFilter, setAudienceFilter] = useState<'ALL' | TemplateAudience>('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [languageFilter, setLanguageFilter] = useState('ALL');
  const [dateField, setDateField] = useState<DateField>('updated');
  const [filterDate, setFilterDate] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [showViewOptions, setShowViewOptions] = useState(false);
  const [columns, setColumns] = useState<ColumnVisibility>(DEFAULT_COLUMNS);
  const [previewTemplate, setPreviewTemplate] = useState<TemplateRow | null>(null);
  const viewOptionsRef = useRef<HTMLDivElement | null>(null);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [togglingTelecallerId, setTogglingTelecallerId] = useState<string | null>(null);
  type CreateButtonRow = {
    type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER';
    text: string;
    url: string;
    phone: string;
  };

  const emptyCreateForm = () => ({
    template_name: '',
    display_name: '',
    language_code: 'en',
    category: 'UTILITY',
    body_text: '',
    variable_keys: '',
    example_values: '',
    header_format: '' as '' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT',
    header_text: '',
    header_handle: '',
    header_preview_url: '',
    footer: '',
    buttons: [] as CreateButtonRow[],
  });

  const [form, setForm] = useState(emptyCreateForm);
  const [uploadingHeader, setUploadingHeader] = useState(false);

  const templatePreview = useMemo(() => {
    let output = form.body_text;
    const keys = form.variable_keys
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    keys.forEach((key, idx) => {
      output = output.replaceAll(`{{${idx + 1}}}`, `{${key}}`);
    });
    return output;
  }, [form.body_text, form.variable_keys]);
  const templateLanguageLabel = useMemo(() => {
    return (
      SUPPORTED_TEMPLATE_LANGUAGES.find((item) => item.code === form.language_code)?.label || form.language_code
    );
  }, [form.language_code]);
  const isStep1Complete = useMemo(() => {
    return Boolean(form.template_name.trim() && form.category.trim() && form.language_code.trim());
  }, [form.template_name, form.category, form.language_code]);
  const isStep2Complete = useMemo(() => {
    return Boolean(form.body_text.trim());
  }, [form.body_text]);
  const canOpenStep = (step: 1 | 2 | 3) => {
    if (step === 1) return true;
    if (step === 2) return isStep1Complete;
    return isStep1Complete && isStep2Complete;
  };
  const utilityNameSuggestions = useMemo(() => {
    if (form.category !== 'UTILITY') return [];

    const existing = new Set(templates.map((row) => row.template_name.toLowerCase()));
    const base = [
      'myfng_service_booking_confirm_v1',
      'myfng_booking_status_update_v1',
      'myfng_pickup_assigned_v1',
      'myfng_job_completion_update_v1',
      'myfng_invoice_share_v1',
      'myfng_payment_reminder_v1',
      'myfng_otp_verification_v1',
      'myfng_feedback_request_v1',
    ];

    const fromDisplay = normalizeTemplateNameClient(form.display_name || form.template_name);
    const dynamic = fromDisplay ? [`myfng_${fromDisplay}_v1`, `${fromDisplay}_utility_v1`] : [];

    return [...dynamic, ...base]
      .map((item) => normalizeTemplateNameClient(item))
      .filter(Boolean)
      .filter((item, idx, arr) => arr.indexOf(item) === idx)
      .filter((item) => !existing.has(item))
      .slice(0, 8);
  }, [form.category, form.display_name, form.template_name, templates]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((row) => {
      const matchesSearch =
        !q ||
        row.template_name.toLowerCase().includes(q) ||
        String(row.display_name || '')
          .toLowerCase()
          .includes(q) ||
        row.body_text.toLowerCase().includes(q);
      const matchesStatus =
        statusFilter === 'ALL' ||
        (statusFilter === 'ACTIVE' && row.is_active) ||
        (statusFilter === 'INACTIVE' && !row.is_active);
      const matchesCategory = categoryFilter === 'ALL' || row.category === categoryFilter;
      const matchesLanguage = languageFilter === 'ALL' || row.language_code === languageFilter;
      const rowDate = parseRowDate(dateField === 'created' ? row.created_at : row.updated_at);
      const matchesDate = !filterDate || rowDate === filterDate;
      const audience = templateAudience(row.template_name);
      const matchesAudience = audienceFilter === 'ALL' || audience === audienceFilter;
      const matchesAccount = templateMatchesWaAccount(row, waAccount.selected);
      return matchesSearch && matchesStatus && matchesCategory && matchesLanguage && matchesDate && matchesAudience && matchesAccount;
    }).sort((a, b) => {
      const audienceDiff = AUDIENCE_ORDER.indexOf(templateAudience(a.template_name)) - AUDIENCE_ORDER.indexOf(templateAudience(b.template_name));
      if (audienceDiff !== 0) return audienceDiff;
      const createdDiff = timeValue(b.created_at) - timeValue(a.created_at);
      if (createdDiff !== 0) return createdDiff;
      return timeValue(b.updated_at) - timeValue(a.updated_at);
    });
  }, [templates, search, statusFilter, categoryFilter, languageFilter, dateField, filterDate, audienceFilter, waAccount.selected]);

  const audienceCounts = useMemo(() => {
    const counts: Record<TemplateAudience, number> = { bulk: 0, customer: 0, admin: 0 };
    templates.filter((row) => templateMatchesWaAccount(row, waAccount.selected)).forEach((row) => {
      counts[templateAudience(row.template_name)] += 1;
    });
    return counts;
  }, [templates, waAccount.selected]);

  const groupedRows = useMemo(() => {
    let serial = 0;
    let last: TemplateAudience | '' = '';
    return filteredTemplates.map((row) => {
      const audience = templateAudience(row.template_name);
      const header = audience !== last;
      if (header) serial = 0;
      last = audience;
      serial += 1;
      return { row, audience, header, serial };
    });
  }, [filteredTemplates]);

  const categories = useMemo(() => {
    const values = Array.from(new Set(templates.map((row) => row.category).filter(Boolean)));
    return values.sort();
  }, [templates]);

  const languages = useMemo(() => {
    const values = Array.from(new Set(templates.map((row) => row.language_code).filter(Boolean)));
    return values.sort();
  }, [templates]);

  const loadTemplates = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/whatsapp/templates');
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to fetch templates');
      setTemplates(Array.isArray(data.templates) ? data.templates : []);
    } catch (error: any) {
      if (!silent) {
        toast.error(error?.message || 'Failed to fetch templates');
        setTemplates([]);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    loadTemplates();
  }, []);

  useEffect(() => {
    const onDocClick = (event: MouseEvent) => {
      if (!viewOptionsRef.current?.contains(event.target as Node)) {
        setShowViewOptions(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const openTemplatePreview = (row: TemplateRow) => {
    setPreviewTemplate(row);
  };

  const toggleColumn = (key: keyof ColumnVisibility) => {
    setColumns((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const clearDateFilter = () => {
    setFilterDate('');
  };

  async function uploadHeaderSample(file: File) {
    const format = form.header_format;
    if (!['IMAGE', 'VIDEO', 'DOCUMENT'].includes(format)) {
      toast.error('Choose image, video, or document header first');
      return;
    }
    setUploadingHeader(true);
    try {
      const body = new FormData();
      body.set('file', file);
      body.set('header_format', format);
      const res = await fetch('/api/whatsapp/templates/upload-header-sample', { method: 'POST', body });
      const json = await res.json();
      if (!res.ok || !json?.success) throw new Error(json?.error || 'Upload failed');
      setForm((current) => ({
        ...current,
        header_handle: String(json.header_handle || ''),
        header_preview_url: String(json.preview_url || current.header_preview_url || ''),
      }));
      toast.success('Sample media uploaded to Meta');
    } catch (error: any) {
      toast.error(error?.message || 'Could not upload sample media');
    } finally {
      setUploadingHeader(false);
    }
  }

  const handleCreate = async () => {
    if (!form.template_name.trim()) {
      toast.error('Template name required');
      return;
    }
    if (!form.body_text.trim()) {
      toast.error('Template body required');
      return;
    }
    if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(form.header_format) && !form.header_handle.trim()) {
      toast.error('Upload a sample file for the media header');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        template_name: form.template_name,
        display_name: form.display_name || undefined,
        language_code: form.language_code,
        category: form.category,
        body_text: form.body_text,
        variable_keys: form.variable_keys
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
        example_values: form.example_values
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
        header_format: form.header_format || undefined,
        header_text: form.header_text || undefined,
        header_handle: form.header_handle || undefined,
        header_preview_url: form.header_preview_url || undefined,
        footer: form.footer || undefined,
        buttons: form.buttons
          .map((row) => ({
            type: row.type,
            text: row.text.trim(),
            url: row.type === 'URL' ? row.url.trim() : undefined,
            phone_number: row.type === 'PHONE_NUMBER' ? row.phone.trim() : undefined,
          }))
          .filter((row) => row.text),
      };
      const res = await fetch('/api/whatsapp/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to create template');
      toast.success(data?.message || 'Template created');
      setForm(emptyCreateForm());
      setCreateStep(1);
      setShowCreateForm(false);
      await loadTemplates(true);
    } catch (error: any) {
      toast.error(error?.message || 'Failed to create template');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (row: TemplateRow, nextActive: boolean) => {
    setTogglingId(row.id);
    setTemplates((prev) => prev.map((item) => (item.id === row.id ? { ...item, is_active: nextActive } : item)));
    try {
      const res = await fetch(`/api/whatsapp/templates/${row.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: nextActive }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to update template');
    } catch (error: any) {
      setTemplates((prev) => prev.map((item) => (item.id === row.id ? { ...item, is_active: row.is_active } : item)));
      toast.error(error?.message || 'Failed to update template');
    } finally {
      setTogglingId(null);
    }
  };

  const handleToggleTelecaller = async (row: TemplateRow, nextVisible: boolean) => {
    setTogglingTelecallerId(row.id);
    const prevMeta = row.meta && typeof row.meta === 'object' ? row.meta : {};
    setTemplates((prev) =>
      prev.map((item) =>
        item.id === row.id
          ? { ...item, meta: { ...prevMeta, crm_telecaller: nextVisible } }
          : item
      )
    );
    try {
      const res = await fetch(`/api/whatsapp/templates/${row.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ crm_telecaller: nextVisible }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to update telecaller visibility');
      if (data?.template) {
        setTemplates((prev) => prev.map((item) => (item.id === row.id ? { ...item, ...data.template } : item)));
      }
      toast.success(nextVisible ? 'Visible to telecallers' : 'Hidden from telecallers');
    } catch (error: any) {
      setTemplates((prev) => prev.map((item) => (item.id === row.id ? { ...item, meta: row.meta } : item)));
      toast.error(error?.message || 'Failed to update telecaller visibility');
    } finally {
      setTogglingTelecallerId(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this template?')) return;
    try {
      const res = await fetch(`/api/whatsapp/templates/${id}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to delete template');
      setTemplates((prev) => prev.filter((item) => item.id !== id));
      toast.success('Template deleted');
    } catch (error: any) {
      toast.error(error?.message || 'Failed to delete template');
    }
  };

  const handlePushToMeta = async (row: TemplateRow) => {
    try {
      const res = await fetch(`/api/whatsapp/templates/${row.id}/push`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to push template to Meta');
      toast.success(data?.message || 'Template pushed to Meta');
      await loadTemplates(true);
    } catch (error: any) {
      toast.error(error?.message || 'Failed to push template to Meta');
    }
  };

  const handleSyncTemplates = async () => {
    setSyncing(true);
    try {
      const selected = waAccount.selected;
      const connected = selected?.source === 'connected' && selected.id && selected.id !== 'settings';
      const res = connected
        ? await fetch('/api/super_admin/whatsapp-bulk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'sync_account_templates', id: selected.id, waba_id: selected.waba_id || '' }),
          })
        : await fetch('/api/whatsapp/templates/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to sync templates');
      const parts: string[] = [];
      if (data?.synced != null) parts.push(`Synced ${data.synced} templates`);
      if (data?.deleted) parts.push(`Removed ${data.deleted} old`);
      toast.success(parts.length > 0 ? parts.join(', ') : 'Templates synced from Meta successfully');
      await loadTemplates(true);
    } catch (error: any) {
      toast.error(error?.message || 'Failed to sync templates');
    } finally {
      setSyncing(false);
    }
  };

  const handleEnsureOtpTemplate = async () => {
    const selected = waAccount.selected;
    const connected = selected?.source === 'connected' && selected.id && selected.id !== 'settings';
    const confirmed = window.confirm(
      connected
        ? `Create the OTP template on ${selected.display_phone}?\n\n401516 is your verification code. For your security, do not share this code.`
        : 'Create/link the AUTHENTICATION template "otp" on +91 95949 96161?\n\nThis is required for booking + app login OTP.'
    );
    if (!confirmed) return;

    setEnsuringOtp(true);
    try {
      const res = connected
        ? await fetch('/api/super_admin/whatsapp-bulk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'ensure_account_otp', id: selected.id, waba_id: selected.waba_id || '' }),
          })
        : await fetch('/api/whatsapp/templates/ensure-otp', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to create OTP template on Meta');
      toast.success(data?.message || 'OTP template submitted to Meta');
      await loadTemplates(true);
    } catch (error: any) {
      toast.error(error?.message || 'Failed to create OTP template on Meta');
    } finally {
      setEnsuringOtp(false);
    }
  };

  const handleEnsurePricingShareBtn = async () => {
    const selected = waAccount.selected;
    const connected = selected?.source === 'connected' && selected.id && selected.id !== 'settings';
    const confirmed = window.confirm(
      connected
        ? `Push pricing_share_link_btn on ${selected.display_phone} (00505 / connected)?\n\n` +
            'UTILITY · body ×3 · button "Pricing link" → https://myfng.in/pricing/{{slug}}'
        : 'Create + push pricing_share_link_btn on 6161 + 00505 (saare connected numbers)?\n\n' +
            '• +91 95949 96161 (settings)\n' +
            '• Har connected account (e.g. +91 95949 00505)\n\n' +
            '00505 ke liye account upar switch karke bhi alag push kar sakte ho.',
    );
    if (!confirmed) return;

    setEnsuringPricingBtn(true);
    try {
      const res = connected
        ? await fetch('/api/super_admin/whatsapp-bulk', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'ensure_account_pricing_share_btn',
              id: selected.id,
              waba_id: selected.waba_id || '',
            }),
          })
        : await fetch('/api/whatsapp/templates/ensure-pricing-share-btn', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        const detail = Array.isArray(data?.wabaResults)
          ? data.wabaResults
              .filter((r: { ok?: boolean }) => !r.ok)
              .map((r: { label?: string; message?: string }) => `${r.label}: ${r.message}`)
              .slice(0, 3)
              .join('\n')
          : '';
        throw new Error([data?.error, detail].filter(Boolean).join('\n') || 'Meta push failed');
      }
      const lines = Array.isArray(data?.wabaResults)
        ? data.wabaResults.map(
            (r: { label?: string; ok?: boolean; metaStatus?: string; message?: string }) =>
              `${r.ok ? '✓' : '✗'} ${r.label}${r.metaStatus ? ` (${r.metaStatus})` : ''}`,
          )
        : [];
      toast.success(
        lines.length ? `${data?.message || 'Done'}\n${lines.join('\n')}` : data?.message || 'Submitted to Meta',
        { duration: 6000 },
      );
      setSearch('pricing_share_link_btn');
      await loadTemplates(true);
    } catch (error: any) {
      toast.error(error?.message || 'Failed to push pricing_share_link_btn');
    } finally {
      setEnsuringPricingBtn(false);
    }
  };

  const handleRepushAllTemplates = async () => {
    const confirmed = window.confirm(
      'Repush all templates to Meta using current env credentials (WHATSAPP_BUSINESS_ACCOUNT_ID + WHATSAPP_ACCESS_TOKEN).\n\nUpdate env first, then run this. Templates go to the WABA in env — not the old account.\n\nContinue?'
    );
    if (!confirmed) return;

    setRepushing(true);
    try {
      const res = await fetch('/api/whatsapp/templates/repush-all', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to repush templates');
      toast.success(
        data?.message ||
          `Repush done: ${data?.created ?? 0} submitted, ${data?.linked ?? 0} linked, ${data?.failed ?? 0} failed.`
      );
      if (Number(data?.failed) > 0) {
        const failedNames = (data?.results || [])
          .filter((row: { ok?: boolean }) => !row.ok)
          .map((row: { template_name?: string }) => row.template_name)
          .filter(Boolean)
          .slice(0, 5)
          .join(', ');
        if (failedNames) toast.error(`Failed: ${failedNames}${Number(data?.failed) > 5 ? '…' : ''}`);
      }
      await loadTemplates(true);
    } catch (error: any) {
      toast.error(error?.message || 'Failed to repush templates');
    } finally {
      setRepushing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border bg-white p-4 shadow-sm sm:p-5">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-bold text-gray-900">Templates</h2>
            <p className="text-xs text-gray-500">
              Showing templates for {waAccount.selected?.display_phone || '+91 95949 96161'}.
              {waAccount.selected?.source === 'connected' && templates.filter((row) => templateMatchesWaAccount(row, waAccount.selected)).length === 0
                ? ' This number was added again, so the old templates are hidden. Paste asset_id from the WhatsApp Manager address bar on Bulk WhatsApp → Accounts, then Sync and Fix OTP.'
                : ' Switch the number to see the other account.'}
            </p>
            <div className="mt-2">
              <WhatsAppAccountSwitch />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleEnsureOtpTemplate}
              disabled={ensuringOtp || ensuringPricingBtn || repushing || syncing}
              className="inline-flex items-center rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-60"
              title="Create AUTHENTICATION otp template on current Meta WABA"
            >
              <RefreshCcw className="mr-1 h-4 w-4" />
              {ensuringOtp ? 'Creating OTP...' : 'Fix OTP on Meta'}
            </button>
            <button
              type="button"
              onClick={handleEnsurePricingShareBtn}
              disabled={ensuringPricingBtn || ensuringOtp || repushing || syncing}
              className="inline-flex items-center rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-sm font-medium text-violet-900 hover:bg-violet-100 disabled:opacity-60"
              title="Upsert pricing_share_link_btn + submit to Meta (telecaller pricing WhatsApp)"
            >
              <RefreshCcw className="mr-1 h-4 w-4" />
              {ensuringPricingBtn ? 'Pushing…' : 'Push pricing (button)'}
            </button>
            <button
              type="button"
              onClick={handleRepushAllTemplates}
              disabled={repushing || syncing || ensuringOtp || ensuringPricingBtn}
              className="inline-flex items-center rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-60"
              title="Push all local templates to the WABA in env (after updating credentials)"
            >
              <RefreshCcw className="mr-1 h-4 w-4" />
              {repushing ? 'Repushing...' : 'Repush all'}
            </button>
            <button
              type="button"
              onClick={handleSyncTemplates}
              disabled={syncing || repushing || ensuringPricingBtn}
              className="inline-flex items-center rounded-lg border px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-60"
              title="Sync templates from Meta"
            >
              <RefreshCcw className="mr-1 h-4 w-4" />
              {syncing ? 'Syncing...' : 'Sync'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCreateForm((v) => !v);
                setCreateStep(1);
              }}
              className="inline-flex items-center rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
            >
              <Plus className="mr-1 h-4 w-4" />
              {showCreateForm ? 'Close Form' : 'New Template'}
            </button>
          </div>
        </div>

        {showCreateForm ? (
          <div className="mb-4 rounded-xl border bg-gray-50 p-4">
            <h3 className="text-base font-semibold text-gray-900">Create New Template</h3>
            <p className="mt-1 text-xs text-gray-600">
              Meta approval is still required before production sending.
            </p>

            <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
              {[
                { id: 1, label: 'Basic Info' },
                { id: 2, label: 'Content' },
                { id: 3, label: 'Buttons' },
              ].map((step) => (
                <button
                  key={step.id}
                  type="button"
                  onClick={() => {
                    const target = step.id as 1 | 2 | 3;
                    if (!canOpenStep(target)) {
                      toast.error(
                        target === 2
                          ? 'Complete Basic Info first'
                          : 'Complete Basic Info and Content first'
                      );
                      return;
                    }
                    setCreateStep(target);
                  }}
                  disabled={!canOpenStep(step.id as 1 | 2 | 3)}
                  className={`rounded-md border px-2 py-1.5 font-semibold ${
                    createStep === step.id
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                      : canOpenStep(step.id as 1 | 2 | 3)
                        ? 'border-gray-200 bg-white text-gray-600'
                        : 'cursor-not-allowed border-gray-200 bg-gray-100 text-gray-400'
                  }`}
                >
                  {step.id}. {step.label}
                  {step.id === 1 && isStep1Complete ? ' ✓' : ''}
                  {step.id === 2 && isStep2Complete ? ' ✓' : ''}
                </button>
              ))}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-3">
              <div className="space-y-3 xl:col-span-2">
                {createStep === 1 ? (
                  <div className="rounded-lg border bg-white p-3">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div className="md:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-gray-700">Template Name</label>
                        <input
                          className="w-full rounded-lg border px-3 py-2 text-sm"
                          placeholder="payment_reminder_v1"
                          value={form.template_name}
                          onChange={(e) => setForm((f) => ({ ...f, template_name: e.target.value }))}
                        />
                        {form.category === 'UTILITY' ? (
                          <div className="mt-2">
                            <p className="mb-1 text-[11px] text-gray-500">
                              Suggested Utility names (Meta-friendly, lowercase + underscore):
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {utilityNameSuggestions.length === 0 ? (
                                <span className="text-[11px] text-gray-400">No new suggestions available.</span>
                              ) : (
                                utilityNameSuggestions.map((name) => (
                                  <button
                                    key={name}
                                    type="button"
                                    onClick={() => setForm((f) => ({ ...f, template_name: name }))}
                                    className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
                                  >
                                    {name}
                                  </button>
                                ))
                              )}
                            </div>
                          </div>
                        ) : null}
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-gray-700">Display Name</label>
                        <input
                          className="w-full rounded-lg border px-3 py-2 text-sm"
                          placeholder="Optional"
                          value={form.display_name}
                          onChange={(e) => setForm((f) => ({ ...f, display_name: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-gray-700">Category</label>
                        <select
                          className="w-full rounded-lg border bg-white px-3 py-2 text-sm"
                          value={form.category}
                          onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                        >
                          <option value="UTILITY">UTILITY</option>
                          <option value="MARKETING">MARKETING</option>
                          <option value="AUTHENTICATION">AUTHENTICATION</option>
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-gray-700">
                          Language (Supported)
                        </label>
                        <select
                          className="w-full rounded-lg border bg-white px-3 py-2 text-sm"
                          value={form.language_code}
                          onChange={(e) => setForm((f) => ({ ...f, language_code: e.target.value }))}
                        >
                          {SUPPORTED_TEMPLATE_LANGUAGES.map((item) => (
                            <option key={item.code} value={item.code}>
                              {item.label} ({item.code})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                ) : null}

                {createStep === 2 ? (
                  <div className="rounded-lg border bg-white p-3">
                    <div className="space-y-3">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-gray-700">Header</label>
                        <select
                          className="w-full rounded-lg border bg-white px-3 py-2 text-sm"
                          value={form.header_format}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              header_format: e.target.value as typeof f.header_format,
                              header_text: '',
                              header_handle: '',
                              header_preview_url: '',
                            }))
                          }
                        >
                          <option value="">No header (text-only)</option>
                          <option value="TEXT">Text header</option>
                          <option value="IMAGE">Image header (marketing / utility media)</option>
                          <option value="VIDEO">Video header (MP4)</option>
                          <option value="DOCUMENT">Document header (PDF)</option>
                        </select>
                      </div>
                      {form.header_format === 'TEXT' ? (
                        <div>
                          <label className="mb-1 block text-xs font-semibold text-gray-700">Header text</label>
                          <input
                            className="w-full rounded-lg border px-3 py-2 text-sm"
                            maxLength={60}
                            placeholder="Reminder from My FNG"
                            value={form.header_text}
                            onChange={(e) => setForm((f) => ({ ...f, header_text: e.target.value }))}
                          />
                        </div>
                      ) : null}
                      {['IMAGE', 'VIDEO', 'DOCUMENT'].includes(form.header_format) ? (
                        <div className="rounded-lg border border-dashed border-emerald-200 bg-emerald-50/40 p-3">
                          <p className="text-xs text-gray-700">
                            Meta needs a <span className="font-semibold">sample file</span> at create time (same type as
                            your campaign header).
                          </p>
                          <input
                            type="file"
                            accept={
                              form.header_format === 'IMAGE'
                                ? 'image/jpeg,image/png,image/webp'
                                : form.header_format === 'VIDEO'
                                  ? 'video/mp4'
                                  : 'application/pdf'
                            }
                            disabled={uploadingHeader || saving}
                            className="mt-2 block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-600 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white"
                            onChange={(event) => {
                              const file = event.target.files?.[0];
                              if (file) void uploadHeaderSample(file);
                              event.target.value = '';
                            }}
                          />
                          {form.header_handle ? (
                            <p className="mt-2 text-xs font-medium text-emerald-700">Sample uploaded ✓</p>
                          ) : (
                            <p className="mt-2 text-xs text-amber-800">Upload required before submit.</p>
                          )}
                          {form.header_preview_url ? (
                            <img src={form.header_preview_url} alt="" className="mt-2 max-h-40 rounded-lg object-contain" />
                          ) : null}
                        </div>
                      ) : null}
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-gray-700">
                          Template Body (use {'{{1}}'}, {'{{2}}'})
                        </label>
                        <textarea
                          className="h-32 w-full rounded-lg border px-3 py-2 text-sm"
                          placeholder="Hello {{1}}, your booking {{2}} is confirmed."
                          value={form.body_text}
                          onChange={(e) => setForm((f) => ({ ...f, body_text: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-gray-700">Footer (optional)</label>
                        <input
                          className="w-full rounded-lg border px-3 py-2 text-sm"
                          maxLength={60}
                          placeholder="My FNG Autocare"
                          value={form.footer}
                          onChange={(e) => setForm((f) => ({ ...f, footer: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-gray-700">Variable Keys</label>
                        <input
                          className="w-full rounded-lg border px-3 py-2 text-sm"
                          placeholder="customer_name, booking_id"
                          value={form.variable_keys}
                          onChange={(e) => setForm((f) => ({ ...f, variable_keys: e.target.value }))}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-gray-700">Example Values</label>
                        <input
                          className="w-full rounded-lg border px-3 py-2 text-sm"
                          placeholder="Rahul, BK-1234"
                          value={form.example_values}
                          onChange={(e) => setForm((f) => ({ ...f, example_values: e.target.value }))}
                        />
                      </div>
                    </div>
                  </div>
                ) : null}

                {createStep === 3 ? (
                  <div className="rounded-lg border bg-white p-3">
                    <p className="text-sm font-semibold text-gray-900">Buttons</p>
                    <p className="mt-1 text-xs text-gray-600">
                      Quick reply (max 3) <span className="text-gray-400">or</span> call-to-action URL / phone (max 2).
                      Do not mix both types in one template.
                    </p>
                    <div className="mt-3 space-y-2">
                      {form.buttons.map((row, index) => (
                        <div key={`btn-${index}`} className="grid gap-2 rounded-lg border bg-gray-50 p-2 sm:grid-cols-[120px_1fr_1fr_auto]">
                          <select
                            className="rounded-lg border bg-white px-2 py-2 text-xs"
                            value={row.type}
                            onChange={(e) =>
                              setForm((f) => ({
                                ...f,
                                buttons: f.buttons.map((item, itemIndex) =>
                                  itemIndex === index
                                    ? { ...item, type: e.target.value as CreateButtonRow['type'] }
                                    : item,
                                ),
                              }))
                            }
                          >
                            <option value="QUICK_REPLY">Quick reply</option>
                            <option value="URL">Website URL</option>
                            <option value="PHONE_NUMBER">Call phone</option>
                          </select>
                          <input
                            className="rounded-lg border bg-white px-2 py-2 text-xs"
                            maxLength={25}
                            placeholder="Button label"
                            value={row.text}
                            onChange={(e) =>
                              setForm((f) => ({
                                ...f,
                                buttons: f.buttons.map((item, itemIndex) =>
                                  itemIndex === index ? { ...item, text: e.target.value } : item,
                                ),
                              }))
                            }
                          />
                          {row.type === 'URL' ? (
                            <input
                              className="rounded-lg border bg-white px-2 py-2 text-xs sm:col-span-1"
                              placeholder="https://myfng.in/..."
                              value={row.url}
                              onChange={(e) =>
                                setForm((f) => ({
                                  ...f,
                                  buttons: f.buttons.map((item, itemIndex) =>
                                    itemIndex === index ? { ...item, url: e.target.value } : item,
                                  ),
                                }))
                              }
                            />
                          ) : row.type === 'PHONE_NUMBER' ? (
                            <input
                              className="rounded-lg border bg-white px-2 py-2 text-xs"
                              placeholder="919594996161"
                              value={row.phone}
                              onChange={(e) =>
                                setForm((f) => ({
                                  ...f,
                                  buttons: f.buttons.map((item, itemIndex) =>
                                    itemIndex === index ? { ...item, phone: e.target.value } : item,
                                  ),
                                }))
                              }
                            />
                          ) : (
                            <span className="hidden text-xs text-gray-400 sm:block">—</span>
                          )}
                          <button
                            type="button"
                            className="rounded-lg border px-2 py-1 text-xs text-rose-600 hover:bg-rose-50"
                            onClick={() =>
                              setForm((f) => ({
                                ...f,
                                buttons: f.buttons.filter((_, itemIndex) => itemIndex !== index),
                              }))
                            }
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        className="inline-flex items-center rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            buttons: [...f.buttons, { type: 'QUICK_REPLY', text: '', url: '', phone: '' }],
                          }))
                        }
                        disabled={form.buttons.length >= 3}
                      >
                        <Plus className="mr-1 h-3.5 w-3.5" />
                        Add button
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCreateStep((prev) => (prev === 1 ? 1 : ((prev - 1) as 1 | 2 | 3)))}
                      className="rounded-lg border px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
                      disabled={createStep === 1}
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (createStep === 1 && !isStep1Complete) {
                          toast.error('Please complete Basic Info');
                          return;
                        }
                        if (createStep === 2 && !isStep2Complete) {
                          toast.error('Please complete Content step');
                          return;
                        }
                        setCreateStep((prev) => (prev === 3 ? 3 : ((prev + 1) as 1 | 2 | 3)));
                      }}
                      className="rounded-lg border px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
                      disabled={createStep === 3}
                    >
                      Next
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleCreate}
                    disabled={saving || !isStep1Complete || !isStep2Complete}
                    className="inline-flex items-center rounded-lg bg-brand-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
                  >
                    {saving ? 'Creating...' : 'Submit Template'}
                  </button>
                </div>
              </div>

              <div className="rounded-lg border bg-white p-3">
                <p className="text-sm font-semibold text-gray-900">Template Preview</p>
                <div className="mt-3">
                  {form.header_preview_url ? (
                    <img src={form.header_preview_url} alt="" className="mb-2 max-h-36 w-full rounded-lg object-cover" />
                  ) : form.header_text ? (
                    <p className="mb-2 text-sm font-semibold text-gray-900">{form.header_text}</p>
                  ) : null}
                  <WhatsAppTemplateBubble
                    template={{
                      template_name: form.template_name || 'new_template',
                      body_text: templatePreview || 'Type template body to preview message...',
                      example_values: [],
                    }}
                  />
                  {form.footer ? <p className="mt-2 text-[11px] text-gray-500">{form.footer}</p> : null}
                  {form.buttons.filter((b) => b.text.trim()).length ? (
                    <div className="mt-2 space-y-1">
                      {form.buttons
                        .filter((b) => b.text.trim())
                        .map((b) => (
                          <div
                            key={`${b.type}-${b.text}`}
                            className="rounded-lg bg-white py-1.5 text-center text-xs font-medium text-[#027eb5] shadow-sm"
                          >
                            {b.text}
                          </div>
                        ))}
                    </div>
                  ) : null}
                </div>
                <div className="mt-3 text-xs text-gray-600">
                  <p>
                    <span className="font-semibold">Language:</span> {templateLanguageLabel}
                  </p>
                  <p className="mt-1">
                    <span className="font-semibold">Category:</span> {form.category}
                  </p>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-gray-400" />
            <input
              className="w-full rounded-lg border px-8 py-2 text-sm"
              placeholder="Search template..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <select
            className="rounded-lg border px-3 py-2 text-sm"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE')}
          >
            <option value="ALL">Status</option>
            <option value="ACTIVE">Approved</option>
            <option value="INACTIVE">Inactive</option>
          </select>
          <select
            className="rounded-lg border px-3 py-2 text-sm"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="ALL">All categories</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
          <select
            className="rounded-lg border px-3 py-2 text-sm"
            value={languageFilter}
            onChange={(e) => setLanguageFilter(e.target.value)}
          >
            <option value="ALL">All languages</option>
            {languages.map((lang) => (
              <option key={lang} value={lang}>
                {lang.toUpperCase()}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 rounded-lg border px-2 py-1">
            <Calendar className="h-4 w-4 text-gray-400" />
            <select
              className="border-0 bg-transparent py-1 text-sm outline-none"
              value={dateField}
              onChange={(e) => setDateField(e.target.value as DateField)}
            >
              <option value="updated">Updated</option>
              <option value="created">Created</option>
            </select>
            <input
              type="date"
              className="w-[130px] border-0 bg-transparent py-1 text-sm outline-none"
              value={filterDate}
              onChange={(e) => setFilterDate(e.target.value)}
              title="Filter by date"
            />
            {filterDate ? (
              <button
                type="button"
                onClick={clearDateFilter}
                className="rounded px-1.5 py-0.5 text-xs text-gray-500 hover:bg-gray-100"
              >
                Clear
              </button>
            ) : null}
          </div>

          <div className="relative" ref={viewOptionsRef}>
            <button
              type="button"
              onClick={() => setShowViewOptions((value) => !value)}
              className="inline-flex items-center rounded-lg border px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
            >
              <Eye className="mr-1 h-4 w-4" />
              View Options
              <ChevronDown className="ml-1 h-4 w-4" />
            </button>
            {showViewOptions ? (
              <div className="absolute right-0 z-20 mt-2 w-56 rounded-lg border bg-white p-3 shadow-lg">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Columns</p>
                {(
                  [
                    ['preview', 'Preview'],
                    ['waba', 'WABA'],
                    ['createdBy', 'Created by'],
                    ['createdOn', 'Created on'],
                    ['lastUpdated', 'Last updated'],
                  ] as Array<[keyof ColumnVisibility, string]>
                ).map(([key, label]) => (
                  <label key={key} className="mb-2 flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={columns[key]}
                      onChange={() => toggleColumn(key)}
                      className="rounded border-gray-300"
                    />
                    {label}
                  </label>
                ))}
              </div>
            ) : null}
          </div>
          <div className="inline-flex items-center overflow-hidden rounded-lg border">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`px-2 py-2 ${viewMode === 'grid' ? 'bg-gray-100 text-gray-900' : 'text-gray-700'}`}
              title="Grid view"
            >
              <Grid3X3 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`px-2 py-2 ${viewMode === 'list' ? 'bg-gray-100 text-gray-900' : 'text-gray-700'}`}
              title="List view"
            >
              <List className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="mb-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setAudienceFilter('ALL')}
            className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${audienceFilter === 'ALL' ? 'border-gray-800 bg-gray-900 text-white' : 'border-gray-200 text-gray-600'}`}
          >
            All · {templates.filter((row) => templateMatchesWaAccount(row, waAccount.selected)).length}
          </button>
          {AUDIENCE_ORDER.map((audience) => (
            <button
              key={audience}
              type="button"
              onClick={() => setAudienceFilter(audience)}
              className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${audienceFilter === audience ? AUDIENCE_LABEL[audience].chipOn : 'border-gray-200 text-gray-600'}`}
            >
              {AUDIENCE_LABEL[audience].title} · {audienceCounts[audience]}
            </button>
          ))}
        </div>

        {viewMode === 'grid' ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {loading && templates.length === 0 ? (
              <div className="col-span-full rounded-lg border px-3 py-8 text-center text-gray-500">
                Loading templates...
              </div>
            ) : filteredTemplates.length === 0 ? (
              <div className="col-span-full rounded-lg border px-3 py-8 text-center text-gray-500">
                No templates found for current filters.
              </div>
            ) : (
              groupedRows.map(({ row, audience, header, serial }) => {
                const label = templateTitle(row);
                return (
                <div key={row.id} className="contents">
                {header ? (
                  <div className="col-span-full rounded-lg bg-slate-50 px-3 py-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-gray-700">{AUDIENCE_LABEL[audience].title}</p>
                    <p className="text-xs text-gray-500">{AUDIENCE_LABEL[audience].hint}</p>
                  </div>
                ) : null}
                <div
                  className="rounded-xl border bg-white p-4 shadow-sm"
                >
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-gray-900" title={label.title}><span className="mr-2 text-gray-400">{serial}.</span>{label.title}</p>
                      {label.subtitle ? <p className="truncate text-xs text-gray-500" title={label.subtitle}>{label.subtitle}</p> : null}
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${metaStatusTone(row)}`}>
                      {metaStatusText(row)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => openTemplatePreview(row)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Preview
                  </button>
                  <div className="mt-3 flex items-center justify-between text-xs text-gray-500">
                    <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${categoryTone(row.category)}`}>
                      {String(row.category || 'UTILITY').toUpperCase()}
                    </span>
                    <span>{new Date(row.updated_at).toLocaleDateString()}</span>
                  </div>
                  <div
                    className="mt-3 flex items-center gap-2 border-t border-gray-100 pt-3"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <ToggleSwitch
                      enabled={isShownToTelecaller(row)}
                      busy={togglingTelecallerId === row.id}
                      size="sm"
                      onChange={(next) => handleToggleTelecaller(row, next)}
                      label={`Show ${row.template_name} to telecallers`}
                    />
                    <span
                      className={`text-xs font-semibold ${
                        isShownToTelecaller(row) ? 'text-blue-700' : 'text-gray-400'
                      }`}
                    >
                      {isShownToTelecaller(row) ? 'Telecaller ON' : 'Telecaller OFF'}
                    </span>
                  </div>
                </div>
                </div>
                );
              })
            )}
          </div>
        ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="min-w-[860px] w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-3 py-2">Sr</th>
                <th className="px-3 py-2">Template Name</th>
                <th className="px-3 py-2">For</th>
                <th className="px-3 py-2">Category</th>
                {columns.preview ? <th className="px-3 py-2">Preview</th> : null}
                {columns.waba ? <th className="px-3 py-2">WABA</th> : null}
                <th className="px-2 py-2">Status</th>
                <th className="px-3 py-2">Meta</th>
                {columns.createdBy ? <th className="px-3 py-2">Created by</th> : null}
                {columns.createdOn ? <th className="px-3 py-2">Created on</th> : null}
                {columns.lastUpdated ? <th className="px-3 py-2">Last updated</th> : null}
                <th className="px-3 py-2 text-center">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && templates.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-3 py-8 text-center text-gray-500">
                    Loading templates...
                  </td>
                </tr>
              ) : filteredTemplates.length === 0 ? (
                <tr>
                  <td colSpan={12} className="px-3 py-8 text-center text-gray-500">
                    No templates found for current filters.
                  </td>
                </tr>
              ) : (
                groupedRows.map(({ row, audience, header, serial }) => {
                  const label = templateTitle(row);
                  return (
                  <Fragment key={row.id}>
                  {header ? (
                    <tr className="bg-slate-50">
                      <td colSpan={12} className="px-3 py-2">
                        <p className="text-xs font-semibold uppercase tracking-wide text-gray-700">{AUDIENCE_LABEL[audience].title}</p>
                        <p className="text-[11px] text-gray-500">{AUDIENCE_LABEL[audience].hint}</p>
                      </td>
                    </tr>
                  ) : null}
                  <tr className="border-t align-middle hover:bg-gray-50/60">
                    <td className="px-3 py-2 text-gray-500">{serial}</td>
                    <td className="px-3 py-2">
                      <div className="w-52 max-w-[13rem]">
                        <p className="truncate font-semibold text-gray-900" title={label.title}>{label.title}</p>
                        {label.subtitle ? <p className="truncate text-xs text-gray-500" title={label.subtitle}>{label.subtitle}</p> : null}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${AUDIENCE_LABEL[audience].badge}`}>
                        {audienceShort(audience)}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${categoryTone(row.category)}`}>
                        {String(row.category || '').toUpperCase()}
                      </span>
                    </td>
                    {columns.preview ? (
                      <td className="px-3 py-3">
                        <button
                          type="button"
                          onClick={() => openTemplatePreview(row)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Preview
                        </button>
                      </td>
                    ) : null}
                    {columns.waba ? (
                      <td className="px-3 py-3 text-gray-700">
                        <p className="font-medium">My FNG Car Service</p>
                        <p className="mt-1 text-xs text-gray-500">1 Number</p>
                      </td>
                    ) : null}
                    <td className="px-2 py-2" onClick={(event) => event.stopPropagation()}>
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1">
                          <ToggleSwitch
                            enabled={row.is_active}
                            busy={togglingId === row.id}
                            size="sm"
                            onChange={(next) => handleToggleActive(row, next)}
                            label={`Toggle ${row.template_name}`}
                          />
                          <span className="text-[10px] text-gray-400">{row.is_active ? 'On' : 'Off'}</span>
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <ToggleSwitch
                            enabled={isShownToTelecaller(row)}
                            busy={togglingTelecallerId === row.id}
                            size="sm"
                            onChange={(next) => handleToggleTelecaller(row, next)}
                            label={`Show ${row.template_name} to telecallers`}
                            title={isShownToTelecaller(row) ? 'Telecaller on — click to hide' : 'Telecaller off — click to show'}
                          />
                          <span className="text-[10px] text-gray-400">TC</span>
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${metaStatusTone(row)}`}>
                        {metaStatusText(row)}
                      </span>
                    </td>
                    {columns.createdBy ? <td className="px-3 py-3 text-gray-600">Admin</td> : null}
                    {columns.createdOn ? (
                      <td className="px-3 py-3 text-gray-600">{new Date(row.created_at).toLocaleDateString()}</td>
                    ) : null}
                    {columns.lastUpdated ? (
                      <td className="px-3 py-3 text-gray-600">{new Date(row.updated_at).toLocaleDateString()}</td>
                    ) : null}
                    <td className="px-3 py-2 text-center align-middle" onClick={(event) => event.stopPropagation()}>
                      <div className="flex items-center justify-center gap-2">
                        {canPushTemplateToMeta(row) ? (
                          <button
                            type="button"
                            className="rounded border px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50"
                            onClick={() => handlePushToMeta(row)}
                            title={
                              String(row.meta?.status || '').toUpperCase() === 'REJECTED'
                                ? 'Re-submit to Meta (delete rejected template from Meta Manager first if push fails)'
                                : 'Push this local template to Meta'
                            }
                          >
                            {String(row.meta?.status || '').toUpperCase() === 'REJECTED' ? 'Re-push' : 'Push'}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="text-red-600 hover:text-red-700"
                          onClick={() => handleDelete(row.id)}
                          title="Delete template"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                  </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        )}

        <div className="mt-3 text-xs text-gray-500">
          Showing {filteredTemplates.length} of {templates.length} templates
          {filterDate ? (
            <span>
              {' '}
              · Date filter ({dateField}): {filterDate}
            </span>
          ) : null}
        </div>
      </div>

      <WhatsAppTemplatePreviewModal template={previewTemplate} onClose={() => setPreviewTemplate(null)} />
    </div>
  );
}
