import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  TextInput,
  RefreshControl,
  Modal,
  Alert,
  Linking,
  ScrollView,
  Pressable,
  AppState,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Icon } from '../../../components/Icon';
import { apiFetch } from '../../../lib/api';
import { isPartnerPreview } from '../../../lib/partnerPreview';
import CarLoading from '../../../components/CarLoading';
import { clickToCallCustomer } from '../../../lib/clickToCall';
import { supabase } from '../../../lib/supabase';
import { COLORS, SPACING, SHADOWS } from '../../../constants/theme';
import {
  CRM_DATE_PRESETS,
  resolveCrmDateRange,
  type CrmDatePreset,
  istYmd,
} from '../../../lib/crmDateRange';
import {
  loadTelecallerCrmFilterPrefs,
  saveTelecallerCrmFilterPrefs,
} from '../../../lib/crmFilterPrefs';
import { CRM_LEADS_LIST_POLL_MS } from '../../../lib/crmPollIntervals';
import { buildLeadShareClipboardText, DEFAULT_LEADSHARE_TEMPLATE } from '../../../lib/leadShareText';
import * as Clipboard from 'expo-clipboard';
import { leadStatusCardColors, leadStatusKpiColors, statusAccentColor } from '../../../lib/telecaller/leadStatusColors';
import { mergeCrmStatusFilters } from '../../../lib/telecaller/crmStatusFilters';
import { leadMatchesCrmQueueFilter, splitCrmStatusFilter } from '../../../lib/telecaller/crmLeadFilters';
import { emitCrmViewsChanged } from '../../../components/telecaller/CrmSavedFiltersDrawerSection';
import { crmLeadClosedForFollowUp } from '../../../lib/telecaller/crmFollowUpClose';
import { titleCasePersonName } from '../../../lib/personName';
import SimpleBarChart from '../../../components/telecaller/SimpleBarChart';
import { MlScorePill } from '../../../components/telecaller/LeadBrainCard';
import { isPendingBookingLead, pendingBookingPill } from '../../../lib/telecaller/pendingBooking';
import { sanitizeVehicleNumberInput } from '../../../lib/telecaller/serviceLeadVehicleNumber';

const PRIORITY_OPTIONS = [
  { value: '', label: 'All priorities' },
  { value: 'NORMAL', label: 'NORMAL' },
  { value: 'HIGH', label: 'HIGH' },
  { value: 'URGENT', label: 'URGENT' },
];

type Props = {
  initialFilter?: string;
  initialQuery?: string;
  onOpenLead: (leadId: string) => void;
  onEditLead?: (leadId: string) => void;
  onFilterChange?: (filter: string) => void;
  datePreset?: CrmDatePreset;
  customStart?: string;
  customEnd?: string;
  onDatePresetChange?: (v: CrmDatePreset) => void;
  onCustomStartChange?: (v: string) => void;
  onCustomEndChange?: (v: string) => void;
  /** Lead Manager ops: multi-select, bulk assign, bulk WA */
  managerOps?: boolean;
  onOpenMenu?: () => void;
  onAddLead?: () => void;
  /** Parent menu: apply a saved CRM filter view */
  pendingSavedView?: { token: number; filters: Record<string, unknown> } | null;
  onPendingSavedViewApplied?: () => void;
};

type DropdownKey = 'date' | 'dateField' | 'status' | 'lostReason' | 'otherReason' | 'city' | 'priority' | 'quick' | null;

/** Match lead detail "Select status" — one Fresh, one Follow-up. */
const DEFAULT_STATUS_FILTERS = mergeCrmStatusFilters([]);

const LOST_REASON_FILTERS = [
  { id: '', label: 'All lost reasons' },
  { id: 'Not Interested', label: 'Not Interested' },
  { id: 'Unqualified Lead', label: 'Unqualified Lead' },
  { id: 'No-Response to Calls', label: 'No-Response to Calls' },
  { id: 'Already Service Done', label: 'Already Service Done' },
  { id: 'Under Warranty', label: 'Under Warranty' },
  { id: 'Looking For Authorised Service Center', label: 'Looking For Authorised Service Center' },
  { id: 'Other Reasons', label: 'Other Reasons' },
];

/** UI badge only — keep full "Lost · reason" in meta for filters/history. */
function shortLeadStatusLabel(label: string): string {
  const s = String(label || '').trim();
  if (/^lost\b/i.test(s) || /^lost\s*[·•\-:|]/i.test(s)) return 'Lost';
  if (/^callback\b/i.test(s)) return 'Follow-up';
  const beforeDot = s.split(/\s*[·•|]\s*/)[0]?.trim();
  if (beforeDot && /^lost\b/i.test(beforeDot)) return 'Lost';
  return s;
}

function leadDisplayStatus(lead: any): string {
  if (lead && Boolean(lead.is_incomplete)) {
    const result = String(lead?.coupon_meta?.last_call_result || '').toUpperCase();
    const mapResultEarly: Record<string, string> = {
      INTERESTED: 'Interested',
      WILL_VISIT: 'He will visit',
      CALLBACK: 'Follow-up',
      BOOKING_CONFIRMED: 'Booking confirmed',
      IN_SERVICE: 'In Service',
      SERVICE_DONE: 'Service Done',
      LOST: 'Lost',
      FRESH: 'Fresh',
      RINGING: 'Ringing',
    };
    if (result && mapResultEarly[result] && result !== 'FRESH') return mapResultEarly[result];
    return 'Fresh';
  }
  const label = String(lead?.coupon_meta?.last_call_label || '').trim();
  // Keep "Web OTP Verified" / "Mob OTP Verified" as-is (don't shorten)
  if (label && /otp verified/i.test(label)) return label;
  if (label) return shortLeadStatusLabel(label);
  const result = String(lead?.coupon_meta?.last_call_result || '').toUpperCase();
  const mapResult: Record<string, string> = {
    FRESH: 'Fresh',
    INTERESTED: 'Interested',
    WILL_VISIT: 'He will visit',
    CALLBACK: 'Follow-up',
    BOOKING_CONFIRMED: 'Booking confirmed',
    IN_SERVICE: 'In Service',
    SERVICE_DONE: 'Service Done',
    LOST: 'Lost',
    RINGING: 'Ringing',
    OTP_VERIFIED: 'OTP Verified',
  };
  if (result && mapResult[result]) return mapResult[result];
  const hist = Array.isArray(lead?.coupon_meta?.profile_history)
    ? lead.coupon_meta.profile_history
    : [];
  for (const entry of hist) {
    const s = String(entry?.status || '').toUpperCase();
    if (s && mapResult[s]) return mapResult[s];
  }
  const status = String(lead?.status || '').toUpperCase();
  const mapStatus: Record<string, string> = {
    NEW: 'Fresh',
    VALIDATED: 'Booking confirmed',
    IN_PROGRESS: 'In Service',
    COMPLETED: 'Service Done',
    REJECTED: 'Lost',
    CONTACTED: 'Contacted',
    ASSIGNED: 'Assigned',
    ACCEPTED: 'Accepted',
  };
  return shortLeadStatusLabel(mapStatus[status] || status.replace(/_/g, ' ') || 'Fresh');
}

const ASSIGNEE_COLORS = [
  '#7C3AED',
  '#DB2777',
  '#059669',
  '#D97706',
  '#2563EB',
  '#DC2626',
  '#0891B2',
  '#4F46E5',
  '#CA8A04',
  '#0D9488',
];

function colorForAssignee(seed: string): string {
  const s = String(seed || '').trim() || '?';
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return ASSIGNEE_COLORS[h % ASSIGNEE_COLORS.length];
}

function assigneeInitials(name: string): string {
  const n = String(name || '').trim();
  if (!n) return '?';
  const parts = n.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}


export default function CrmQueueTab({
  initialFilter = 'all',
  initialQuery = '',
  onOpenLead,
  onEditLead,
  onFilterChange,
  datePreset: datePresetProp,
  customStart: customStartProp,
  customEnd: customEndProp,
  onDatePresetChange,
  onCustomStartChange,
  onCustomEndChange,
  managerOps = false,
  onOpenMenu,
  onAddLead,
  pendingSavedView,
  onPendingSavedViewApplied,
}: Props) {
  const insets = useSafeAreaInsets();
  const [leads, setLeads] = useState<any[]>([]);
  const [totalLeads, setTotalLeads] = useState(0);
  const [scopeTotal, setScopeTotal] = useState(0);
  const [notCalled, setNotCalled] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [q, setQ] = useState(initialQuery);
  /** Debounced search text (matches web ~350ms) — drives API loads */
  const [appliedQ, setAppliedQ] = useState(initialQuery);
  const [filter, setFilter] = useState(initialFilter);
  useEffect(() => {
    const next = String(initialQuery || '');
    setQ(next);
    setAppliedQ(next);
  }, [initialQuery]);
  const [statusFilters, setStatusFilters] = useState(DEFAULT_STATUS_FILTERS);
  const [crmStatusChoices, setCrmStatusChoices] = useState<Array<{ id: string; label: string }>>([
    { id: 'FRESH', label: 'Fresh' },
    { id: 'INTERESTED', label: 'Interested' },
    { id: 'WILL_VISIT', label: 'He will visit' },
    { id: 'CALLBACK', label: 'Follow-up' },
    { id: 'BOOKING_CONFIRMED', label: 'Booking confirmed' },
    { id: 'IN_SERVICE', label: 'In Service' },
    { id: 'RINGING', label: 'Ringing' },
    { id: 'SERVICE_DONE', label: 'Service Done' },
    { id: 'LOST', label: 'Lost' },
    { id: 'OTHER', label: 'Other' },
  ]);
  const [statusLead, setStatusLead] = useState<any>(null);
  const [pickingLost, setPickingLost] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);
  const [lostReason, setLostReason] = useState('');
  const [otherReason, setOtherReason] = useState('');
  const [otherReasonOptions, setOtherReasonOptions] = useState<string[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [city, setCity] = useState('');
  const [priority, setPriority] = useState('');
  const [dateField, setDateField] = useState<'created' | 'modified'>('created');
  const [advIncomplete, setAdvIncomplete] = useState(false);
  const [advFollowUp, setAdvFollowUp] = useState(false);
  const [advHasVehicle, setAdvHasVehicle] = useState(false);
  const [advHasRecording, setAdvHasRecording] = useState(false);
  const [advHasCoupon, setAdvHasCoupon] = useState(false);
  const [datePresetLocal, setDatePresetLocal] = useState<CrmDatePreset>('last_7_days');
  const [customStartLocal, setCustomStartLocal] = useState(istYmd());
  const [customEndLocal, setCustomEndLocal] = useState(istYmd());
  const [cities, setCities] = useState<string[]>([]);
  const [openDropdown, setOpenDropdown] = useState<DropdownKey>(null);
  const [shareLead, setShareLead] = useState<any>(null);
  const [peers, setPeers] = useState<any[]>([]);
  const [sharing, setSharing] = useState(false);
  const [localPrefsReady, setLocalPrefsReady] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [telecallers, setTelecallers] = useState<Array<{ id: string; full_name: string | null }>>(
    [],
  );
  const [bulkTcId, setBulkTcId] = useState('');
  const [bulkCrmStatus, setBulkCrmStatus] = useState('');
  const [crmStatuses, setCrmStatuses] = useState<Array<{ code: string; name: string }>>([]);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkWaOpen, setBulkWaOpen] = useState(false);
  const [bulkWaText, setBulkWaText] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'chart'>('list');
  const [viewName, setViewName] = useState('');
  const [savingView, setSavingView] = useState(false);
  const leadShareTemplateRef = useRef(DEFAULT_LEADSHARE_TEMPLATE);

  const datePreset = datePresetProp ?? datePresetLocal;
  const customStart = customStartProp ?? customStartLocal;
  const customEnd = customEndProp ?? customEndLocal;
  const setDatePreset = onDatePresetChange || setDatePresetLocal;
  const setCustomStart = onCustomStartChange || setCustomStartLocal;
  const setCustomEnd = onCustomEndChange || setCustomEndLocal;

  const dateRange = resolveCrmDateRange(datePreset, customStart, customEnd);
  const pickedStatuses = useMemo(() => splitCrmStatusFilter(filter), [filter]);
  const statusLabel = useMemo(() => {
    if (!pickedStatuses.length) {
      return statusFilters.find((c) => c.id === 'all')?.label || 'Lead Status';
    }
    if (pickedStatuses.length === 1) {
      return statusFilters.find((c) => c.id === pickedStatuses[0])?.label || 'Lead Status';
    }
    return `${pickedStatuses.length} statuses`;
  }, [pickedStatuses, statusFilters]);
  const lostReasonLabel =
    LOST_REASON_FILTERS.find((c) => c.id === lostReason)?.label || 'All lost reasons';
  const otherReasonLabel = otherReason.trim() || 'All other reasons';
  const dateLabel = CRM_DATE_PRESETS.find((p) => p.value === datePreset)?.label || dateRange.label;

  const currentViewFilters = {
    kind: 'crm_leads' as const,
    v: 1 as const,
    filter,
    lostReason,
    otherReason,
    city,
    priority,
    q: appliedQ,
    datePreset,
    dateField,
    customStart,
    customEnd,
    advIncomplete,
    advFollowUp,
    advHasVehicle,
    advHasRecording,
    advHasCoupon,
  };

  useEffect(() => {
    if (!pendingSavedView?.filters) return;
    applySavedView(pendingSavedView.filters);
    onPendingSavedViewApplied?.();
  }, [pendingSavedView?.token]);

  const saveCurrentView = async () => {
    const label = viewName.trim();
    if (!label) {
      Alert.alert('View name', 'View ka naam likho');
      return;
    }
    setSavingView(true);
    try {
      await apiFetch('/api/lead-manager/saved-views', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: label, filters: currentViewFilters }),
      });
      emitCrmViewsChanged();
      Alert.alert('Saved', 'Filter view save ho gaya — menu → Leads → Filters ke neeche');
    } catch (e: any) {
      Alert.alert('Save failed', String(e?.message || 'Could not save view'));
    } finally {
      setSavingView(false);
    }
  };

  const applySavedView = (filters: any) => {
    let status = String(filters?.filter || 'all');
    if (status === 'FRESH' || status === 'NEW') status = 'new';
    if (status === 'CALLBACK') status = 'callback';
    const picked = splitCrmStatusFilter(status);
    const lost = picked.includes('lost') ? String(filters?.lostReason || '') : '';
    const other = picked.includes('other') ? String(filters?.otherReason || '') : '';
    const preset = (filters?.datePreset || 'all_time') as CrmDatePreset;
    const field = filters?.dateField === 'modified' ? 'modified' : 'created';
    setFilter(status);
    onFilterChange?.(status);
    setLostReason(lost);
    setOtherReason(other);
    setCity(String(filters?.city || ''));
    setPriority(String(filters?.priority || ''));
    setQ(String(filters?.q || ''));
    setAppliedQ(String(filters?.q || ''));
    setDateField(field);
    setDatePreset(preset);
    setCustomStart(String(filters?.customStart || ''));
    setCustomEnd(String(filters?.customEnd || ''));
    setAdvIncomplete(Boolean(filters?.advIncomplete));
    setAdvFollowUp(Boolean(filters?.advFollowUp));
    setAdvHasVehicle(Boolean(filters?.advHasVehicle));
    setAdvHasRecording(Boolean(filters?.advHasRecording));
    setAdvHasCoupon(Boolean(filters?.advHasCoupon));
    persistLocalFilters({
      statusFilter: status,
      lostReason: lost,
      otherReason: other,
      city: String(filters?.city || ''),
      priority: String(filters?.priority || ''),
      q: String(filters?.q || ''),
      dateField: field,
      advIncomplete: Boolean(filters?.advIncomplete),
      advFollowUp: Boolean(filters?.advFollowUp),
      advHasVehicle: Boolean(filters?.advHasVehicle),
      advHasRecording: Boolean(filters?.advHasRecording),
      advHasCoupon: Boolean(filters?.advHasCoupon),
    });
    closeFilters();
    setLoading(true);
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<any>('/api/lead-manager/statuses');
        const rows = Array.isArray(data?.statuses) ? data.statuses : [];
        if (cancelled || !rows.length) return;
        setStatusFilters(mergeCrmStatusFilters(rows));
        const builtin = new Set([
          'FRESH',
          'INTERESTED',
          'WILL_VISIT',
          'CALLBACK',
          'BOOKING_CONFIRMED',
          'IN_SERVICE',
          'RINGING',
          'SERVICE_DONE',
          'LOST',
          'OTHER',
        ]);
        const extra = rows
          .filter((row: any) => row?.is_active !== false)
          .map((row: any) => ({
            id: String(row.code || '').trim().toUpperCase(),
            label: String(row.name || '').trim(),
          }))
          .filter((row: { id: string; label: string }) => row.id && row.label && !builtin.has(row.id));
        const reasons = (Array.isArray(data?.other_reasons) ? data.other_reasons : [])
          .map((row: any) => String(row?.name || '').trim())
          .filter(Boolean);
        setOtherReasonOptions(reasons);
        setCrmStatusChoices([
          { id: 'FRESH', label: 'Fresh' },
          { id: 'INTERESTED', label: 'Interested' },
          { id: 'WILL_VISIT', label: 'He will visit' },
          { id: 'CALLBACK', label: 'Follow-up' },
          { id: 'BOOKING_CONFIRMED', label: 'Booking confirmed' },
          { id: 'IN_SERVICE', label: 'In Service' },
          { id: 'RINGING', label: 'Ringing' },
          { id: 'SERVICE_DONE', label: 'Service Done' },
          { id: 'LOST', label: 'Lost' },
          { id: 'OTHER', label: 'Other' },
          ...extra,
        ]);
      } catch {
        /* keep defaults */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const prefs = await loadTelecallerCrmFilterPrefs();
      if (cancelled) return;
      const nextQ = prefs.q || '';
      setQ(nextQ);
      setAppliedQ(nextQ.trim());
      setCity(prefs.city || '');
      setPriority(prefs.priority || '');
      setDateField(prefs.dateField === 'modified' ? 'modified' : 'created');
      setLostReason(prefs.lostReason || '');
      setOtherReason(prefs.otherReason || '');
      setAdvIncomplete(Boolean(prefs.advIncomplete));
      setAdvFollowUp(Boolean(prefs.advFollowUp));
      setAdvHasVehicle(Boolean(prefs.advHasVehicle));
      setAdvHasRecording(Boolean(prefs.advHasRecording));
      setAdvHasCoupon(Boolean(prefs.advHasCoupon));
      setLocalPrefsReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const { data } = await supabase
          .from('cities')
          .select('name')
          .eq('is_active', true)
          .order('name');
        const names = Array.from(
          new Set((data || []).map((c: any) => String(c.name || '').trim()).filter(Boolean)),
        );
        setCities(names);
      } catch {
        setCities([]);
      }
    })();
  }, []);

  useEffect(() => {
    if (!managerOps) return;
    (async () => {
      try {
        const { data } = await supabase
          .from('users_login')
          .select('id, full_name, roles!role_id!inner(role_code)')
          .eq('is_active', true)
          .eq('roles.role_code', 'TELECALLER')
          .order('full_name');
        setTelecallers(
          (data || []).map((t: any) => ({
            id: String(t.id),
            full_name: t.full_name ? String(t.full_name) : null,
          })),
        );
      } catch {
        setTelecallers([]);
      }
    })();
  }, [managerOps]);

  useEffect(() => {
    if (!managerOps) return;
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<any>('/api/lead-manager/statuses');
        if (cancelled) return;
        const rows = Array.isArray(data?.statuses) ? data.statuses : [];
        setCrmStatuses(
          rows
            .filter((r: any) => r?.is_active !== false && String(r?.code || '').trim())
            .map((r: any) => ({
              code: String(r.code).toUpperCase(),
              name: String(r.name || r.code),
            })),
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
  }, [managerOps]);

  const toggleSelect = (id: string) => {
    if (!managerOps) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runBulkAssign = async (clear = false) => {
    if (!managerOps || selectedIds.size === 0) return;
    if (!clear && !bulkTcId && !bulkCrmStatus) {
      Alert.alert('Pick lead status and/or telecaller');
      return;
    }
    setBulkBusy(true);
    try {
      const data = await apiFetch<any>('/api/lead-manager/bulk-assign-telecaller', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lead_ids: Array.from(selectedIds),
          telecaller_id: clear ? undefined : bulkTcId || undefined,
          clear,
          crm_status: bulkCrmStatus || undefined,
        }),
      });
      Alert.alert('Done', data?.message || 'Updated');
      setSelectedIds(new Set());
      setBulkCrmStatus('');
      setBulkEditOpen(false);
      setRefreshing(true);
      await load();
    } catch (e: any) {
      Alert.alert('Failed', e?.message || 'Bulk assign failed');
    } finally {
      setBulkBusy(false);
    }
  };

  const runBulkWa = async () => {
    if (!managerOps || selectedIds.size === 0) return;
    if (!bulkWaText.trim()) {
      Alert.alert('Enter message');
      return;
    }
    setBulkBusy(true);
    try {
      const data = await apiFetch<any>('/api/lead-manager/bulk-whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lead_ids: Array.from(selectedIds),
          message_type: 'text',
          text: bulkWaText.trim(),
        }),
      });
      Alert.alert(
        'Bulk WhatsApp',
        `Sent ${data?.sent || 0} · DND ${data?.dnd_skipped || 0} · Failed ${data?.failed || 0}`,
      );
      setBulkWaOpen(false);
      setBulkWaText('');
    } catch (e: any) {
      Alert.alert('Failed', e?.message || 'Bulk WA failed');
    } finally {
      setBulkBusy(false);
    }
  };

  // Search-as-you-type (debounce) — same as web CRM leads
  useEffect(() => {
    if (!localPrefsReady) return;
    const handle = setTimeout(() => {
      const nextQ = q.trim();
      setAppliedQ((prev) => (prev === nextQ ? prev : nextQ));
      void saveTelecallerCrmFilterPrefs({ q: nextQ });
    }, 350);
    return () => clearTimeout(handle);
  }, [q, localPrefsReady]);

  const load = useCallback(async () => {
    if (isPartnerPreview()) {
      setLeads([]);
      setLoadError('');
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (!localPrefsReady) return;
    try {
      const range = resolveCrmDateRange(datePreset, customStart, customEnd);
      const params = new URLSearchParams({
        limit: viewMode === 'chart' ? '500' : '80',
      });
      if (viewMode === 'chart') params.set('for_chart', '1');
      if (appliedQ.trim()) params.set('q', appliedQ.trim());
      if (filter && filter !== 'all') {
        const apiFilter = filter
          .split(',')
          .map((part) => {
            const p = part.trim();
            if (!p || p === 'all') return '';
            if (p === 'FRESH' || p === 'NEW') return 'new';
            if (p === 'CALLBACK') return 'callback';
            return p.toLowerCase();
          })
          .filter(Boolean)
          .join(',');
        if (apiFilter) params.set('filter', apiFilter);
      }
      if (pickedStatuses.includes('lost') && lostReason.trim()) params.set('lost_reason', lostReason.trim());
      if (pickedStatuses.includes('other') && otherReason.trim()) params.set('other_reason', otherReason.trim());
      if (city.trim()) params.set('city', city.trim());
      if (priority.trim()) params.set('priority', priority.trim());
      if (dateField === 'modified') params.set('date_field', 'updated_at');
      if (advHasRecording) {
        params.set('has_recording', '1');
      } else if (!range.allTime) {
        params.set('from', range.start);
        params.set('to', range.end);
      }
      const data = await apiFetch<any>(`/api/telecaller/crm/leads?${params.toString()}`, {
        timeoutMs: 25000,
      });
      setLeads(Array.isArray(data?.leads) ? data.leads : []);
      setTotalLeads(Number(data?.total || 0));
      setScopeTotal(Number(data?.scope_total || data?.total || 0));
      setNotCalled(Number(data?.not_called || 0));
      setLoadError('');
    } catch (e) {
      const raw = e instanceof Error ? e.message : 'Could not load leads';
      console.error('queue load failed', e);
      setLoadError(
        /unauthorized|not authenticated/i.test(raw)
          ? 'Could not reach the server. Pull to refresh.'
          : raw,
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [
    localPrefsReady,
    filter,
    lostReason,
    otherReason,
    appliedQ,
    city,
    priority,
    dateField,
    datePreset,
    customStart,
    customEnd,
    viewMode,
    advHasRecording,
    pickedStatuses,
  ]);

  useEffect(() => {
    if (!localPrefsReady) return;
    load();
  }, [load, localPrefsReady]);

  useEffect(() => {
    if (!localPrefsReady || viewMode === 'chart') return;
    const id = setInterval(() => {
      if (AppState.currentState === 'active') void load();
    }, CRM_LEADS_LIST_POLL_MS);
    return () => clearInterval(id);
  }, [load, localPrefsReady, viewMode]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && localPrefsReady) void load();
    });
    return () => sub.remove();
  }, [load, localPrefsReady]);

  useEffect(() => {
    if (!initialFilter) return;
    let next = initialFilter;
    if (next === 'FRESH' || next === 'NEW') next = 'new';
    if (next === 'CALLBACK') next = 'callback';
    setFilter(next);
    const picked = splitCrmStatusFilter(next);
    if (!picked.includes('lost')) setLostReason('');
    if (!picked.includes('other')) setOtherReason('');
  }, [initialFilter]);

  const persistLocalFilters = (partial: {
    q?: string;
    city?: string;
    priority?: string;
    dateField?: 'created' | 'modified';
    lostReason?: string;
    otherReason?: string;
    statusFilter?: string;
    advIncomplete?: boolean;
    advFollowUp?: boolean;
    advHasVehicle?: boolean;
    advHasRecording?: boolean;
    advHasCoupon?: boolean;
  }) => {
    void saveTelecallerCrmFilterPrefs(partial);
  };

  const applyStatusFilter = useCallback(
    (next: string) => {
      const picked = splitCrmStatusFilter(next);
      setFilter(next);
      onFilterChange?.(next);
      if (!picked.includes('lost')) setLostReason('');
      if (!picked.includes('other')) setOtherReason('');
      persistLocalFilters({
        statusFilter: next,
        lostReason: picked.includes('lost') ? lostReason : '',
        otherReason: picked.includes('other') ? otherReason : '',
      });
    },
    [lostReason, otherReason, onFilterChange],
  );

  const displayedLeads = useMemo(() => {
    return leads.filter((lead) => {
      if (filter && filter !== 'all' && !leadMatchesCrmQueueFilter(lead, filter)) return false;
      if (advIncomplete && !lead.is_incomplete) return false;
      if (advFollowUp) {
        if (crmLeadClosedForFollowUp(lead)) return false;
        if (!lead.follow_up_required && !lead.next_follow_up_at && !lead.reminder?.at) {
          return false;
        }
      }
      if (advHasVehicle) {
        const reg = sanitizeVehicleNumberInput(lead.vehicle_number);
        if (!reg) return false;
      }
      if (advHasCoupon) {
        const code = String(lead.coupon_code || lead.coupon_meta?.coupon_code || '').trim();
        if (!code) return false;
      }
      return true;
    });
  }, [leads, filter, advIncomplete, advFollowUp, advHasVehicle, advHasCoupon, advHasRecording]);

  const statusChartData = useMemo(() => {
    const counts = new Map<string, number>();
    const order = [
      'Fresh',
      'Interested',
      'He will visit',
      'Follow-up',
      'Booking confirmed',
      'In Service',
      'Service Done',
      'Lost',
    ];
    for (const key of order) counts.set(key, 0);
    for (const lead of displayedLeads) {
      const label = leadDisplayStatus(lead) || 'Fresh';
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    const known = new Set(order);
    const extras = [...counts.keys()].filter((k) => !known.has(k)).sort();
    return [...order, ...extras].map((label) => {
      const tint = leadStatusKpiColors(label);
      return {
        label,
        fullLabel: label,
        value: counts.get(label) || 0,
        color: statusAccentColor(tint),
      };
    });
  }, [displayedLeads]);

  const cityChartData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const lead of displayedLeads) {
      const cityName = String(lead.city || '').trim() || 'Unknown';
      counts.set(cityName, (counts.get(cityName) || 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([label, value], i) => ({
        label,
        fullLabel: label,
        value,
        color: ASSIGNEE_COLORS[i % ASSIGNEE_COLORS.length],
      }));
  }, [displayedLeads]);

  useEffect(() => {
    void apiFetch<{ template?: string }>('/api/telecaller/crm/leadshare-template')
      .then((data) => {
        const t = String(data?.template || '').trim();
        if (t) leadShareTemplateRef.current = t;
      })
      .catch(() => undefined);
  }, []);

  const copyLeadShare = async (lead: any) => {
    try {
      const text = buildLeadShareClipboardText(lead, null, leadShareTemplateRef.current);
      await Clipboard.setStringAsync(text);
      Alert.alert('Copied', 'Leadshare text copied — paste in WhatsApp group');
    } catch {
      Alert.alert('Copy failed', 'Try again');
    }
  };

  const openShare = async (lead: any) => {
    setShareLead(lead);
    try {
      const data = await apiFetch<any>('/api/telecaller/crm/transfer?peers=1');
      setPeers(Array.isArray(data?.peers) ? data.peers : []);
    } catch {
      setPeers([]);
    }
  };

  const doTransfer = async (toId: string) => {
    if (!shareLead) return;
    setSharing(true);
    try {
      await apiFetch('/api/telecaller/crm/transfer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lead_id: shareLead.id,
          to_telecaller_id: toId,
          transfer_type: 'TRANSFER',
          reason: 'Transferred from MyFNG',
        }),
      });
      Alert.alert('Done', 'Lead transferred');
      setShareLead(null);
      load();
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Failed');
    } finally {
      setSharing(false);
    }
  };

  const cityOptions = useMemo(
    () => [{ value: '', label: 'All cities' }, ...cities.map((c) => ({ value: c, label: c }))],
    [cities],
  );

  const closeFilters = () => {
    setShowFilters(false);
    setOpenDropdown(null);
  };

  const renderSelect = (
    key: Exclude<DropdownKey, 'date' | null>,
    label: string,
    value: string,
    options: Array<{ value: string; label: string }>,
    onSelect: (v: string) => void,
  ) => {
    const selected = options.find((o) => o.value === value)?.label || options[0]?.label || 'Select';
    const open = openDropdown === key;
    return (
      <View style={styles.selectWrap}>
        <Text style={styles.filterLabel}>{label}</Text>
        <TouchableOpacity
          style={styles.selectBtn}
          onPress={() => setOpenDropdown(open ? null : key)}
          activeOpacity={0.85}
        >
          <Text style={styles.selectBtnText} numberOfLines={1}>{selected}</Text>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={COLORS.textSecondary} />
        </TouchableOpacity>
        {open ? (
          <View style={styles.selectMenu}>
            <ScrollView style={{ maxHeight: 180 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
              {options.map((opt) => (
                <TouchableOpacity
                  key={`${key}-${opt.value || 'all'}`}
                  style={[styles.selectItem, value === opt.value && styles.selectItemActive]}
                  onPress={() => {
                    onSelect(opt.value);
                    setOpenDropdown(null);
                  }}
                >
                  <Text style={[styles.selectItemText, value === opt.value && styles.selectItemTextActive]}>
                    {opt.label}
                  </Text>
                  {value === opt.value ? (
                    <Ionicons name="checkmark" size={16} color={COLORS.primary} />
                  ) : null}
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        ) : null}
      </View>
    );
  };

  const renderMultiStatusSelect = (opts?: { fullWidth?: boolean }) => {
    const options = statusFilters.filter((c) => c.id !== 'all');
    const picked = pickedStatuses;
    const summary =
      picked.length === 0
        ? statusFilters.find((c) => c.id === 'all')?.label || 'All statuses'
        : picked.length === 1
          ? statusFilters.find((c) => c.id === picked[0])?.label || picked[0]
          : `${picked.length} selected`;
    const open = openDropdown === 'status';
    const toggle = (id: string) => {
      const nextIds = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
      applyStatusFilter(nextIds.length ? nextIds.join(',') : 'all');
    };
    return (
      <View style={[styles.selectWrap, opts?.fullWidth && { flex: 1 }]}>
        <Text style={styles.filterLabel}>Lead status</Text>
        <TouchableOpacity
          style={styles.selectBtn}
          onPress={() => setOpenDropdown(open ? null : 'status')}
          activeOpacity={0.85}
        >
          <Text style={styles.selectBtnText} numberOfLines={1}>
            {summary}
          </Text>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={COLORS.textSecondary} />
        </TouchableOpacity>
        {open ? (
          <View style={styles.selectMenu}>
            <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
              <TouchableOpacity
                style={[styles.selectItem, picked.length === 0 && styles.selectItemActive]}
                onPress={() => applyStatusFilter('all')}
              >
                <Text style={[styles.selectItemText, picked.length === 0 && styles.selectItemTextActive]}>
                  {statusFilters.find((c) => c.id === 'all')?.label || 'All statuses'}
                </Text>
                {picked.length === 0 ? <Ionicons name="checkmark" size={16} color={COLORS.primary} /> : null}
              </TouchableOpacity>
              {options.map((opt) => {
                const active = picked.includes(opt.id);
                return (
                  <TouchableOpacity
                    key={`status-${opt.id}`}
                    style={[styles.selectItem, active && styles.selectItemActive]}
                    onPress={() => toggle(opt.id)}
                  >
                    <Text style={[styles.selectItemText, active && styles.selectItemTextActive]}>{opt.label}</Text>
                    {active ? <Ionicons name="checkmark" size={16} color={COLORS.primary} /> : null}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        ) : null}
      </View>
    );
  };

  const applyQueueStatus = async (
    lead: any,
    statusId: string,
    label: string,
    lostReason: string | null,
  ) => {
    if (!lead?.id) return;
    const shown =
      statusId === 'LOST' && lostReason ? `Lost · ${lostReason}` : label;
    setStatusSaving(true);
    try {
      const data = await apiFetch<any>(`/api/telecaller/leads/${lead.id}/heal-disposition`, {
        method: 'POST',
        body: JSON.stringify({
          force: true,
          last_call_result: statusId,
          last_call_label: shown,
          last_lost_reason: lostReason,
          last_call_status: statusId === 'RINGING' ? 'NO_ANSWER' : 'ANSWERED',
        }),
      });
      if (data?.error) throw new Error(data.error);
      setLeads((prev) =>
        prev.map((row) =>
          String(row.id) === String(lead.id)
            ? {
                ...row,
                coupon_meta: {
                  ...(row.coupon_meta || {}),
                  last_call_result: statusId,
                  last_call_label: shown,
                  last_lost_reason: lostReason,
                },
              }
            : row,
        ),
      );
      setStatusLead(null);
    } catch (err: any) {
      Alert.alert('Lead status', err?.message || 'Status update failed');
    } finally {
      setStatusSaving(false);
    }
  };

  const assignedCount = scopeTotal > 0 ? scopeTotal : totalLeads;
  const shownCount = Math.min(leads.length, totalLeads || leads.length);
  const sortLabel = dateField === 'modified' ? 'Recently updated' : 'Newest first';

  return (
    <View style={styles.container}>
      <View style={styles.leadHero}>
        <Text style={styles.leadHeroTitle}>Leads</Text>
        <View style={styles.leadHeroMeta}>
          <Text style={styles.leadHeroSub} numberOfLines={2}>
            {assignedCount.toLocaleString('en-IN')} {managerOps ? 'leads' : 'assigned to you'} · {dateLabel}
          </Text>
          {appliedQ.trim() ? null : (
          <View style={styles.notCalledPill}>
            <Text style={styles.notCalledText}>
              {notCalled.toLocaleString('en-IN')} not called
            </Text>
          </View>
          )}
        </View>
      </View>

      <View style={styles.leadSearchWrap}>
        <View style={styles.searchBox}>
          <Ionicons name="search" size={18} color="#64748B" />
          <TextInput
            style={styles.search}
            placeholder="Search name, mobile, car model..."
            value={q}
            onChangeText={setQ}
            onSubmitEditing={() => {
              const nextQ = q.trim();
              setAppliedQ(nextQ);
              persistLocalFilters({ q: nextQ });
            }}
            placeholderTextColor="#94A3B8"
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            blurOnSubmit={false}
          />
          {q.length > 0 ? (
            <TouchableOpacity
              onPress={() => {
                setQ('');
                setAppliedQ('');
                persistLocalFilters({ q: '' });
              }}
              style={styles.searchClearBtn}
              accessibilityLabel="Clear search"
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="close-circle" size={18} color="#94A3B8" />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      <View style={styles.leadListMeta}>
        <Text style={styles.showingText}>
          Showing {shownCount.toLocaleString('en-IN')} of {(totalLeads || shownCount).toLocaleString('en-IN')}
        </Text>
        <View style={styles.leadMetaActions}>
          {managerOps ? (
            <View style={styles.viewToggle}>
              <TouchableOpacity
                style={[styles.viewToggleBtn, viewMode === 'list' && styles.viewToggleBtnOn]}
                onPress={() => setViewMode('list')}
                accessibilityLabel="List view"
              >
                <Ionicons name="list" size={16} color={viewMode === 'list' ? '#fff' : COLORS.primary} />
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.viewToggleBtn, viewMode === 'chart' && styles.viewToggleBtnOn]}
                onPress={() => setViewMode('chart')}
                accessibilityLabel="Chart view"
              >
                <Ionicons name="bar-chart" size={16} color={viewMode === 'chart' ? '#fff' : COLORS.primary} />
              </TouchableOpacity>
            </View>
          ) : null}
          <TouchableOpacity
            style={styles.sortChip}
            onPress={() => setShowFilters(true)}
            accessibilityLabel="Filters"
          >
            <Ionicons name="options-outline" size={16} color="#0F172A" />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.sortChip}
            onPress={() => {
              const next = dateField === 'modified' ? 'created' : 'modified';
              setDateField(next);
              persistLocalFilters({ dateField: next });
            }}
            accessibilityLabel={sortLabel}
          >
            <Ionicons name="swap-vertical" size={14} color="#0F172A" />
            <Text style={styles.sortChipText}>{sortLabel}</Text>
          </TouchableOpacity>
        </View>
      </View>

      {openDropdown ? (
        <Pressable
          style={styles.dropdownBackdrop}
          onPress={() => setOpenDropdown(null)}
        />
      ) : null}

      {managerOps ? (
      <View style={styles.filterSection} pointerEvents="box-none">
        <View style={styles.filterRow} pointerEvents="box-none">
          <View
            style={[
              styles.dateDropdownWrap,
              styles.filterHalf,
              openDropdown === 'status' && styles.dropdownOpen,
            ]}
          >
            <TouchableOpacity
              style={styles.dateDropdownBtn}
              onPress={() => setOpenDropdown(openDropdown === 'status' ? null : 'status')}
              activeOpacity={0.85}
            >
              <Ionicons name="funnel-outline" size={16} color={COLORS.primary} />
              {managerOps ? (
                <Text style={styles.dateDropdownText} numberOfLines={1}>
                  {statusLabel}
                </Text>
              ) : (
                <View style={styles.filterBtnSpacer} />
              )}
              <Ionicons
                name={openDropdown === 'status' ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={COLORS.textSecondary}
              />
            </TouchableOpacity>
            {openDropdown === 'status' ? (
              <View style={styles.dateMenu}>
                <ScrollView
                  style={styles.dateMenuScroll}
                  nestedScrollEnabled
                  keyboardShouldPersistTaps="handled"
                >
                  <TouchableOpacity
                    style={[styles.selectItem, pickedStatuses.length === 0 && styles.selectItemActive]}
                    onPress={() => {
                      applyStatusFilter('all');
                      setOpenDropdown(null);
                    }}
                  >
                    <Text
                      style={[
                        styles.selectItemText,
                        pickedStatuses.length === 0 && styles.selectItemTextActive,
                      ]}
                    >
                      {statusFilters.find((c) => c.id === 'all')?.label || 'All statuses'}
                    </Text>
                    {pickedStatuses.length === 0 ? (
                      <Ionicons name="checkmark" size={16} color={COLORS.primary} />
                    ) : null}
                  </TouchableOpacity>
                  {statusFilters
                    .filter((c) => c.id !== 'all')
                    .map((c) => {
                      const active = pickedStatuses.includes(c.id);
                      return (
                        <TouchableOpacity
                          key={c.id}
                          style={[styles.selectItem, active && styles.selectItemActive]}
                          onPress={() => {
                            const nextIds = active
                              ? pickedStatuses.filter((x) => x !== c.id)
                              : [...pickedStatuses, c.id];
                            applyStatusFilter(nextIds.length ? nextIds.join(',') : 'all');
                          }}
                        >
                          <Text style={[styles.selectItemText, active && styles.selectItemTextActive]}>
                            {c.label}
                          </Text>
                          {active ? <Ionicons name="checkmark" size={16} color={COLORS.primary} /> : null}
                        </TouchableOpacity>
                      );
                    })}
                </ScrollView>
              </View>
            ) : null}
          </View>

          <View
            style={[
              styles.dateDropdownWrap,
              styles.filterHalf,
              openDropdown === 'date' && styles.dropdownOpen,
            ]}
          >
            <TouchableOpacity
              style={[styles.dateDropdownBtn, styles.dateRangeBtnBlue]}
              onPress={() => setOpenDropdown(openDropdown === 'date' ? null : 'date')}
              activeOpacity={0.85}
            >
              <Ionicons name="calendar-outline" size={16} color="#fff" />
              <Text style={[styles.dateDropdownText, styles.dateRangeTextBlue]} numberOfLines={1}>
                {datePreset === 'custom' ? dateRange.label : dateLabel}
              </Text>
              <Ionicons
                name={openDropdown === 'date' ? 'chevron-up' : 'chevron-down'}
                size={16}
                color="#fff"
              />
            </TouchableOpacity>
            {openDropdown === 'date' ? (
              <View style={styles.dateMenu}>
                {CRM_DATE_PRESETS.map((p) => (
                  <TouchableOpacity
                    key={p.value}
                    style={[styles.selectItem, datePreset === p.value && styles.selectItemActive]}
                    onPress={() => {
                      setDatePreset(p.value);
                      setOpenDropdown(null);
                      if (p.value === 'custom') setShowFilters(true);
                    }}
                  >
                    <Text
                      style={[
                        styles.selectItemText,
                        datePreset === p.value && styles.selectItemTextActive,
                      ]}
                    >
                      {p.label}
                    </Text>
                    {datePreset === p.value ? (
                      <Ionicons name="checkmark" size={16} color={COLORS.primary} />
                    ) : null}
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
          </View>
        </View>

        {pickedStatuses.includes('lost') ? (
          <View
            style={[
              styles.dateDropdownWrap,
              styles.lostReasonWrap,
              openDropdown === 'lostReason' && styles.dropdownOpen,
            ]}
          >
            <TouchableOpacity
              style={styles.dateDropdownBtn}
              onPress={() => setOpenDropdown(openDropdown === 'lostReason' ? null : 'lostReason')}
              activeOpacity={0.85}
            >
              <Ionicons name="alert-circle-outline" size={16} color="#DC2626" />
              <Text style={styles.dateDropdownText} numberOfLines={1}>
                {lostReasonLabel}
              </Text>
              <Ionicons
                name={openDropdown === 'lostReason' ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={COLORS.textSecondary}
              />
            </TouchableOpacity>
            {openDropdown === 'lostReason' ? (
              <View style={styles.dateMenu}>
                <ScrollView
                  style={styles.dateMenuScroll}
                  nestedScrollEnabled
                  keyboardShouldPersistTaps="handled"
                >
                  {LOST_REASON_FILTERS.map((c) => (
                    <TouchableOpacity
                      key={c.id || 'all-lost'}
                      style={[styles.selectItem, lostReason === c.id && styles.selectItemActive]}
                      onPress={() => {
                        setLostReason(c.id);
                        persistLocalFilters({ lostReason: c.id });
                        setOpenDropdown(null);
                      }}
                    >
                      <Text
                        style={[
                          styles.selectItemText,
                          lostReason === c.id && styles.selectItemTextActive,
                        ]}
                      >
                        {c.label}
                      </Text>
                      {lostReason === c.id ? (
                        <Ionicons name="checkmark" size={16} color={COLORS.primary} />
                      ) : null}
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>
            ) : null}
          </View>
        ) : null}

        {pickedStatuses.includes('other') ? (
          <View
            style={[
              styles.dateDropdownWrap,
              styles.lostReasonWrap,
              openDropdown === 'otherReason' && styles.dropdownOpen,
            ]}
          >
            <TouchableOpacity
              style={styles.dateDropdownBtn}
              onPress={() => setOpenDropdown(openDropdown === 'otherReason' ? null : 'otherReason')}
              activeOpacity={0.85}
            >
              <Ionicons name="ellipsis-horizontal-circle-outline" size={16} color="#7C3AED" />
              <Text style={styles.dateDropdownText} numberOfLines={1}>
                {otherReasonLabel}
              </Text>
              <Ionicons
                name={openDropdown === 'otherReason' ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={COLORS.textSecondary}
              />
            </TouchableOpacity>
            {openDropdown === 'otherReason' ? (
              <View style={styles.dateMenu}>
                <ScrollView
                  style={styles.dateMenuScroll}
                  nestedScrollEnabled
                  keyboardShouldPersistTaps="handled"
                >
                  {[{ id: '', label: 'All other reasons' }, ...otherReasonOptions.map((name) => ({ id: name, label: name }))].map((c) => (
                    <TouchableOpacity
                      key={c.id || 'all-other'}
                      style={[styles.selectItem, otherReason === c.id && styles.selectItemActive]}
                      onPress={() => {
                        setOtherReason(c.id);
                        persistLocalFilters({ otherReason: c.id });
                        setOpenDropdown(null);
                      }}
                    >
                      <Text
                        style={[
                          styles.selectItemText,
                          otherReason === c.id && styles.selectItemTextActive,
                        ]}
                      >
                        {c.label}
                      </Text>
                      {otherReason === c.id ? (
                        <Ionicons name="checkmark" size={16} color={COLORS.primary} />
                      ) : null}
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      ) : null}

      {loading && leads.length === 0 ? (
        <View style={{ marginTop: 36, alignItems: 'center' }}>
          <CarLoading size="compact" label="Loading leads..." />
        </View>
      ) : !loading && leads.length === 0 && loadError ? (
        <View style={{ marginTop: 36, alignItems: 'center', paddingHorizontal: 24, gap: 10 }}>
          <Text style={{ textAlign: 'center', color: COLORS.textSecondary, fontWeight: '600' }}>
            {loadError}
          </Text>
          <TouchableOpacity onPress={() => { setLoading(true); void load(); }}>
            <Text style={{ color: COLORS.primary, fontWeight: '800' }}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : managerOps && viewMode === 'chart' ? (
        <ScrollView
          contentContainerStyle={{ padding: SPACING.md, paddingBottom: 100, gap: 12 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                load();
              }}
            />
          }
          onScrollBeginDrag={() => {
            if (openDropdown) setOpenDropdown(null);
          }}
        >
          <View style={styles.chartSummary}>
            <Text style={styles.chartSummaryValue}>{displayedLeads.length}</Text>
            <Text style={styles.chartSummaryLabel}>Leads in current filters</Text>
            <TouchableOpacity onPress={() => setViewMode('list')} style={styles.chartBackBtn}>
              <Text style={styles.chartBackText}>View list</Text>
            </TouchableOpacity>
          </View>
          <SimpleBarChart title="By status" data={statusChartData} layout="horizontal" />
          {managerOps && cityChartData.length > 0 ? (
            <SimpleBarChart title="By city" data={cityChartData} layout="horizontal" />
          ) : null}
          {displayedLeads.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="bar-chart-outline" size={40} color={COLORS.gray[300]} />
              <Text style={styles.emptyText}>No leads for chart</Text>
            </View>
          ) : null}
        </ScrollView>
      ) : (
        <FlatList
          data={displayedLeads}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: SPACING.md, paddingTop: 4, paddingBottom: 100 }}
          style={styles.list}
          keyboardShouldPersistTaps="always"
          keyboardDismissMode="none"
          removeClippedSubviews={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
          ListHeaderComponent={
            managerOps && selectedIds.size > 0 ? (
              <View style={styles.bulkBar}>
                <View style={styles.bulkTopRow}>
                  <Text style={styles.bulkTitle}>{selectedIds.size} selected</Text>
                  <TouchableOpacity
                    onPress={() => {
                      const all = new Set(displayedLeads.map((l) => String(l.id)));
                      const allSelected =
                        displayedLeads.length > 0 &&
                        displayedLeads.every((l) => selectedIds.has(String(l.id)));
                      setSelectedIds(allSelected ? new Set() : all);
                    }}
                  >
                    <Text style={styles.bulkSelectAll}>
                      {displayedLeads.length > 0 &&
                      displayedLeads.every((l) => selectedIds.has(String(l.id)))
                        ? 'Clear all'
                        : 'Select all'}
                    </Text>
                  </TouchableOpacity>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  {telecallers.map((t) => (
                    <TouchableOpacity
                      key={t.id}
                      style={[styles.bulkChip, bulkTcId === t.id && styles.bulkChipOn]}
                      onPress={() => setBulkTcId(t.id)}
                    >
                      <Text style={[styles.bulkChipText, bulkTcId === t.id && styles.bulkChipTextOn]}>
                        {t.full_name || t.id.slice(0, 6)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
                <View style={styles.bulkActions}>
                  <TouchableOpacity
                    style={[styles.bulkBtn, styles.bulkBtnOutline]}
                    disabled={bulkBusy}
                    onPress={() => setBulkEditOpen(true)}
                  >
                    <Text style={styles.bulkBtnOutlineText}>Bulk edit</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.bulkBtn}
                    disabled={bulkBusy}
                    onPress={() => void runBulkAssign(false)}
                  >
                    <Text style={styles.bulkBtnText}>Assign</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.bulkBtn, styles.bulkBtnOutline]}
                    disabled={bulkBusy}
                    onPress={() => void runBulkAssign(true)}
                  >
                    <Text style={styles.bulkBtnOutlineText}>Unassign</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.bulkBtn, { backgroundColor: '#25D366' }]}
                    disabled={bulkBusy}
                    onPress={() => setBulkWaOpen(true)}
                  >
                    <Text style={styles.bulkBtnText}>Bulk WA</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setSelectedIds(new Set())}>
                    <Text style={styles.bulkClear}>Clear</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Ionicons name="file-tray-outline" size={40} color={COLORS.gray[300]} />
              <Text style={styles.emptyText}>No leads in this queue</Text>
            </View>
          }
          renderItem={({ item, index }) => {
            const statusLabel = leadDisplayStatus(item);
            const tint = leadStatusCardColors(
              item.is_incomplete
                ? { is_incomplete: true, display_status: statusLabel }
                : statusLabel,
            );
            const selected = selectedIds.has(String(item.id));
            const selectionMode = managerOps && selectedIds.size > 0;
            const assigneeName = String(
              item.assigned_telecaller?.full_name ||
                item.assigned_telecaller_name ||
                '',
            ).trim();
            const isFirst = index === 0;
            const isLast = index === displayedLeads.length - 1;
            const pendingBooking = isPendingBookingLead(item);
            return (
            <TouchableOpacity
              style={[
                styles.card,
                isFirst ? styles.cardFirst : null,
                isLast ? styles.cardLast : styles.cardDivider,
                pendingBooking ? styles.cardPendingBooking : null,
                selected ? { backgroundColor: '#EFF6FF' } : null,
              ]}
              activeOpacity={0.9}
              delayLongPress={350}
              onLongPress={() => {
                if (!managerOps) return;
                toggleSelect(String(item.id));
              }}
              onPress={() => {
                if (selectionMode) {
                  toggleSelect(String(item.id));
                  return;
                }
                onOpenLead(item.id);
              }}
            >
            <View style={styles.cardBody}>
              <View style={styles.cardCopy}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  {item.has_membership ? <Icon name="crown" size={14} color="#7E22CE" /> : null}
                  <Text style={[styles.name, { flex: 1 }]} numberOfLines={1}>
                    {titleCasePersonName(item.customer_name) || 'Unknown'}
                  </Text>
                </View>
                <Text style={styles.meta} numberOfLines={1}>
                  {item.customer_phone || '—'}
                  {managerOps && assigneeName ? `  ·  ${assigneeName}` : ''}
                </Text>
                {item.repeat_customer ? (
                  <Text style={styles.repeatLine} numberOfLines={2}>
                    Repeat Customer{item.repeat_remark ? ` · ${item.repeat_remark}` : ''}
                  </Text>
                ) : null}
                {(() => {
                  const coupon = item?.coupon_meta && typeof item.coupon_meta === 'object' ? item.coupon_meta : {};
                  const meta = item?.meta && typeof item.meta === 'object' ? item.meta : {};
                  const imported = meta.import_fields && typeof meta.import_fields === 'object' ? meta.import_fields : {};
                  const raw = String(coupon.service_done_at || meta.service_date || imported['Service Date'] || '').trim();
                  if (!raw) return null;
                  return (
                    <Text style={styles.meta} numberOfLines={1}>
                      Service done: {raw.slice(0, 10)}
                    </Text>
                  );
                })()}
                <TouchableOpacity
                  style={[styles.statusCornerInline, { backgroundColor: tint.badgeBg }]}
                  onPress={() => setStatusLead(item)}
                >
                  <Text style={[styles.statusText, { color: tint.badgeText }]} numberOfLines={1}>
                    {statusLabel}
                  </Text>
                </TouchableOpacity>
                {pendingBooking ? (
                  <View style={styles.pendingPill}>
                    <Text style={styles.pendingPillText} numberOfLines={1}>
                      {pendingBookingPill(item)}
                    </Text>
                  </View>
                ) : null}
              </View>
              <View style={styles.iconActions}>
                  <TouchableOpacity
                    style={[styles.iconAct, { backgroundColor: COLORS.primary }]}
                    onPress={() =>
                      void clickToCallCustomer({
                        customerPhone: item.customer_phone,
                        leadId: item.id,
                      })
                    }
                    accessibilityLabel="Call"
                  >
                    <Ionicons name="call" size={15} color="#fff" />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.iconAct}
                    onPress={() => onOpenLead(item.id)}
                    accessibilityLabel="Open"
                  >
                    <Ionicons name="open-outline" size={15} color={COLORS.primary} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.iconAct}
                    onPress={() => void copyLeadShare(item)}
                    accessibilityLabel="Copy lead for WhatsApp group"
                  >
                    <Ionicons name="copy-outline" size={15} color={COLORS.primary} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.iconAct}
                    onPress={() => openShare(item)}
                    accessibilityLabel="Transfer"
                  >
                    <Ionicons name="swap-horizontal-outline" size={15} color={COLORS.primary} />
                  </TouchableOpacity>
                </View>
            </View>
            </TouchableOpacity>
            );
          }}
        />
      )}

      {/* Advanced filters */}
      <Modal visible={showFilters} transparent animationType="slide" onRequestClose={closeFilters}>
        <View style={styles.overlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={closeFilters} />
          <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 20 }]}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Advanced Filters</Text>
              <TouchableOpacity style={styles.closeBtn} onPress={closeFilters} activeOpacity={0.85}>
                <Ionicons name="close" size={18} color="#fff" />
              </TouchableOpacity>
            </View>

            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <Text style={styles.filterLabel}>Filters</Text>
              <TextInput
                value={viewName}
                onChangeText={setViewName}
                placeholder="View name"
                placeholderTextColor={COLORS.textSecondary}
                style={[styles.selectBtn, { marginBottom: 8 }]}
              />
              <TouchableOpacity
                style={[styles.primary, savingView && { opacity: 0.6 }]}
                disabled={savingView}
                onPress={() => void saveCurrentView()}
              >
                <Text style={styles.primaryText}>{savingView ? 'Saving…' : 'Save this filter'}</Text>
              </TouchableOpacity>
              <Text style={[styles.filterLabel, { marginTop: 6, fontSize: 12, color: COLORS.textSecondary }]}>
                Saved views ab menu → Leads → Filters ke neeche dikhte hain
              </Text>
              <View style={{ height: 12 }} />
              <View style={styles.filterPair}>
                <View style={styles.filterHalf}>{renderMultiStatusSelect()}</View>
                <View style={styles.filterHalf}>
                  {renderSelect(
                    'dateField',
                    'Date type',
                    dateField,
                    [
                      { value: 'created', label: 'Created on' },
                      { value: 'modified', label: 'Modified' },
                    ],
                    (v) => {
                      const next = v === 'modified' ? 'modified' : 'created';
                      setDateField(next);
                      persistLocalFilters({ dateField: next });
                    },
                  )}
                </View>
              </View>
              {pickedStatuses.includes('lost')
                ? renderSelect(
                    'lostReason',
                    'Lost reason',
                    lostReason,
                    LOST_REASON_FILTERS.map((c) => ({ value: c.id, label: c.label })),
                    (v) => {
                      setLostReason(v);
                      persistLocalFilters({ lostReason: v });
                    },
                  )
                : null}
              {pickedStatuses.includes('other')
                ? renderSelect(
                    'otherReason',
                    'Other reason',
                    otherReason,
                    [
                      { value: '', label: 'All other reasons' },
                      ...otherReasonOptions.map((name) => ({ value: name, label: name })),
                    ],
                    (v) => {
                      setOtherReason(v);
                      persistLocalFilters({ otherReason: v });
                    },
                  )
                : null}

              <View style={styles.filterPair}>
                <View style={[styles.filterHalf, styles.selectWrap]}>
                  <Text style={styles.filterLabel}>Date range</Text>
                  <TouchableOpacity
                    style={styles.selectBtn}
                    onPress={() => setOpenDropdown(openDropdown === 'date' ? null : 'date')}
                  >
                    <Text style={styles.selectBtnText} numberOfLines={1}>
                      {datePreset === 'custom' ? dateRange.label : dateLabel}
                    </Text>
                    <Ionicons name="chevron-down" size={16} color={COLORS.textSecondary} />
                  </TouchableOpacity>
                  {openDropdown === 'date' ? (
                    <View style={styles.selectMenu}>
                      {CRM_DATE_PRESETS.map((p) => (
                        <TouchableOpacity
                          key={p.value}
                          style={[styles.selectItem, datePreset === p.value && styles.selectItemActive]}
                          onPress={() => {
                            setDatePreset(p.value);
                            setOpenDropdown(null);
                          }}
                        >
                          <Text style={[styles.selectItemText, datePreset === p.value && styles.selectItemTextActive]}>
                            {p.label}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  ) : null}
                </View>
                <View style={styles.filterHalf}>
                  {renderSelect('city', 'City', city, cityOptions, (v) => {
                    setCity(v);
                    persistLocalFilters({ city: v });
                  })}
                </View>
              </View>

              {datePreset === 'custom' ? (
                <View style={styles.customRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.filterLabel}>From (YYYY-MM-DD)</Text>
                    <TextInput style={styles.input} value={customStart} onChangeText={setCustomStart} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.filterLabel}>To (YYYY-MM-DD)</Text>
                    <TextInput style={styles.input} value={customEnd} onChangeText={setCustomEnd} />
                  </View>
                </View>
              ) : null}

              <View style={styles.filterPair}>
                <View style={styles.filterHalf}>
                  {renderSelect('priority', 'Priority', priority, PRIORITY_OPTIONS, (v) => {
                    setPriority(v);
                    persistLocalFilters({ priority: v });
                  })}
                </View>
                <View style={styles.filterHalf}>
                  {(() => {
                    const quickOptions = [
                      { key: 'advIncomplete' as const, label: 'Fresh only', value: advIncomplete, set: setAdvIncomplete },
                      { key: 'advFollowUp' as const, label: 'Follow-up / reminder', value: advFollowUp, set: setAdvFollowUp },
                      { key: 'advHasVehicle' as const, label: 'Has reg. number', value: advHasVehicle, set: setAdvHasVehicle },
                      { key: 'advHasRecording' as const, label: 'Has recording', value: advHasRecording, set: setAdvHasRecording },
                      { key: 'advHasCoupon' as const, label: 'Has coupon', value: advHasCoupon, set: setAdvHasCoupon },
                    ];
                    const picked = quickOptions.filter((opt) => opt.value);
                    const quickLabel =
                      picked.length === 0 ? 'All' : picked.length === 1 ? picked[0].label : `${picked.length} selected`;
                    const open = openDropdown === 'quick';
                    return (
                      <View style={[styles.selectWrap, open && styles.dropdownOpen]}>
                        <Text style={styles.filterLabel}>Quick filters</Text>
                        <TouchableOpacity
                          style={styles.selectBtn}
                          onPress={() => setOpenDropdown(open ? null : 'quick')}
                          activeOpacity={0.85}
                        >
                          <Text style={styles.selectBtnText} numberOfLines={1}>{quickLabel}</Text>
                          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={COLORS.textSecondary} />
                        </TouchableOpacity>
                        {open ? (
                          <View style={styles.selectMenu}>
                            {quickOptions.map((opt) => (
                              <TouchableOpacity
                                key={opt.key}
                                style={[styles.selectItem, opt.value && styles.selectItemActive]}
                                onPress={() => {
                                  const next = !opt.value;
                                  opt.set(next);
                                  persistLocalFilters({ [opt.key]: next });
                                }}
                              >
                                <Text style={[styles.selectItemText, opt.value && styles.selectItemTextActive]}>
                                  {opt.label}
                                </Text>
                                {opt.value ? <Ionicons name="checkmark" size={16} color={COLORS.primary} /> : null}
                              </TouchableOpacity>
                            ))}
                          </View>
                        ) : null}
                      </View>
                    );
                  })()}
                </View>
              </View>

              <View style={styles.sheetActions}>
                <TouchableOpacity
                  style={styles.secondary}
                  onPress={() => {
                    setCity('');
                    setPriority('');
                    setAdvIncomplete(false);
                    setAdvFollowUp(false);
                    setAdvHasVehicle(false);
                    setAdvHasRecording(false);
                    setAdvHasCoupon(false);
                    setDateField('created');
                    setDatePreset('today');
                    setCustomStart(istYmd());
                    setCustomEnd(istYmd());
                    setFilter('all');
                    setLostReason('');
                    setOtherReason('');
                    onFilterChange?.('all');
                    persistLocalFilters({
                      city: '',
                      priority: '',
                      advIncomplete: false,
                      advFollowUp: false,
                      advHasVehicle: false,
                      advHasRecording: false,
                      advHasCoupon: false,
                      dateField: 'created',
                      statusFilter: 'all',
                      lostReason: '',
                      otherReason: '',
                    });
                    setOpenDropdown(null);
                  }}
                >
                  <Text style={styles.secondaryText}>Clear</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.primary}
                  onPress={() => {
                    persistLocalFilters({
                      city,
                      priority,
                      q: q.trim(),
                      advIncomplete,
                      advFollowUp,
                      advHasVehicle,
                      advHasRecording,
                      advHasCoupon,
                      dateField,
                    });
                    closeFilters();
                    setLoading(true);
                    load();
                  }}
                >
                  <Text style={styles.primaryText}>Apply</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Transfer */}
      <Modal visible={!!shareLead} transparent animationType="slide" onRequestClose={() => setShareLead(null)}>
        <View style={styles.overlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setShareLead(null)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Transfer Lead</Text>
              <TouchableOpacity style={styles.closeBtn} onPress={() => setShareLead(null)}>
                <Ionicons name="close" size={18} color="#fff" />
              </TouchableOpacity>
            </View>
            <Text style={styles.meta}>{titleCasePersonName(shareLead?.customer_name)} · #{shareLead?.lead_number}</Text>
            <ScrollView style={{ maxHeight: 320, marginTop: 12 }}>
              {peers.length === 0 ? (
                <Text style={styles.emptyText}>No peer telecallers found</Text>
              ) : (
                peers.map((p) => (
                  <View key={p.id} style={styles.peerRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.name}>{p.full_name || 'Telecaller'}</Text>
                    </View>
                    <TouchableOpacity
                      style={[styles.miniBtn, styles.miniPrimary, { opacity: sharing ? 0.5 : 1 }]}
                      disabled={sharing}
                      onPress={() => doTransfer(p.id)}
                    >
                      <Text style={[styles.miniBtnText, { color: '#fff' }]}>Transfer</Text>
                    </TouchableOpacity>
                  </View>
                ))
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal visible={bulkEditOpen} transparent animationType="slide" onRequestClose={() => setBulkEditOpen(false)}>
        <View style={styles.overlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setBulkEditOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Bulk edit · {selectedIds.size}</Text>
              <TouchableOpacity style={styles.closeBtn} onPress={() => setBulkEditOpen(false)}>
                <Ionicons name="close" size={18} color="#fff" />
              </TouchableOpacity>
            </View>
            <Text style={styles.meta}>Status and/or telecaller — full history stays on the lead</Text>
            <Text style={[styles.meta, { marginTop: 8, fontWeight: '700', color: COLORS.gray[800] }]}>
              Update lead status
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }}>
              <TouchableOpacity
                style={[styles.bulkChip, !bulkCrmStatus && styles.bulkChipOn]}
                onPress={() => setBulkCrmStatus('')}
              >
                <Text style={[styles.bulkChipText, !bulkCrmStatus && styles.bulkChipTextOn]}>Keep current</Text>
              </TouchableOpacity>
              {crmStatuses.map((s) => (
                <TouchableOpacity
                  key={s.code}
                  style={[styles.bulkChip, bulkCrmStatus === s.code && styles.bulkChipOn]}
                  onPress={() => setBulkCrmStatus(s.code)}
                >
                  <Text style={[styles.bulkChipText, bulkCrmStatus === s.code && styles.bulkChipTextOn]}>
                    {s.name}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <Text style={[styles.meta, { marginTop: 12, fontWeight: '700', color: COLORS.gray[800] }]}>
              Re/assign telecaller
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 6 }}>
              <TouchableOpacity
                style={[styles.bulkChip, !bulkTcId && styles.bulkChipOn]}
                onPress={() => setBulkTcId('')}
              >
                <Text style={[styles.bulkChipText, !bulkTcId && styles.bulkChipTextOn]}>Keep current</Text>
              </TouchableOpacity>
              {telecallers.map((t) => (
                <TouchableOpacity
                  key={t.id}
                  style={[styles.bulkChip, bulkTcId === t.id && styles.bulkChipOn]}
                  onPress={() => setBulkTcId(t.id)}
                >
                  <Text style={[styles.bulkChipText, bulkTcId === t.id && styles.bulkChipTextOn]}>
                    {t.full_name || t.id.slice(0, 6)}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity
              style={[
                styles.bulkBtn,
                {
                  marginTop: 16,
                  backgroundColor: '#6D28D9',
                  alignItems: 'center',
                  opacity: bulkBusy || (!bulkCrmStatus && !bulkTcId) ? 0.5 : 1,
                },
              ]}
              disabled={bulkBusy || (!bulkCrmStatus && !bulkTcId)}
              onPress={() => void runBulkAssign(false)}
            >
              <Text style={styles.bulkBtnText}>
                {bulkBusy ? 'Updating…' : `Proceed with ${selectedIds.size} leads`}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal visible={bulkWaOpen} transparent animationType="slide" onRequestClose={() => setBulkWaOpen(false)}>
        <View style={styles.overlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setBulkWaOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Bulk WhatsApp · {selectedIds.size}</Text>
              <TouchableOpacity style={styles.closeBtn} onPress={() => setBulkWaOpen(false)}>
                <Ionicons name="close" size={18} color="#fff" />
              </TouchableOpacity>
            </View>
            <Text style={styles.meta}>Manager only · DND numbers skipped</Text>
            <TextInput
              style={[styles.search, { marginTop: 12, minHeight: 100, textAlignVertical: 'top' }]}
              multiline
              placeholder="Message text…"
              value={bulkWaText}
              onChangeText={setBulkWaText}
            />
            <TouchableOpacity
              style={[styles.bulkBtn, { marginTop: 12, backgroundColor: '#25D366', alignItems: 'center' }]}
              disabled={bulkBusy}
              onPress={() => void runBulkWa()}
            >
              <Text style={styles.bulkBtnText}>{bulkBusy ? 'Sending…' : 'Send'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        visible={!!statusLead}
        transparent
        animationType="slide"
        onRequestClose={() => {
          setStatusLead(null);
          setPickingLost(false);
        }}
      >
        <View style={styles.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              setStatusLead(null);
              setPickingLost(false);
            }}
          />
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>{pickingLost ? 'Lost reason' : 'Lead status'}</Text>
              <TouchableOpacity
                style={styles.closeBtn}
                onPress={() => {
                  if (pickingLost) {
                    setPickingLost(false);
                    return;
                  }
                  setStatusLead(null);
                }}
              >
                <Ionicons name={pickingLost ? 'arrow-back' : 'close'} size={18} color="#fff" />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ maxHeight: 420 }}>
              {pickingLost
                ? LOST_REASON_FILTERS.filter((reason) => reason.id).map((reason) => (
                    <TouchableOpacity
                      key={reason.id}
                      disabled={statusSaving}
                      style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#E5E7EB' }}
                      onPress={() => {
                        setPickingLost(false);
                        void applyQueueStatus(statusLead, 'LOST', 'Lost', reason.id);
                      }}
                    >
                      <Text style={{ fontSize: 15, fontWeight: '700', color: '#0F172A' }}>{reason.label}</Text>
                    </TouchableOpacity>
                  ))
                : crmStatusChoices.map((opt) => (
                    <TouchableOpacity
                      key={opt.id}
                      disabled={statusSaving}
                      style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#E5E7EB' }}
                      onPress={() => {
                        if (opt.id === 'LOST') {
                          setPickingLost(true);
                          return;
                        }
                        void applyQueueStatus(statusLead, opt.id, opt.label, null);
                      }}
                    >
                      <Text style={{ fontSize: 15, fontWeight: '700', color: '#0F172A' }}>{opt.label}</Text>
                    </TouchableOpacity>
                  ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F4F7FB', overflow: 'visible' },
  leadHero: {
    backgroundColor: '#004AAD',
    paddingHorizontal: 8,
    paddingTop: 8,
    paddingBottom: 28,
  },
  leadHeroTop: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  heroIconBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroBrand: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  heroLogo: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroBrandText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '800',
  },
  heroActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  leadHeroTitle: {
    color: '#fff',
    fontSize: 32,
    fontWeight: '800',
    marginTop: 6,
    marginLeft: 10,
  },
  leadHeroMeta: {
    marginTop: 4,
    marginHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  leadHeroSub: {
    flex: 1,
    minWidth: 0,
    color: 'rgba(255,255,255,0.88)',
    fontSize: 13,
    fontWeight: '600',
  },
  notCalledPill: {
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.18)',
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  notCalledText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  leadSearchWrap: {
    marginTop: -22,
    marginHorizontal: SPACING.md,
  },
  leadListMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginHorizontal: SPACING.md,
    marginTop: 12,
    marginBottom: 6,
  },
  leadMetaActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  showingText: {
    flex: 1,
    color: '#334155',
    fontSize: 14,
    fontWeight: '700',
  },
  sortChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#fff',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  sortChipText: {
    color: '#0F172A',
    fontSize: 13,
    fontWeight: '800',
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fff',
    borderRadius: 16,
    paddingHorizontal: 14,
    shadowColor: '#0F172A',
    shadowOpacity: 0.08,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  search: { flex: 1, paddingVertical: 14, color: '#0F172A', fontSize: 15, fontWeight: '600' },
  dropdownBackdrop: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 40,
    elevation: 40,
  },
  searchClearBtn: {
    padding: 2,
    marginRight: 2,
  },
  viewToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EEF2FF',
    borderRadius: 8,
    padding: 2,
    gap: 2,
  },
  viewToggleBtn: {
    width: 30,
    height: 28,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewToggleBtnOn: {
    backgroundColor: COLORS.primary,
  },
  filterBtn: { padding: 6 },
  chartSummary: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    padding: 14,
    alignItems: 'center',
    ...SHADOWS.small,
  },
  chartSummaryValue: {
    fontSize: 28,
    fontWeight: '800',
    color: COLORS.primary,
  },
  chartSummaryLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  chartBackBtn: {
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#EEF2FF',
  },
  chartBackText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
  },
  filterSection: {
    zIndex: 50,
    elevation: 50,
    marginBottom: 8,
    overflow: 'visible',
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    marginHorizontal: SPACING.md,
    alignItems: 'flex-start',
    zIndex: 60,
    elevation: 60,
    overflow: 'visible',
  },
  list: {
    flex: 1,
    zIndex: 1,
  },
  filterHalf: {
    flex: 1,
    marginHorizontal: 0,
    marginBottom: 0,
  },
  lostReasonWrap: {
    marginHorizontal: SPACING.md,
    marginTop: 8,
  },
  dateDropdownWrap: {
    position: 'relative',
    zIndex: 20,
    elevation: 20,
  },
  dropdownOpen: {
    zIndex: 70,
    elevation: 70,
  },
  dateDropdownBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    ...SHADOWS.small,
  },
  dateRangeBtnBlue: { backgroundColor: '#004AAD', borderColor: '#004AAD' },
  dateRangeTextBlue: { color: '#fff' },
  dateDropdownText: { flex: 1, fontSize: 13, fontWeight: '700', color: COLORS.textPrimary },
  filterBtnSpacer: { flex: 1 },
  dateMenu: {
    position: 'absolute',
    top: '100%',
    left: 0,
    right: 0,
    marginTop: 6,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: 'hidden',
    zIndex: 80,
    elevation: 24,
    ...SHADOWS.large,
  },
  dateMenuScroll: {
    maxHeight: 320,
  },
  selectWrap: { marginTop: 10, zIndex: 5 },
  filterPair: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  filterHalf: { flex: 1, minWidth: 0 },
  selectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.gray[50],
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 8,
  },
  selectBtnText: { flex: 1, color: COLORS.textPrimary, fontWeight: '600', fontSize: 13 },
  selectMenu: {
    marginTop: 6,
    backgroundColor: COLORS.white,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: 'hidden',
  },
  selectItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.gray[100],
  },
  selectItemActive: { backgroundColor: COLORS.primary + '10' },
  selectItemText: { fontSize: 13, color: COLORS.textPrimary, fontWeight: '500' },
  selectItemTextActive: { color: COLORS.primary, fontWeight: '700' },
  filterLabel: { fontSize: 12, fontWeight: '700', color: COLORS.textSecondary, marginBottom: 6 },
  customRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  card: {
    backgroundColor: COLORS.white,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  cardPendingBooking: {
    backgroundColor: '#FEF3C7',
    borderLeftWidth: 4,
    borderLeftColor: '#F59E0B',
    paddingLeft: 8,
  },
  pendingPill: {
    alignSelf: 'flex-start',
    marginTop: 4,
    borderRadius: 99,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: '#FDE68A',
    borderWidth: 1,
    borderColor: '#F59E0B',
  },
  pendingPillText: { fontSize: 11, fontWeight: '800', color: '#92400E' },
  cardFirst: {
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
  },
  cardLast: {
    borderBottomLeftRadius: 14,
    borderBottomRightRadius: 14,
  },
  cardDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E6EDF5',
  },
  cardBody: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardCopy: { flex: 1, minWidth: 0, gap: 2 },
  iconActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  iconAct: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primary + '12',
  },
  statusCornerInline: {
    alignSelf: 'flex-start',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginTop: 2,
    flexShrink: 0,
  },
  bulkTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  bulkSelectAll: {
    color: '#BFDBFE',
    fontWeight: '800',
    fontSize: 12,
    textDecorationLine: 'underline',
  },
  bulkBar: {
    backgroundColor: COLORS.primary,
    borderRadius: 14,
    padding: 12,
    marginBottom: 12,
    gap: 8,
  },
  bulkTitle: { color: '#fff', fontWeight: '800', fontSize: 13 },
  bulkChip: {
    backgroundColor: 'rgba(255,255,255,0.15)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    marginRight: 6,
  },
  bulkChipOn: { backgroundColor: '#fff' },
  bulkChipText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  bulkChipTextOn: { color: COLORS.primary },
  bulkActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  bulkBtn: {
    backgroundColor: '#fff',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  bulkBtnText: { color: COLORS.primary, fontWeight: '800', fontSize: 12 },
  bulkBtnOutline: { backgroundColor: 'transparent', borderWidth: 1, borderColor: 'rgba(255,255,255,0.5)' },
  bulkBtnOutlineText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  bulkClear: { color: '#fff', fontWeight: '600', fontSize: 12, marginLeft: 4 },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  cardRight: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  cardRightCol: { alignItems: 'flex-end', gap: 6, flexShrink: 0 },
  assigneeWrap: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  assigneeAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  assigneeInitials: { color: '#fff', fontSize: 10, fontWeight: '800' },
  name: { fontSize: 14, fontWeight: '700', color: COLORS.textPrimary, lineHeight: 18 },
  nameSecond: { fontSize: 14, fontWeight: '700', color: COLORS.textPrimary, marginTop: 1 },
  status: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, maxWidth: 120, flexShrink: 1 },
  statusText: { fontSize: 11, fontWeight: '700', lineHeight: 14, textAlign: 'center' },
  meta: { fontSize: 12, color: COLORS.textSecondary, lineHeight: 16 },
  repeatLine: { marginTop: 4, fontSize: 11, fontWeight: '700', color: '#92400E', lineHeight: 15 },
  msgRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: 6,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.gray[200] || '#E5E7EB',
  },
  msgPreview: {
    flex: 1,
    fontSize: 12,
    color: COLORS.textPrimary,
    lineHeight: 16,
  },
  histBox: {
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.gray[200] || '#E5E7EB',
  },
  histTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textSecondary,
    marginBottom: 4,
  },
  histLine: {
    fontSize: 11,
    color: COLORS.textSecondary,
    lineHeight: 15,
    marginBottom: 2,
  },
  coupon: { fontSize: 12, color: COLORS.orange, fontWeight: '600', marginTop: 4 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 8 },
  act: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 8,
    borderRadius: 8,
  },
  actText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  actOutline: { backgroundColor: COLORS.primary + '12' },
  actOutlineText: { color: COLORS.primary, fontWeight: '700', fontSize: 12 },
  actIcon: {
    flex: 0,
    width: 40,
    paddingHorizontal: 0,
    backgroundColor: COLORS.primary + '12',
  },
  empty: { alignItems: 'center', paddingTop: 60, gap: 8 },
  emptyText: { color: COLORS.textSecondary },
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    paddingBottom: 28,
    maxHeight: '85%',
  },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  sheetTitle: { fontSize: 17, fontWeight: '700', color: COLORS.textHeading, flex: 1 },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COLORS.red,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    padding: 12,
    marginTop: 4,
    backgroundColor: COLORS.gray[50],
  },
  sheetActions: { flexDirection: 'row', gap: 10, marginTop: 18, marginBottom: 8 },
  primary: {
    flex: 1,
    backgroundColor: COLORS.primary,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  primaryText: { color: '#fff', fontWeight: '700' },
  advChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: COLORS.border || '#E5E7EB',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
    backgroundColor: COLORS.white,
  },
  advChipOn: {
    borderColor: COLORS.primary,
    backgroundColor: '#EFF6FF',
  },
  advChipText: { flex: 1, fontSize: 13, fontWeight: '600', color: COLORS.textPrimary },
  advChipTextOn: { color: COLORS.primary },
  secondary: {
    flex: 1,
    backgroundColor: COLORS.gray[100],
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  secondaryText: { color: COLORS.textPrimary, fontWeight: '600' },
  peerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.gray[100],
  },
  miniBtn: {
    borderWidth: 1,
    borderColor: COLORS.primary,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  miniPrimary: { backgroundColor: COLORS.primary },
  miniBtnText: { fontSize: 11, fontWeight: '700', color: COLORS.primary },
});
