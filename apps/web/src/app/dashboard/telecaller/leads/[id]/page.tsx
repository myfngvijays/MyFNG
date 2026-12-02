'use client';

import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useRouter, usePathname, useSearchParams } from 'next/navigation';
import DashboardLayout from '@/components/DashboardLayout';
import { formatDateTime, formatDateTimeIST } from '@/lib/utils';
import {
  Phone, Mail, MapPin, Car, Calendar, Clock, FileText,
  User, Building2, PhoneCall, MessageSquare, ArrowLeft, Copy, Pencil, Bell,
  CheckCircle, AlertCircle, TrendingUp, ArrowRightLeft, Users, Wrench, X, Trash2, Crown
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import Link from 'next/link';
import SendWhatsAppModal from '@/components/shared/SendWhatsAppModal';
import CrmLeadEditForm from '@/components/telecaller/crm/CrmLeadEditForm';
import LeadTagsPanel from '@/components/telecaller/crm/LeadTagsPanel';
import LeadTimelinePanel from '@/components/telecaller/crm/LeadTimelinePanel';
import LeadPanelQuickActions from '@/components/telecaller/crm/LeadPanelQuickActions';
import ResizableLeadSidebarLayout from '@/components/telecaller/crm/ResizableLeadSidebarLayout';
import AppActivityTimeline from '@/components/admin/AppActivityTimeline';
import LeadIqCard from '@/components/admin/LeadIqCard';
import {
  leadDisplayStatus,
} from '@/lib/telecaller/leadDisplayStatus';
import { redactLeadSourceForTelecaller } from '@/lib/telecaller/redactLeadSource';
import { activityLooksLikeRinging, parseCallDisposition } from '@/lib/telecaller/callDisposition';
import { getCrmDashboardBase } from '@/lib/telecaller/crmRoles';
import { useAuthStore } from '@/store/authStore';
import { parseSecondCar, secondCarLabel } from '@/lib/telecaller/crmSecondCar';
import { parseReferredBy, referredByLabel } from '@/lib/telecaller/crmLeadReference';
import { requestClickToCall } from '@/lib/telecaller/clickToCall';
import WhatsAppIcon from '@/components/icons/WhatsAppIcon';
import toast from 'react-hot-toast';
import CallReminderForm from '@/components/telecaller/crm/CallReminderForm';
import PendingBookingBanner from '@/components/telecaller/crm/PendingBookingBanner';
import BookingPriceCard from '@/components/telecaller/crm/BookingPriceCard';
import { istDateTimeToIso, istHm, istYmd } from '@/lib/telecaller/crmDateRange';
import { followUpAutoClosed } from '@/lib/telecaller/crmFollowUpClose';

function webLeadInitials(name?: string | null) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '•';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

export function LeadDetailContent({
  panelLeadId,
  onPanelClose,
  listSeed = null,
}: {
  panelLeadId?: string;
  onPanelClose?: () => void;
  listSeed?: Record<string, any> | null;
} = {}) {
  const params = useParams();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { base, layoutRole, isLeadManager } = getCrmDashboardBase(pathname);
  const authRole = useAuthStore((s) => s.role);
  const authProfile = useAuthStore((s) => s.userProfile);
  const roleCode = String(
    authRole || authProfile?.role?.role_code || authProfile?.roles?.role_code || '',
  ).toUpperCase();
  const canSeeAppActivity =
    isLeadManager ||
    roleCode === 'LEAD_MANAGER' ||
    roleCode === 'SUPER_ADMIN' ||
    roleCode === 'SUB_ADMIN';
  const leadId = panelLeadId || (params?.id as string);
  const isPanel = Boolean(panelLeadId);
  const isEmbed = isPanel || searchParams?.get('embed') === '1';
  const wrap = (node: ReactNode) => {
    if (isPanel) return node;
    if (searchParams?.get('embed') === '1') {
      return <div className="min-h-screen bg-slate-50">{node}</div>;
    }
    return <DashboardLayout role={layoutRole}>{node}</DashboardLayout>;
  };

  const [lead, setLead] = useState<any>(null);
  const [repeatCustomer, setRepeatCustomer] = useState(false);
  const [hasMembership, setHasMembership] = useState(false);
  const [repeatRemark, setRepeatRemark] = useState<string | null>(null);
  const [callLogs, setCallLogs] = useState<any[]>([]);
  const [followUps, setFollowUps] = useState<any[]>([]);
  const [timelineRefreshKey, setTimelineRefreshKey] = useState(0);
  const [openTaskSignal, setOpenTaskSignal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(true);
  const [showCallLogForm, setShowCallLogForm] = useState(false);
  const [showFollowUpForm, setShowFollowUpForm] = useState(false);
  const [showAllReminders, setShowAllReminders] = useState(false);
  const [showWhatsAppModal, setShowWhatsAppModal] = useState(false);
  const [sendingPricing, setSendingPricing] = useState(false);
  const [pricingDraft, setPricingDraft] = useState({ pincode: '', carModel: '' });
  const [pricingNotice, setPricingNotice] = useState('');
  const [calling, setCalling] = useState(false);
  const callingRef = useRef(false);
  const [serviceGroups, setServiceGroups] = useState<Array<{ category: string; names: string[] }>>([]);
  const [subserviceNames, setSubserviceNames] = useState<string[]>([]);
  const [shareOpen, setShareOpen] = useState(false);
  const [referredTo, setReferredTo] = useState<
    { id: string; lead_number: string; customer_name: string; customer_phone: string }[]
  >([]);
  const [peers, setPeers] = useState<Array<{ id: string; full_name: string | null; phone: string | null }>>([]);
  const [peersLoading, setPeersLoading] = useState(false);
  const [assigningTc, setAssigningTc] = useState(false);
  const SHOW_SERVICE_ADDONS = false;

  function titleCaseCat(c: string) {
    return String(c || '')
      .replace(/^CAR\s+/i, '')
      .replace(/\s+SERVICE$/i, '')
      .replace(/\s+SERVICES$/i, '')
      .split(' ')
      .map((w) => (w ? w.charAt(0) + w.slice(1).toLowerCase() : ''))
      .join(' ')
      .trim() || 'Other';
  }

  function parseIds(raw: any): string[] {
    if (raw == null) return [];
    if (Array.isArray(raw)) return raw.map(String).map((s) => s.trim()).filter(Boolean);
    if (typeof raw !== 'string') return [];
    const s = raw.trim();
    if (!s) return [];
    // If it looks like JSON, try parsing; otherwise fallback to comma-separated.
    if (s.startsWith('[') || s.startsWith('{') || s.startsWith('"')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) return parsed.map(String).map((v) => v.trim()).filter(Boolean);
      } catch {
        // fall through
      }
    }
    return s.split(',').map((v) => v.trim()).filter(Boolean);
  }

  function parseCodes(raw: any): string[] {
    return parseIds(raw).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean);
  }

  const [callLogData, setCallLogData] = useState({
    call_status: 'NO_ANSWER',
    call_duration: '',
    outcome: null,
    activity: 'RINGING',
    lost_reason: '',
    other_reason: '',
    notes: ''
  });

  type ActivityOpt = {
    id: string;
    label: string;
    call_status: string;
    outcome: string | null;
    lead_status: string | null;
    requires_lost_reason?: boolean;
    requires_follow_up?: boolean;
  };

  const FALLBACK_ACTIVITY: ActivityOpt[] = [
    { id: 'RINGING', label: 'Ringing', call_status: 'NO_ANSWER', outcome: null, lead_status: null },
    { id: 'FRESH', label: 'Fresh', call_status: 'ANSWERED', outcome: 'INFO_COLLECTED', lead_status: null },
    { id: 'INTERESTED', label: 'Interested', call_status: 'ANSWERED', outcome: 'INFO_COLLECTED', lead_status: null },
    { id: 'WILL_VISIT', label: 'He will visit', call_status: 'ANSWERED', outcome: 'INFO_COLLECTED', lead_status: null },
    { id: 'CALLBACK', label: 'Follow-up', call_status: 'ANSWERED', outcome: 'INFO_COLLECTED', lead_status: null },
    { id: 'BOOKING_CONFIRMED', label: 'Booking confirmed', call_status: 'ANSWERED', outcome: 'LEAD_CREATED', lead_status: 'VALIDATED' },
    { id: 'IN_SERVICE', label: 'In Service', call_status: 'ANSWERED', outcome: 'INFO_COLLECTED', lead_status: 'IN_PROGRESS' },
    { id: 'SERVICE_DONE', label: 'Service Done', call_status: 'ANSWERED', outcome: 'INFO_COLLECTED', lead_status: 'COMPLETED' },
    { id: 'LOST', label: 'Lost', call_status: 'ANSWERED', outcome: 'NOT_INTERESTED', lead_status: 'REJECTED', requires_lost_reason: true },
    { id: 'OTHER', label: 'Other', call_status: 'ANSWERED', outcome: 'INFO_COLLECTED', lead_status: null },
  ];

  const [activityOptions, setActivityOptions] = useState<ActivityOpt[]>(FALLBACK_ACTIVITY);
  const [lostReasons, setLostReasons] = useState<string[]>([
    'Not Interested',
    'Unqualified Lead',
    'No-Response to Calls',
    'Already Service Done',
    'Under Warranty',
    'Looking For Authorised Service Center',
    'Other Reasons',
  ]);
  const [otherReasons, setOtherReasons] = useState<string[]>([]);
  const [otherDraft, setOtherDraft] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/lead-manager/statuses');
        const json = await res.json().catch(() => ({}));
        if (!res.ok || cancelled) return;
        const rows = Array.isArray(json?.statuses) ? json.statuses : [];
        if (rows.length) {
          const mapped = rows.map((r: any) => ({
              id: String(r.code || '').toUpperCase(),
              label: String(r.name || r.code),
              call_status: String(r.call_status || 'ANSWERED').toUpperCase(),
              outcome: r.outcome ? String(r.outcome).toUpperCase() : null,
              lead_status: r.pipeline_status ? String(r.pipeline_status).toUpperCase() : null,
              requires_lost_reason: Boolean(r.requires_lost_reason) || String(r.code).toUpperCase() === 'LOST',
              requires_follow_up: Boolean(r.requires_follow_up),
            }));
          const ringing =
            mapped.find((o: ActivityOpt) => o.id === 'RINGING') || FALLBACK_ACTIVITY[0];
          setActivityOptions([ringing, ...mapped.filter((o: ActivityOpt) => o.id !== 'RINGING')]);
        }
        const reasons = Array.isArray(json?.lost_reasons) ? json.lost_reasons : [];
        if (reasons.length) {
          setLostReasons(reasons.map((r: any) => String(r.name || '').trim()).filter(Boolean));
        }
        const others = Array.isArray(json?.other_reasons) ? json.other_reasons : [];
        if (!cancelled) {
          setOtherReasons(others.map((r: any) => String(r.name || '').trim()).filter(Boolean));
        }
      } catch {
        /* keep fallback */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const [followUpData, setFollowUpData] = useState({
    follow_up_type: 'CALLBACK',
    scheduled_time: '',
    reason: '',
    priority: 'NORMAL'
  });
  const [editingFollowUpId, setEditingFollowUpId] = useState<string | null>(null);

  useEffect(() => {
    if (leadId) {
      fetchLeadDetails();
    }
  }, [leadId]);

  useEffect(() => {
    if (!leadId) return;
    let cancelled = false;
    setRepeatCustomer(false);
    setRepeatRemark(null);
    setHasMembership(false);
    (async () => {
      try {
        const res = await fetch(`/api/crm/repeat-customer?lead_id=${encodeURIComponent(leadId)}`);
        const json = await res.json().catch(() => ({}));
        if (!res.ok || cancelled) return;
        setRepeatCustomer(Boolean(json.repeat_customer));
        setRepeatRemark(json.repeat_remark ? String(json.repeat_remark) : null);
        setHasMembership(Boolean(json.has_membership));
      } catch {
        /* badge stays hidden */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [leadId]);

  // TeleCRM-style: open lead directly in edit form (no separate Edit button / view mode)
  useEffect(() => {
    setEditing(true);
  }, [leadId]);

  const leaveLead = () => {
    if (onPanelClose) {
      onPanelClose();
      return;
    }
    if (searchParams?.get('from') === 'followups') {
      const view = String(searchParams.get('view') || '');
      const back = new URLSearchParams();
      if (view && view !== 'pending') back.set('view', view);
      if (view === 'calendar') {
        for (const key of ['start', 'end', 'mode']) {
          const v = searchParams.get(key);
          if (v) back.set(key, v);
        }
      }
      const q = back.toString() ? `?${back.toString()}` : '';
      router.push(`${base}/followups${q}`);
      return;
    }
    router.push(`${base}/leads`);
  };

  const exitEditing = () => {
    leaveLead();
  };

  const finishEditing = async () => {
    await fetchLeadDetails();
  };

  const sanitizeLead = (row: Record<string, any>) =>
    isLeadManager ? row : redactLeadSourceForTelecaller(row);

  async function fetchLeadDetails() {
    const supabase = createClient();
    const seed = listSeed && String(listSeed.id || '') === String(leadId) ? listSeed : null;
    if (seed) {
      setLead(sanitizeLead(seed as Record<string, any>));
      setLoading(false);
    } else {
      setLoading(true);
    }

    try {
      // Fetch lead
      const { data: leadData, error: leadError } = await supabase
        .from('service_leads')
        .select(`
          *,
          workshop:workshops(name, phone, city),
          created_by:created_by_id(full_name),
          assigned_telecaller:assigned_telecaller_id(id, full_name, phone)
        `)
        .eq('id', leadId)
        .single();

      if (leadError) throw leadError;
      const raw = leadData as Record<string, any>;
      setLead(sanitizeLead(raw));
      setLoading(false);
      try {
        const refRes = await fetch(`/api/telecaller/crm/lead-reference?lead_id=${encodeURIComponent(leadId)}`);
        const refJson = await refRes.json().catch(() => ({}));
        setReferredTo(Array.isArray(refJson?.referred_to) ? refJson.referred_to : []);
      } catch {
        setReferredTo([]);
      }

      // Fetch service types grouped by category (Periodic / AC / Brake / Engine …)
      if (leadData.service_type_ids) {
        const serviceIds = parseIds(leadData.service_type_ids);
        if (serviceIds.length > 0) {
          const [{ data: cats }, { data: serviceTypesData }] = await Promise.all([
            supabase.from('categories').select('uuid, category'),
            supabase
              .from('service_types')
              .select('id, name, category_uuid')
              .in('id', serviceIds),
          ]);
          const categoryMap: Record<string, string> = {};
          (cats || []).forEach((c: any) => {
            if (c.uuid && c.category) categoryMap[String(c.uuid)] = String(c.category);
          });
          const order = [
            'PERIODIC', 'ENGINE', 'AC', 'BATTERY', 'BRAKE', 'CLUTCH', 'TYRE', 'WHEEL',
            'DETAILING', 'DENTING', 'PAINTING', 'ELECTRICAL', 'SUSPENSION', 'STEERING', 'CUSTOM',
          ];
          const grouped = new Map<string, string[]>();
          (serviceTypesData || []).forEach((st: any) => {
            const cat = st.category_uuid
              ? categoryMap[String(st.category_uuid)] || 'Other Services'
              : 'Other Services';
            const arr = grouped.get(cat) || [];
            arr.push(String(st.name || ''));
            grouped.set(cat, arr);
          });
          const groups = Array.from(grouped.entries())
            .map(([category, names]) => ({ category, names: names.filter(Boolean) }))
            .sort((a, b) => {
              const ia = order.findIndex((o) => a.category.toUpperCase().includes(o));
              const ib = order.findIndex((o) => b.category.toUpperCase().includes(o));
              return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            });
          setServiceGroups(groups);
        } else {
          setServiceGroups([]);
        }
      } else {
        setServiceGroups([]);
      }

      // Fetch subservice names if subservice_ids exists
      if (leadData.subservice_ids) {
        const subserviceIds = parseIds(leadData.subservice_ids);
        if (subserviceIds.length > 0) {
          const { data: subservicesData } = await supabase
            .from('service_addons')
            .select('id, name')
            .in('id', subserviceIds);

          if (subservicesData) {
            setSubserviceNames(subservicesData.map((sa) => sa.name));
          }
        }
      }

      // Fetch call logs + heal status if telecaller already logged Lost/etc. but lead stayed NEW
      let logs: any[] = [];
      try {
        const res = await fetch(`/api/telecaller/calls/${leadId}`, { method: 'GET' });
        const json = await res.json().catch(() => ({}));
        logs = res.ok && Array.isArray(json?.call_logs) ? json.call_logs : [];
        setCallLogs(logs);
      } catch {
        setCallLogs([]);
      }

      const safeLead = sanitizeLead(leadData as Record<string, any>);
      const meta =
        safeLead?.coupon_meta && typeof safeLead.coupon_meta === 'object'
          ? safeLead.coupon_meta
          : {};
      const existingResult = String(meta.last_call_result || '').trim().toUpperCase();
      const existingLabel = String(meta.last_call_label || '').trim();
      const hasDisposition =
        (existingResult && existingResult !== 'FRESH') ||
        (existingLabel && !/^fresh$/i.test(existingLabel) && !/^new$/i.test(existingLabel));
      if (!hasDisposition && activityLooksLikeRinging(meta, (safeLead as any)?.telecaller_remarks)) {
        try {
          const healRes = await fetch(`/api/telecaller/leads/${leadId}/heal-disposition`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              last_call_result: 'RINGING',
              last_call_label: 'Ringing',
              last_lost_reason: null,
              last_call_status: 'NO_ANSWER',
              telecaller_remarks:
                String((safeLead as any)?.telecaller_remarks || meta.telecaller_remarks || '').trim() || null,
              total_calls: Math.max(Number(leadData?.total_calls || 0), logs.length),
            }),
          });
          if (healRes.ok) {
            const healed = await healRes.json().catch(() => ({}));
            if (healed?.lead) {
              setLead(sanitizeLead(healed.lead as Record<string, any>));
            }
          }
        } catch (e) {
          console.warn('heal ringing from remarks failed', e);
        }
      } else if (!hasDisposition && logs.length > 0) {
        for (const log of logs) {
          const disp = parseCallDisposition({
            notes: log?.notes,
            outcome: log?.outcome,
            call_status: log?.call_status,
          });
          if (!disp) continue;
          try {
            const healRes = await fetch(`/api/telecaller/leads/${leadId}/heal-disposition`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                last_call_result: disp.result,
                last_call_label: disp.label,
                last_lost_reason: disp.lostReason,
                last_call_status: log?.call_status || 'ANSWERED',
                status: disp.leadStatus,
                telecaller_remarks: String(log?.notes || '')
                  .replace(/^\[[^\]]+\]\s*/, '')
                  .trim() || null,
                total_calls: Math.max(Number(leadData?.total_calls || 0), logs.length),
              }),
            });
            if (healRes.ok) {
              const healed = await healRes.json().catch(() => ({}));
              if (healed?.lead) {
                setLead(sanitizeLead(healed.lead as Record<string, any>));
              } else {
                setLead({
                  ...safeLead,
                  status: disp.leadStatus || safeLead.status,
                  total_calls: Math.max(Number(leadData?.total_calls || 0), logs.length),
                  coupon_meta: {
                    ...meta,
                    last_call_result: disp.result,
                    last_call_label: disp.label,
                    last_lost_reason: disp.lostReason,
                    last_call_status: log?.call_status || 'ANSWERED',
                  },
                });
              }
            }
          } catch (e) {
            console.warn('heal disposition from call logs failed', e);
          }
          break;
        }
      }

      // Fetch follow-ups
      const { data: followUpsData } = await supabase
        .from('telecaller_follow_ups')
        .select('*, telecaller:telecaller_id(full_name)')
        .eq('lead_id', leadId)
        .order('scheduled_time', { ascending: false });

      // Hide reminders the system closed (Lost cancels them; older rows were auto-closed as COMPLETED).
      setFollowUps((followUpsData || []).filter((fu: any) => !followUpAutoClosed(fu)));

    } catch (error) {
      console.error('Error fetching lead details:', error);
    } finally {
      setLoading(false);
    }
  }

  async function handleClickToCall() {
    if (!lead?.customer_phone || callingRef.current) return;
    callingRef.current = true;
    setCalling(true);
    try {
      const result = await requestClickToCall({
        to: String(lead.customer_phone),
        leadId,
      });
      if (!result.ok) {
        toast.error(result.error || 'Could not send the call to your phone');
      }
    } finally {
      callingRef.current = false;
      setCalling(false);
    }
  }

  async function handleAddCallLog() {
    try {
      const selected =
        activityOptions.find((o) => o.id === callLogData.activity) || activityOptions[0];
      const needsLost = Boolean(selected.requires_lost_reason) || selected.id === 'LOST';
      const resolvedLost = needsLost ? callLogData.lost_reason.trim() || 'Other Reasons' : '';
      const resolvedOther = selected.id === 'OTHER' ? callLogData.other_reason.trim() : '';
      const statusLabel = needsLost
        ? `Lost · ${resolvedLost}`
        : resolvedOther
          ? `Other · ${resolvedOther}`
          : selected.label;
      const notesParts = [`[${statusLabel}]`, callLogData.notes.trim() || null].filter(Boolean);

      const res = await fetch('/api/telecaller/calls/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lead_id: leadId,
          call_type: 'OUTBOUND',
          call_status: selected.call_status,
          call_duration: callLogData.call_duration ? parseInt(callLogData.call_duration) : null,
          outcome: selected.outcome,
          activity: selected.id,
          pipeline_status: selected.lead_status,
          notes: notesParts.join(' '),
          phone_number: lead?.customer_phone,
        }),
      });

      if (res.ok) {
        setCallLogData({
          call_status: 'NO_ANSWER',
          call_duration: '',
          outcome: null,
          activity: 'RINGING',
          lost_reason: '',
          other_reason: '',
          notes: ''
        });
        setShowCallLogForm(false);
        fetchLeadDetails();
        setTimelineRefreshKey((k) => k + 1);
        alert('Call log added successfully!');
      } else {
        const errJson = await res.json().catch(() => ({}));
        console.error('Call log API error:', errJson);
        alert(errJson?.error || 'Failed to add call log');
      }
    } catch (error) {
      console.error('Error adding call log:', error);
      alert('Failed to add call log');
    }
  }

  function beginEditFollowUp(fu: any) {
    if (editingFollowUpId === String(fu.id)) {
      setEditingFollowUpId(null);
      return;
    }
    const when = fu?.scheduled_time ? new Date(fu.scheduled_time) : null;
    const stamp =
      when && !Number.isNaN(when.getTime()) ? `${istYmd(when)}T${istHm(when).slice(0, 5)}` : '';
    setFollowUpData({
      follow_up_type: String(fu.follow_up_type || 'CALLBACK'),
      scheduled_time: stamp,
      reason: String(fu.reason || ''),
      priority: String(fu.priority || 'NORMAL'),
    });
    setEditingFollowUpId(String(fu.id));
    setShowFollowUpForm(false);
  }

  async function deleteFollowUp(id: string) {
    if (!window.confirm('Delete this reminder?')) return;
    const supabase = createClient();
    const { error } = await supabase.from('telecaller_follow_ups').delete().eq('id', id);
    if (error) {
      const { error: cancelErr } = await supabase
        .from('telecaller_follow_ups')
        .update({ status: 'CANCELLED' })
        .eq('id', id);
      if (cancelErr) {
        alert(cancelErr.message || 'Could not delete reminder');
        return;
      }
    }
    if (editingFollowUpId === id) setEditingFollowUpId(null);
    fetchLeadDetails();
  }

  async function handleAddFollowUp() {
    const supabase = createClient();

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      // Resolve users_login profile robustly (email -> phone -> id)
      const email = (user.email || '').trim();
      const phone = (user.phone || '').trim();
      const selectCols = 'id';

      const { data: byEmail } = email
        ? await supabase.from('users_login').select(selectCols).ilike('email', email).maybeSingle()
        : { data: null as any };
      const { data: byPhone } = !byEmail && phone
        ? await supabase.from('users_login').select(selectCols).eq('phone', phone).maybeSingle()
        : { data: null as any };
      const { data: byId } = !byEmail && !byPhone
        ? await supabase.from('users_login').select(selectCols).eq('id', user.id).maybeSingle()
        : { data: null as any };
      const userProfile = byEmail || byPhone || byId;

      const scheduledRaw = String(followUpData.scheduled_time || '');
      const scheduledYmd = scheduledRaw.slice(0, 10);
      const scheduledHm = scheduledRaw.includes('T') ? scheduledRaw.slice(11, 16) : '';
      const scheduledIso = istDateTimeToIso(scheduledYmd, scheduledHm);
      if (!scheduledIso) {
        alert('Pick follow-up date and time');
        return;
      }

      const payload = {
        follow_up_type: followUpData.follow_up_type,
        scheduled_time: scheduledIso,
        reason: followUpData.reason,
        priority: followUpData.priority,
      };

      const { error } = editingFollowUpId
        ? await supabase.from('telecaller_follow_ups').update(payload).eq('id', editingFollowUpId)
        : await supabase.from('telecaller_follow_ups').insert([{
            ...payload,
            lead_id: leadId,
            telecaller_id: userProfile?.id,
            status: 'PENDING',
          }]);

      if (!error) {
        await supabase
          .from('service_leads')
          .update({
            follow_up_required: true,
            next_follow_up_at: scheduledIso
          })
          .eq('id', leadId);

        setFollowUpData({
          follow_up_type: 'CALLBACK',
          scheduled_time: '',
          reason: '',
          priority: 'NORMAL'
        });
        setEditingFollowUpId(null);
        setShowFollowUpForm(false);
        setTimelineRefreshKey((k) => k + 1);
        fetchLeadDetails();
        alert(editingFollowUpId ? 'Reminder updated' : 'Follow-up scheduled successfully!');
      }
    } catch (error) {
      console.error('Error adding follow-up:', error);
      alert('Failed to schedule follow-up');
    }
  }

  async function openSharePanel() {
    setShareOpen(true);
    setPeersLoading(true);
    try {
      const res = await fetch('/api/telecaller/crm/transfer?peers=1');
      const json = await res.json().catch(() => ({}));
      setPeers(Array.isArray(json?.peers) ? json.peers : []);
    } catch {
      setPeers([]);
    } finally {
      setPeersLoading(false);
    }
  }

  async function assignOrTransferTelecaller(toId: string) {
    if (!toId) return;
    setAssigningTc(true);
    try {
      if (isLeadManager) {
        const res = await fetch('/api/lead-manager/assign-telecaller', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lead_id: leadId, telecaller_id: toId }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) throw new Error(json.error || 'Assign failed');
      } else {
        const res = await fetch('/api/telecaller/crm/transfer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            lead_id: leadId,
            to_telecaller_id: toId,
            transfer_type: 'TRANSFER',
            reason: 'Transferred from lead detail',
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) throw new Error(json.error || 'Transfer failed');
      }
      setShareOpen(false);
      await fetchLeadDetails();
      alert(isLeadManager ? 'Telecaller assigned' : 'Lead updated');
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : 'Failed');
    } finally {
      setAssigningTc(false);
    }
  }

  const PIPELINE = [
    { id: 'NEW', label: 'Fresh' },
    { id: 'INTERESTED', label: 'Interested' },
    { id: 'WILL_VISIT', label: 'Will Visit' },
    { id: 'VALIDATED', label: 'Confirmed' },
    { id: 'IN_PROGRESS', label: 'In Service' },
    { id: 'COMPLETED', label: 'Done' },
  ] as const;

  function pipelineActiveIndex(l: any): number {
    const result = String(l?.coupon_meta?.last_call_result || '').toUpperCase();
    const status = String(l?.status || '').toUpperCase();
    if (status === 'REJECTED' || result === 'LOST') return -1;
    if (status === 'COMPLETED') return 5;
    if (status === 'IN_PROGRESS') return 4;
    if (status === 'VALIDATED' || result === 'BOOKING_CONFIRMED') return 3;
    if (result === 'WILL_VISIT') return 2;
    if (result === 'INTERESTED') return 1;
    if (l?.is_incomplete) return 0;
    return 0;
  }

  const draftPin = String(pricingDraft.pincode || '').replace(/\D/g, '').slice(0, 6);
  const savedPin = String(lead?.pincode || '').replace(/\D/g, '').slice(0, 6);
  const pricingPin = /^\d{6}$/.test(draftPin) ? draftPin : savedPin;
  const draftCar = String(pricingDraft.carModel || '').trim();
  const savedCar = [lead?.vehicle_make, lead?.vehicle_model].filter(Boolean).join(' ').trim();
  const pricingCar = draftCar || savedCar;
  const pincodeFieldError = !/^\d{6}$/.test(pricingPin) ? '6-digit pincode required' : undefined;
  const carModelFieldError = !pricingCar ? 'Car model required for pricing' : undefined;
  const sendPricingReady = /^\d{6}$/.test(pricingPin) && Boolean(pricingCar);
  const legacyCarBanner =
    !isPanel && carModelFieldError
      ? 'Car model is empty on this lead. Send pricing stops until the car model is filled.'
      : '';
  const pricingBanner = pricingNotice || legacyCarBanner;

  const sendPricingWhatsApp = async () => {
    const pincode = pricingPin;
    const carModel = pricingCar;
    const serviceTypeIds = parseIds(lead?.service_type_ids);
    const meta = lead?.coupon_meta && typeof lead.coupon_meta === 'object' ? lead.coupon_meta : {};
    const savedCategories = Array.isArray((meta as any).pricing_categories)
      ? (meta as any).pricing_categories.map((c: any) => String(c || '').trim()).filter(Boolean)
      : [];
    const pricingCategories = savedCategories.length ? savedCategories : ['Car Periodic Service'];
    if (!/^\d{6}$/.test(pincode)) {
      setPricingNotice('');
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLInputElement>('input[name="pincode"]');
        el?.focus();
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      return;
    }
    if (!carModel) {
      setPricingNotice('');
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLInputElement>('input[name="crm_car_model"]');
        el?.focus();
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      return;
    }
    setPricingNotice('');
    const modeHint = serviceTypeIds.length ? 'selected plan(s) only' : `all ${pricingCategories.join(', ')} plans`;
    if (!confirm(`Send pricing (${modeHint}) · ${carModel} · PIN ${pincode}?`)) return;
    setSendingPricing(true);
    try {
      const res = await fetch(`/api/telecaller/leads/${leadId}/send-pricing`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pincode,
          carModel,
          serviceTypeIds: serviceTypeIds.length ? serviceTypeIds : undefined,
          categories: serviceTypeIds.length ? (pricingCategories.length ? pricingCategories : undefined) : pricingCategories,
        }),
      });
      const json = await res.json().catch(() => ({}));
      const message = String(json?.message || json?.error || '');
      if (!res.ok || !json?.success || /whatsapp send failed|could not send/i.test(message)) {
        throw new Error(message || 'Failed to send pricing');
      }
      setPricingNotice('');
      alert(message || 'Pricing sent on WhatsApp.');
    } catch (e: any) {
      const message = e?.message || 'Could not send pricing link.';
      setPricingNotice(message);
      alert(message);
    } finally {
      setSendingPricing(false);
    }
  };

  if (loading) {
    return wrap(
      <div className="flex items-center justify-center h-48 sm:h-64">
        <div className="text-center">
          <div className="animate-spin rounded-full h-10 w-10 sm:h-11 sm:w-11 md:h-12 md:w-12 border-b-2 border-brand-primary mx-auto"></div>
          <p className="mt-3 sm:mt-4 text-gray-600 text-sm sm:text-base">Loading lead details...</p>
        </div>
      </div>,
    );
  }

  if (!lead) {
    return wrap(
      <div className="card text-center py-12">
          <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
          <p className="text-gray-500">Lead not found</p>
          <Link href={`${base}/leads`} className="btn btn-primary mt-4">
            Back to Leads
          </Link>
        </div>,
    );
  }

  const panelHeader = isPanel ? (
    <div className="sticky top-0 z-40 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-white px-3 py-2 sm:px-4">
      <div className="min-w-0 flex-1">
        <h3 className="flex min-w-0 items-center gap-1.5 text-sm font-bold text-gray-900 sm:text-base">
          <Car className="h-4 w-4 shrink-0 text-brand-primary" />
          <span className="truncate">Service Lead Details</span>
          {lead.customer_name || lead.customer_phone ? (
            <span className="hidden font-normal text-gray-500 sm:inline">
              · {[lead.customer_name, lead.customer_phone].filter(Boolean).join(' · ')}
            </span>
          ) : null}
        </h3>
        {repeatCustomer ? (
          <p className="mt-0.5 truncate pl-5 text-[10px] font-semibold text-amber-800">
            Repeat Customer{repeatRemark ? ` · ${repeatRemark}` : ''}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <div id="lead-panel-header-actions" className="flex flex-wrap items-center gap-1.5" />
        {onPanelClose ? (
          <button
            type="button"
            onClick={onPanelClose}
            className="rounded-lg p-2 text-gray-600 hover:bg-gray-100"
            aria-label="Close lead"
          >
            <X className="h-5 w-5" />
          </button>
        ) : null}
      </div>
      {pricingBanner ? (
        <p className="absolute left-4 right-4 top-full z-30 mt-0.5 text-[11px] font-semibold text-rose-600">
          {pricingBanner}
        </p>
      ) : null}
    </div>
  ) : null;

  return wrap(
    <>
      <div
        className={
          isPanel
            ? 'flex h-full min-h-0 w-full min-w-0 flex-col bg-white'
            : editing
              ? 'lead-page-frame mx-auto w-full min-w-0 max-w-none'
              : 'mx-auto w-full min-w-0 max-w-none space-y-4 pb-8 sm:space-y-5'
        }
      >
        {panelHeader}
        {!isPanel ? (
          <div className="lg:hidden">
            <div className="rounded-t-2xl bg-[#004AAD] px-4 pb-12 pt-4">
              <div className="flex items-center gap-3">
                {!isEmbed ? (
                  <button type="button" onClick={leaveLead} className="rounded-full bg-white/15 p-2" aria-label="Back">
                    <ArrowLeft className="h-5 w-5 text-white" />
                  </button>
                ) : null}
                <div className="min-w-0 flex-1">
                  <p className="text-base font-extrabold text-white" style={{ color: '#ffffff' }}>Lead details</p>
                  <p className="text-xs font-semibold text-white/80">#{lead.lead_number || '—'}</p>
                </div>
                <button
                  type="button"
                  onClick={() => (editing ? exitEditing() : setEditing(true))}
                  className="rounded-full bg-white/15 p-2"
                  aria-label={editing ? 'Close edit' : 'Edit lead'}
                >
                  <Pencil className="h-4 w-4 text-white" />
                </button>
              </div>
              <div className="mt-4 flex items-center gap-3">
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-white text-lg font-extrabold text-[#1E3A8A]">
                  {webLeadInitials(lead.customer_name)}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-2xl font-extrabold text-white" style={{ color: '#ffffff' }}>
                    {lead.customer_name || 'Customer'}
                  </p>
                  <span className="mt-1 inline-flex max-w-full items-center rounded-full bg-white px-2.5 py-1 text-xs font-bold text-indigo-900">
                    {leadDisplayStatus(lead)}
                  </span>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2 rounded-2xl bg-white/15 px-3 py-3">
                <Phone className="h-4 w-4 shrink-0 text-white" />
                <span className="min-w-0 flex-1 truncate text-base font-bold text-white">{lead.customer_phone || 'No phone'}</span>
                {lead.customer_phone ? (
                  <button
                    type="button"
                    aria-label="Copy phone"
                    onClick={() => {
                      void navigator.clipboard.writeText(String(lead.customer_phone));
                      toast.success('Phone copied');
                    }}
                  >
                    <Copy className="h-4 w-4 text-white" />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="relative z-10 -mt-8 mx-2 rounded-2xl bg-white p-3 shadow-md">
              <div className="grid grid-cols-4 gap-1">
                <button type="button" disabled={calling || !lead.customer_phone} onClick={() => void handleClickToCall()} className="flex flex-col items-center gap-1.5 disabled:opacity-50">
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1D4ED8] text-white"><PhoneCall className="h-5 w-5" /></span>
                  <span className="text-[11px] font-bold text-slate-700">Call</span>
                </button>
                <button
                  type="button"
                  disabled={!lead.customer_phone}
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent('myfng:open-wa-chat', {
                      detail: { phone: String(lead.customer_phone || '').replace(/\D/g, ''), preview: lead.problem_description || undefined },
                    }));
                  }}
                  className="flex flex-col items-center gap-1.5 disabled:opacity-50"
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700"><WhatsAppIcon className="h-5 w-5" /></span>
                  <span className="text-[11px] font-bold text-slate-700">WhatsApp</span>
                </button>
                <button type="button" disabled={sendingPricing} onClick={() => void sendPricingWhatsApp()} className="flex flex-col items-center gap-1.5 disabled:opacity-50">
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-100 text-violet-700"><MessageSquare className="h-5 w-5" /></span>
                  <span className="text-[11px] font-bold text-slate-700">Pricing</span>
                </button>
                <button
                  type="button"
                  onClick={() => document.getElementById('lead-call-reminders')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  className="flex flex-col items-center gap-1.5"
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-700"><Bell className="h-5 w-5" /></span>
                  <span className="text-[11px] font-bold text-slate-700">Remind</span>
                </button>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-100 pt-3">
                {[serviceGroups.flatMap((g) => g.names)[0] || lead.service_type, lead.city].filter(Boolean).length ? (
                  <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-bold text-blue-700">
                    {[serviceGroups.flatMap((g) => g.names)[0] || lead.service_type, lead.city].filter(Boolean).join(' · ')}
                  </span>
                ) : null}
                {lead.created_at ? (
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-600">Created {formatDateTime(lead.created_at)}</span>
                ) : null}
                {lead.assigned_telecaller?.full_name ? (
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-600">Owner · {lead.assigned_telecaller.full_name}</span>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
        {!isPanel ? (
          <PendingBookingBanner
            lead={lead}
            calling={calling}
            onCall={() => void handleClickToCall()}
            onUpdated={() => {
              setTimelineRefreshKey((k) => k + 1);
              void fetchLeadDetails();
            }}
          />
        ) : null}
        {!isPanel ? <BookingPriceCard leadId={String(leadId)} className="mb-3" /> : null}
        {editing ? (
          isPanel ? (
            <>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 py-2 pb-28 sm:px-3">
              <CrmLeadEditForm
                leadId={leadId}
                seedLead={lead}
                embedded
                bookingsPanelStyle
                isLeadManagerRole={isLeadManager}
                calling={calling}
                onCancel={onPanelClose || exitEditing}
                onSaved={() => {
                  setTimelineRefreshKey((k) => k + 1);
                  void fetchLeadDetails();
                }}
                onActivity={() => setTimelineRefreshKey((k) => k + 1)}
                onCall={() => void handleClickToCall()}
                onWhatsApp={() => {
                  window.dispatchEvent(
                    new CustomEvent('myfng:open-wa-chat', {
                      detail: {
                        phone: String(lead?.customer_phone || '').replace(/\D/g, ''),
                        preview: lead?.problem_description || undefined,
                      },
                    }),
                  );
                }}
                onShare={() => void openSharePanel()}
                onDraftChange={setPricingDraft}
                externalFieldErrors={{
                  ...(pincodeFieldError ? { pincode: pincodeFieldError } : {}),
                  ...(carModelFieldError ? { vehicle_make: carModelFieldError } : {}),
                }}
              />
              <LeadTimelinePanel
                leadId={leadId}
                lead={lead}
                callLogs={callLogs}
                refreshKey={timelineRefreshKey}
                openTaskSignal={openTaskSignal}
              />
            </div>
            {lead ? (
              <LeadPanelQuickActions
                calling={calling}
                sendingPricing={sendingPricing}
                sendPricingReady={sendPricingReady}
                phone={lead.customer_phone}
                onCall={() => void handleClickToCall()}
                onWhatsApp={() => {
                  window.dispatchEvent(
                    new CustomEvent('myfng:open-wa-chat', {
                      detail: {
                        phone: String(lead.customer_phone || '').replace(/\D/g, ''),
                        preview: lead.problem_description || undefined,
                      },
                    }),
                  );
                }}
                onTask={() => {
                  setOpenTaskSignal((n) => n + 1);
                  requestAnimationFrame(() => {
                    document
                      .getElementById(`lead-timeline-${leadId}`)
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  });
                }}
                onSendPricing={() => void sendPricingWhatsApp()}
                onLeadIq={() => window.dispatchEvent(new CustomEvent('myfng:open-lead-iq'))}
              />
            ) : null}
            </>
          ) : (
          <ResizableLeadSidebarLayout
            unifiedScroll={isPanel}
            main={
              <div className="min-w-0 space-y-4">
              <CrmLeadEditForm
                leadId={leadId}
                seedLead={lead}
                embedded
                isLeadManagerRole={isLeadManager}
                calling={calling}
                onCancel={exitEditing}
                onSaved={() => void finishEditing()}
                onActivity={() => setTimelineRefreshKey((k) => k + 1)}
                onCall={() => void handleClickToCall()}
                onWhatsApp={() => {
                  window.dispatchEvent(
                    new CustomEvent('myfng:open-wa-chat', {
                      detail: {
                        phone: String(lead?.customer_phone || '').replace(/\D/g, ''),
                        preview: lead?.problem_description || undefined,
                      },
                    }),
                  );
                }}
                onShare={() => void openSharePanel()}
                onDraftChange={setPricingDraft}
              />
              </div>
            }
            sidebar={
              <div className="z-20 min-w-0 space-y-3 lg:pr-1">
              <div id="lead-sidebar-save" className="lg:sticky lg:top-0 lg:z-20 lg:bg-[#f4f7fb] lg:pb-1" />
              {/* "Open your MyFNG app" card shows here while a website call waits for the phone. */}
              <div id="lead-dial-handoff-slot" className="empty:hidden" />
              <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                <h3 className="font-black text-[#023D95] mb-3">Quick stats</h3>
                <div className="space-y-2.5">
                  <StatItem
                    label="Total calls"
                    value={Math.max(Number(lead?.total_calls || 0), callLogs.length)}
                    icon={<PhoneCall className="w-4 h-4" />}
                  />
                  {lead?.last_call_at ? (
                    <StatItem
                      label="Last call"
                      value={formatDateTime(lead.last_call_at)}
                      icon={<Clock className="w-4 h-4" />}
                    />
                  ) : null}
                </div>
                <button
                  type="button"
                  disabled={sendingPricing}
                  onClick={() => void sendPricingWhatsApp()}
                  className="mt-3 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] text-white py-2.5 text-sm font-bold disabled:opacity-50"
                >
                  <WhatsAppIcon className="w-4 h-4" />
                  {sendingPricing ? 'Sending…' : 'Send pricing on WhatsApp'}
                </button>
                {pricingBanner ? (
                  <p className="mt-2 text-xs font-semibold leading-snug text-rose-600">{pricingBanner}</p>
                ) : null}
              </div>

              <div id="lead-call-reminders" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 shadow-sm">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-black text-[#023D95] flex items-center gap-1.5">
                    <Clock className="w-4 h-4" /> Call reminders
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingFollowUpId(null);
                      setFollowUpData({
                        follow_up_type: 'CALLBACK',
                        scheduled_time: '',
                        reason: '',
                        priority: 'NORMAL',
                      });
                      setShowFollowUpForm(!showFollowUpForm);
                    }}
                    className="text-xs font-bold text-[#004AAD]"
                  >
                    + Create
                  </button>
                </div>
                {showFollowUpForm && (
                  <CallReminderForm
                    value={followUpData}
                    onChange={setFollowUpData}
                    onSubmit={() => void handleAddFollowUp()}
                  />
                )}
                {followUps.length === 0 ? (
                  <p className="text-sm text-slate-400">No reminders yet</p>
                ) : (
                  <div className="space-y-2">
                    {(showAllReminders ? followUps : followUps.slice(0, 2)).map((fu: any) => (
                      <div
                        key={fu.id}
                        className={`rounded-lg p-2.5 text-xs border ${
                          fu.status === 'PENDING'
                            ? 'border-violet-200 bg-violet-50'
                            : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-bold text-violet-900">{fu.follow_up_type || 'Reminder'}</p>
                            <p className="text-violet-800">
                              {fu.scheduled_time ? formatDateTimeIST(fu.scheduled_time) : '—'}
                            </p>
                            {fu.reason ? <p className="text-slate-600 mt-0.5">{fu.reason}</p> : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => beginEditFollowUp(fu)}
                              className="text-[11px] font-bold text-[#004AAD]"
                            >
                              Modify
                            </button>
                            <button
                              type="button"
                              aria-label="Delete reminder"
                              onClick={() => void deleteFollowUp(String(fu.id))}
                              className="inline-flex h-6 w-6 items-center justify-center rounded text-rose-600 hover:bg-rose-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        {editingFollowUpId === fu.id ? (
                          <div className="mt-2">
                            <CallReminderForm
                              value={followUpData}
                              onChange={setFollowUpData}
                              onSubmit={() => void handleAddFollowUp()}
                              submitLabel="Update"
                            />
                          </div>
                        ) : null}
                      </div>
                    ))}
                    {followUps.length > 2 ? (
                      <button
                        type="button"
                        onClick={() => setShowAllReminders((v) => !v)}
                        className="w-full pt-1 text-center text-xs font-bold text-[#004AAD]"
                      >
                        {showAllReminders ? 'Show less' : 'Show all reminders'}
                      </button>
                    ) : null}
                  </div>
                )}
              </div>

              <LeadTimelinePanel
                leadId={leadId}
                lead={lead}
                callLogs={callLogs}
                refreshKey={timelineRefreshKey}
              />
              {canSeeAppActivity ? (
              <AppActivityTimeline
                leadId={leadId}
                phone={lead.customer_phone ? String(lead.customer_phone) : null}
              />
              ) : null}
            </div>
            }
          />
          )
        ) : (
          <>
        <div className="relative overflow-hidden rounded-2xl bg-[#023D95] text-white p-4 sm:p-6 shadow-lg">
          <div className="relative flex flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                {!isEmbed ? (
                  <button type="button" onClick={leaveLead} className="rounded-xl bg-white/15 hover:bg-white/25 p-2 shrink-0">
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                ) : null}
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-blue-100">
                    {isLeadManager ? 'Lead Manager · Service Lead Details' : 'Telecaller · Service Lead Details'}
                  </p>
                  <h1 className="mt-0.5 flex items-center gap-2 text-xl font-black text-white sm:text-2xl md:text-3xl">
                    {hasMembership ? <Crown className="h-6 w-6 shrink-0 text-purple-300" aria-label="Membership customer" /> : null}
                    <span className="truncate">{lead.customer_name || 'Unknown customer'}</span>
                  </h1>
                  <p className="text-sm text-blue-50 mt-1 flex flex-wrap gap-x-3 gap-y-1">
                    <span className="font-mono font-bold text-white">#{lead.lead_number}</span>
                    <span className="text-white/95">{lead.customer_phone}</span>
                    <span className="text-white/90">Created {formatDateTime(lead.created_at)}</span>
                  </p>
                  {repeatCustomer ? (
                    <p className="mt-2 inline-flex max-w-full rounded-lg bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-950">
                      Repeat Customer{repeatRemark ? ` · ${repeatRemark}` : ''}
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                {lead.customer_phone ? (
                  <button
                    type="button"
                    disabled={calling}
                    title="Click to call"
                    aria-label="Call"
                    onClick={() => void handleClickToCall()}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white shadow disabled:opacity-60"
                  >
                    <PhoneCall className="w-4 h-4" />
                  </button>
                ) : null}
                {lead.customer_phone ? (
                  <button
                    type="button"
                    title="WhatsApp"
                    aria-label="WhatsApp"
                    onClick={() => {
                      window.dispatchEvent(
                        new CustomEvent('myfng:open-wa-chat', {
                          detail: {
                            phone: String(lead.customer_phone || '').replace(/\D/g, ''),
                            preview: lead.problem_description || undefined,
                          },
                        }),
                      );
                    }}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#25D366] hover:bg-[#1ebe57] text-white shadow"
                  >
                    <WhatsAppIcon className="w-4 h-4" />
                  </button>
                ) : null}
                <button
                  type="button"
                  title={isLeadManager ? 'Assign to a telecaller' : 'Transfer to another telecaller'}
                  aria-label={isLeadManager ? 'Assign to a telecaller' : 'Transfer to another telecaller'}
                  onClick={() => void openSharePanel()}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-white px-3 text-sm font-bold text-[#004AAD] shadow hover:bg-blue-50"
                >
                  <ArrowRightLeft className="w-4 h-4" />
                  {isLeadManager ? 'Assign' : 'Transfer'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-white/20 px-3 py-1 text-xs font-bold">{leadDisplayStatus(lead)}</span>
              <span className="rounded-full bg-white/15 px-3 py-1 text-xs font-semibold">Priority {lead.lead_priority || 'NORMAL'}</span>
              {lead.assigned_telecaller?.full_name ? (
                <span className="rounded-full bg-indigo-300/30 px-3 py-1 text-xs font-semibold inline-flex items-center gap-1">
                  <Users className="w-3.5 h-3.5" /> TC: {lead.assigned_telecaller.full_name}
                </span>
              ) : (
                <span className="rounded-full bg-rose-400/30 px-3 py-1 text-xs font-semibold">Telecaller unassigned</span>
              )}
              {lead.workshop?.name ? (
                <span className="rounded-full bg-white/15 px-3 py-1 text-xs font-semibold inline-flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5" /> {lead.workshop.name}
                </span>
              ) : null}
            </div>

            <div className="rounded-xl bg-white/10 p-3 overflow-x-auto">
              <div className="flex items-center gap-1 min-w-[520px]">
                {PIPELINE.map((step, idx) => {
                  const active = pipelineActiveIndex(lead);
                  const lost = active < 0;
                  const done = !lost && idx <= active;
                  const current = !lost && idx === active;
                  return (
                    <div key={step.id} className="flex items-center flex-1 min-w-0">
                      <div className={`flex-1 rounded-lg px-2 py-1.5 text-center text-[10px] sm:text-[11px] font-bold truncate ${
                        lost ? 'bg-rose-500/40 text-white' : done ? (current ? 'bg-white text-[#023D95]' : 'bg-emerald-400/80 text-emerald-950') : 'bg-white/10 text-blue-100'
                      }`}>{step.label}</div>
                      {idx < PIPELINE.length - 1 ? <div className={`w-2 h-0.5 shrink-0 ${done ? 'bg-emerald-300' : 'bg-white/20'}`} /> : null}
                    </div>
                  );
                })}
              </div>
              {pipelineActiveIndex(lead) < 0 ? (
                <p className="text-[11px] text-rose-100 mt-2 font-semibold">Lead marked Lost / Rejected</p>
              ) : null}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
          <div className="lg:col-span-2 space-y-4 sm:space-y-5">
            <div className="rounded-2xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
              <h2 className="text-base sm:text-lg font-black text-[#023D95] flex items-center gap-2 mb-3"><User className="w-5 h-5" /> Customer</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <InfoItem icon={<User className="w-4 h-4" />} label="Name" value={lead.customer_name || '—'} />
                <InfoItem icon={<Phone className="w-4 h-4" />} label="Phone" value={lead.customer_phone || '—'} />
                {lead.customer_alternate_phone ? <InfoItem icon={<Phone className="w-4 h-4" />} label="Alternate" value={lead.customer_alternate_phone} /> : null}
                {lead.customer_email ? <InfoItem icon={<Mail className="w-4 h-4" />} label="Email" value={lead.customer_email} /> : null}
                <InfoItem icon={<MapPin className="w-4 h-4" />} label="City" value={lead.city || 'N/A'} />
                <InfoItem icon={<MapPin className="w-4 h-4" />} label="Pincode" value={lead.pincode || 'N/A'} />
                <InfoItem
                  icon={<MapPin className="w-4 h-4" />}
                  label="Address"
                  value={lead.customer_address || lead.pickup_address || 'N/A'}
                  className="sm:col-span-2"
                />
              </div>
            </div>

            {(() => {
              const referredBy = parseReferredBy(lead?.coupon_meta);
              if (!referredBy && referredTo.length === 0) return null;
              return (
                <div className="rounded-2xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
                  <h2 className="text-base sm:text-lg font-black text-[#023D95] flex items-center gap-2 mb-3">
                    <Users className="w-5 h-5" /> References
                  </h2>
                  {referredBy ? (
                    <div className="mb-3">
                      <p className="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1">Referred by</p>
                      {referredBy.lead_id ? (
                        <Link href={`${base}/leads/${referredBy.lead_id}`} className="text-sm font-bold text-[#023D95] hover:underline">
                          {referredByLabel(referredBy)}
                        </Link>
                      ) : (
                        <p className="text-sm font-semibold text-slate-800">{referredByLabel(referredBy)}</p>
                      )}
                    </div>
                  ) : null}
                  {referredTo.length > 0 ? (
                    <div className="overflow-x-auto">
                      <p className="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1.5">They referred</p>
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-left text-[11px] font-bold uppercase text-slate-400">
                            <th className="pb-2 pr-3">Name</th>
                            <th className="pb-2 pr-3">Number</th>
                            <th className="pb-2">Lead</th>
                          </tr>
                        </thead>
                        <tbody>
                          {referredTo.map((row) => (
                            <tr key={row.id} className="border-t border-slate-100">
                              <td className="py-2 pr-3 font-semibold">{row.customer_name || '—'}</td>
                              <td className="py-2 pr-3 text-slate-600">{row.customer_phone || '—'}</td>
                              <td className="py-2">
                                <Link href={`${base}/leads/${row.id}`} className="font-bold text-[#023D95] hover:underline">
                                  {row.lead_number || 'Open'}
                                </Link>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </div>
              );
            })()}

            <div className="rounded-2xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
              <h2 className="text-base sm:text-lg font-black text-[#023D95] flex items-center gap-2 mb-3"><Car className="w-5 h-5" /> Vehicle</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <InfoItem icon={<Car className="w-4 h-4" />} label="Registration" value={lead.vehicle_number || 'Not provided'} />
                <InfoItem
                  icon={<Car className="w-4 h-4" />}
                  label="Make / Model"
                  value={
                    [lead.vehicle_make, lead.vehicle_model]
                      .map((v) => String(v || '').trim())
                      .filter((v) => v && v.toUpperCase() !== 'NA')
                      .join(' ') || 'N/A'
                  }
                />
                {lead.vehicle_variant ? <InfoItem icon={<Car className="w-4 h-4" />} label="Variant" value={lead.vehicle_variant} /> : null}
                {lead.vehicle_year ? <InfoItem icon={<Calendar className="w-4 h-4" />} label="Year" value={String(lead.vehicle_year)} /> : null}
                {lead.vehicle_fuel_type ? <InfoItem icon={<Car className="w-4 h-4" />} label="Fuel" value={lead.vehicle_fuel_type} /> : null}
              </div>
              {(() => {
                const second = parseSecondCar(lead?.coupon_meta);
                if (second) {
                  return (
                    <div className="mt-3 rounded-xl border border-sky-100 bg-sky-50 px-3 py-2.5">
                      <p className="text-[11px] font-bold uppercase tracking-wide text-sky-700">Second car</p>
                      <p className="mt-0.5 text-sm font-semibold text-slate-800">{secondCarLabel(second) || '—'}</p>
                    </div>
                  );
                }
                return (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className="mt-3 inline-flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm font-bold text-sky-800 hover:bg-sky-100"
                  >
                    <Car className="w-4 h-4" />
                    Add second car
                  </button>
                );
              })()}
            </div>

            <div className="rounded-2xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
              <h2 className="text-base sm:text-lg font-black text-[#023D95] flex items-center gap-2 mb-3"><FileText className="w-5 h-5" /> Service</h2>
              <div className="space-y-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-slate-500 mb-1.5">Service types</p>
                  {serviceGroups.length > 0 ? serviceGroups.map((group) => (
                    <div key={group.category} className="mb-2">
                      <p className="text-[11px] font-bold text-blue-800/80 uppercase tracking-wide mb-1">{titleCaseCat(group.category)}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {group.names.map((n) => (
                          <span key={n} className="rounded-full bg-blue-50 text-blue-800 px-2.5 py-0.5 text-xs font-semibold ring-1 ring-blue-100">{n}</span>
                        ))}
                      </div>
                    </div>
                  )) : <p className="text-sm text-slate-500">Not specified</p>}
                </div>
                {(lead.problem_description || lead.description) ? (
                  <div className="rounded-xl bg-slate-50 border border-slate-100 p-3">
                    <p className="text-xs font-bold text-slate-500 uppercase mb-1">Customer message</p>
                    <p className="text-sm text-slate-800 whitespace-pre-wrap">{lead.problem_description || lead.description}</p>
                  </div>
                ) : null}
                {lead.payment_mode ? (
                  <p className="text-sm text-slate-700"><span className="font-bold">Payment:</span> {lead.payment_mode}</p>
                ) : null}
                {lead.pickup_required ? (
                  <div className="rounded-xl bg-blue-50 border border-blue-100 p-3">
                    <p className="text-sm font-bold text-blue-800">Pickup required</p>
                    {lead.pickup_address ? <p className="text-sm text-slate-600 mt-1">{lead.pickup_address}</p> : null}
                  </div>
                ) : null}
              </div>
            </div>

            <div className="rounded-2xl border border-amber-100 bg-amber-50/40 p-4 sm:p-5 shadow-sm">
              <h2 className="text-base sm:text-lg font-black text-[#023D95] flex items-center gap-2 mb-3">
                <FileText className="w-5 h-5" /> Payment & pricing
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <InfoItem
                  icon={<FileText className="w-4 h-4" />}
                  label="Estimated amount"
                  value={
                    lead.estimated_amount != null && lead.estimated_amount !== ''
                      ? `Rs ${Number(lead.estimated_amount).toLocaleString('en-IN')}`
                      : '—'
                  }
                />
                <InfoItem
                  icon={<FileText className="w-4 h-4" />}
                  label="Actual / payable"
                  value={
                    lead.actual_amount != null && lead.actual_amount !== ''
                      ? `Rs ${Number(lead.actual_amount).toLocaleString('en-IN')}`
                      : lead.payable_amount != null
                        ? `Rs ${Number(lead.payable_amount).toLocaleString('en-IN')}`
                        : '—'
                  }
                />
                <InfoItem
                  icon={<FileText className="w-4 h-4" />}
                  label="Coupon code"
                  value={
                    lead.coupon_display_code ||
                    lead.coupon_code ||
                    (lead.coupon_meta as any)?.coupon_code ||
                    '—'
                  }
                />
                <InfoItem
                  icon={<FileText className="w-4 h-4" />}
                  label="Discount"
                  value={
                    Number(lead.discount_amount || lead.coupon_display_discount || 0) > 0
                      ? `Rs ${Number(lead.discount_amount || lead.coupon_display_discount).toLocaleString('en-IN')}`
                      : '—'
                  }
                />
                <InfoItem
                  icon={<FileText className="w-4 h-4" />}
                  label="Payment mode"
                  value={lead.payment_mode || '—'}
                />
                <InfoItem
                  icon={<FileText className="w-4 h-4" />}
                  label="Payment status"
                  value={lead.payment_status || '—'}
                />
                {Number((lead.coupon_meta as any)?.wallet_deduction || lead.wallet_deduction || 0) >
                0 ? (
                  <InfoItem
                    icon={<FileText className="w-4 h-4" />}
                    label="Wallet used"
                    value={`Rs ${Number(
                      (lead.coupon_meta as any)?.wallet_deduction || lead.wallet_deduction,
                    ).toLocaleString('en-IN')}`}
                  />
                ) : null}
                {Number((lead.coupon_meta as any)?.service_subtotal || 0) > 0 ? (
                  <InfoItem
                    icon={<FileText className="w-4 h-4" />}
                    label="Service subtotal"
                    value={`Rs ${Number((lead.coupon_meta as any).service_subtotal).toLocaleString('en-IN')}`}
                  />
                ) : null}
              </div>
            </div>

            {isLeadManager ? (
              <div className="rounded-2xl border border-indigo-100 bg-white p-4 sm:p-5 shadow-sm">
                <h2 className="text-base sm:text-lg font-black text-[#023D95] mb-3">
                  Campaign / source (managers)
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <InfoItem
                    icon={<FileText className="w-4 h-4" />}
                    label="Lead source"
                    value={
                      lead.lead_source ||
                      lead.created_from ||
                      lead.booking_source_label ||
                      '—'
                    }
                  />
                  <InfoItem icon={<FileText className="w-4 h-4" />} label="UTM source" value={lead.utm_source || '—'} />
                  <InfoItem icon={<FileText className="w-4 h-4" />} label="UTM medium" value={lead.utm_medium || '—'} />
                  <InfoItem icon={<FileText className="w-4 h-4" />} label="UTM campaign" value={lead.utm_campaign || '—'} />
                  <InfoItem icon={<FileText className="w-4 h-4" />} label="UTM term" value={lead.utm_term || '—'} />
                  <InfoItem icon={<FileText className="w-4 h-4" />} label="UTM content" value={lead.utm_content || '—'} />
                </div>
              </div>
            ) : null}

            <div className="rounded-2xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                <h2 className="text-base sm:text-lg font-black text-[#023D95] flex items-center gap-2">
                  <PhoneCall className="w-5 h-5" /> Log disposition
                </h2>
                <button type="button" onClick={() => setShowCallLogForm(!showCallLogForm)} className="rounded-xl bg-[#004AAD] text-white px-3 py-2 text-xs font-bold">
                  {showCallLogForm ? 'Close' : '+ Log disposition'}
                </button>
              </div>
              {showCallLogForm && (
                <div className="mb-2 p-3 sm:p-4 bg-slate-50 rounded-xl border border-slate-100 space-y-2">
                  <select
                    value={callLogData.activity}
                    onChange={(e) => {
                      const next = e.target.value;
                      const opt = activityOptions.find((o) => o.id === next);
                      const needsLost = Boolean(opt?.requires_lost_reason) || next === 'LOST';
                      setCallLogData({
                        ...callLogData,
                        activity: next,
                        lost_reason: needsLost ? callLogData.lost_reason : '',
                        other_reason: next === 'OTHER' ? callLogData.other_reason : '',
                      });
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                  >
                    {activityOptions.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  {(callLogData.activity === 'LOST' ||
                    activityOptions.find((o) => o.id === callLogData.activity)?.requires_lost_reason) && (
                    <select value={callLogData.lost_reason} onChange={(e) => setCallLogData({ ...callLogData, lost_reason: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl">
                      <option value="">Select lost reason</option>
                      {lostReasons.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                  )}
                  {callLogData.activity === 'OTHER' && (
                    <div className="space-y-2">
                      <select
                        value={callLogData.other_reason}
                        onChange={(e) => setCallLogData({ ...callLogData, other_reason: e.target.value })}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                      >
                        <option value="">Other only</option>
                        {otherReasons.map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                      <div className="flex gap-2">
                        <input
                          value={otherDraft}
                          onChange={(e) => setOtherDraft(e.target.value)}
                          placeholder="Naya other item"
                          className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-xl"
                        />
                        <button
                          type="button"
                          className="rounded-xl bg-[#004AAD] px-3 text-xs font-bold text-white"
                          onClick={async () => {
                            const name = otherDraft.trim();
                            if (!name) return;
                            const res = await fetch('/api/lead-manager/statuses', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ action: 'create_other_reason', name }),
                            });
                            const json = await res.json().catch(() => ({}));
                            if (!res.ok && res.status !== 409) {
                              alert(json?.error || 'Could not add');
                              return;
                            }
                            const saved = String(json?.reason?.name || name);
                            setOtherReasons((prev) => (prev.some((n) => n.toLowerCase() === saved.toLowerCase()) ? prev : [...prev, saved]));
                            setCallLogData((prev) => ({ ...prev, other_reason: saved }));
                            setOtherDraft('');
                          }}
                        >
                          Add
                        </button>
                      </div>
                    </div>
                  )}
                  <input type="number" placeholder="Duration (seconds)" value={callLogData.call_duration} onChange={(e) => setCallLogData({ ...callLogData, call_duration: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl" />
                  <textarea placeholder="Notes / remarks..." value={callLogData.notes} onChange={(e) => setCallLogData({ ...callLogData, notes: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl" rows={3} />
                  <div className="flex gap-2">
                    <button type="button" onClick={handleAddCallLog} className="flex-1 rounded-xl bg-emerald-600 text-white py-2 text-sm font-bold">Save</button>
                    <button type="button" onClick={() => setShowCallLogForm(false)} className="rounded-xl border px-4 py-2 text-sm font-bold">Cancel</button>
                  </div>
                </div>
              )}
              <p className="text-[11px] text-slate-500">
                Calls and recordings appear in the Activity feed on the right (newest first).
              </p>
            </div>
          </div>

          <div className="space-y-4 min-w-0">
            <div id="lead-dial-handoff-slot" className="empty:hidden" />
            <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
              <h3 className="font-black text-[#023D95] mb-3">Quick stats</h3>
              <div className="space-y-2.5">
                <StatItem label="Total calls" value={Math.max(Number(lead.total_calls || 0), callLogs.length)} icon={<PhoneCall className="w-4 h-4" />} />
                {lead.last_call_at ? <StatItem label="Last call" value={formatDateTime(lead.last_call_at)} icon={<Clock className="w-4 h-4" />} /> : null}
              </div>
            </div>

            <LeadIqCard leadId={leadId} />
            <LeadTagsPanel leadId={leadId} canManage={isLeadManager} />
            <LeadTimelinePanel
              leadId={leadId}
              lead={lead}
              callLogs={callLogs}
              refreshKey={timelineRefreshKey}
            />
            {canSeeAppActivity ? (
            <AppActivityTimeline
              leadId={leadId}
              phone={lead.customer_phone ? String(lead.customer_phone) : null}
            />
            ) : null}

            <div className="rounded-2xl border border-indigo-100 bg-indigo-50/60 p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2 mb-2">
                <h3 className="font-black text-indigo-900 flex items-center gap-1.5"><Users className="w-4 h-4" /> Telecaller</h3>
                <button type="button" onClick={() => void openSharePanel()} className="text-xs font-bold text-indigo-700 hover:underline">{lead.assigned_telecaller_id ? 'Change' : 'Assign'}</button>
              </div>
              {lead.assigned_telecaller?.full_name ? (
                <div>
                  <p className="font-bold text-slate-900">{lead.assigned_telecaller.full_name}</p>
                  {lead.assigned_telecaller.phone ? (
                    <a href={`tel:${lead.assigned_telecaller.phone}`} className="text-sm text-indigo-700 font-semibold">{lead.assigned_telecaller.phone}</a>
                  ) : <p className="text-xs text-slate-500">No phone on profile</p>}
                </div>
              ) : <p className="text-sm text-rose-700 font-semibold">Unassigned — assign for follow-up</p>}
              {isLeadManager ? (
                <Link href="/dashboard/lead_manager/assignment" className="mt-3 inline-flex items-center gap-1 text-xs font-bold text-indigo-800 hover:underline">
                  <Wrench className="w-3.5 h-3.5" /> Workshop assignment queue
                </Link>
              ) : null}
            </div>

            {lead.workshop ? (
              <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                <h3 className="font-black text-[#023D95] flex items-center gap-1.5 mb-2"><Building2 className="w-4 h-4" /> Workshop</h3>
                <p className="font-bold">{lead.workshop.name}</p>
                <p className="text-sm text-slate-600">{lead.workshop.city}</p>
                <p className="text-sm text-slate-600">{lead.workshop.phone}</p>
              </div>
            ) : null}

            <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-black text-[#023D95] flex items-center gap-1.5"><Clock className="w-4 h-4" /> Follow-ups</h3>
                <button type="button" onClick={() => {
                  setEditingFollowUpId(null);
                  setFollowUpData({
                    follow_up_type: 'CALLBACK',
                    scheduled_time: '',
                    reason: '',
                    priority: 'NORMAL',
                  });
                  setShowFollowUpForm(!showFollowUpForm);
                }} className="text-xs font-bold text-[#004AAD]">+ Add</button>
              </div>
              {showFollowUpForm && (
                <CallReminderForm
                  value={followUpData}
                  onChange={setFollowUpData}
                  onSubmit={() => void handleAddFollowUp()}
                  submitLabel="Schedule"
                />
              )}
              {followUps.length === 0 ? <p className="text-sm text-slate-400">No follow-ups</p> : (
                <div className="space-y-2">
                  {(showAllReminders ? followUps : followUps.slice(0, 2)).map((fu: any) => (
                    <div key={fu.id} className={`rounded-lg p-2.5 text-xs border ${fu.status === 'PENDING' ? 'border-violet-200 bg-violet-50' : 'border-slate-200'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-bold text-violet-900">{fu.follow_up_type || 'Follow-up'}</p>
                          <p className="text-violet-800">{fu.scheduled_time ? formatDateTimeIST(fu.scheduled_time) : '—'}</p>
                          {fu.reason ? <p className="text-slate-600 mt-0.5">{fu.reason}</p> : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => beginEditFollowUp(fu)}
                            className="text-[11px] font-bold text-[#004AAD]"
                          >
                            Modify
                          </button>
                          <button
                            type="button"
                            aria-label="Delete reminder"
                            onClick={() => void deleteFollowUp(String(fu.id))}
                            className="inline-flex h-6 w-6 items-center justify-center rounded text-rose-600 hover:bg-rose-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      {editingFollowUpId === fu.id ? (
                        <div className="mt-2">
                          <CallReminderForm
                            value={followUpData}
                            onChange={setFollowUpData}
                            onSubmit={() => void handleAddFollowUp()}
                            submitLabel="Update"
                          />
                        </div>
                      ) : null}
                    </div>
                  ))}
                  {followUps.length > 2 ? (
                    <button
                      type="button"
                      onClick={() => setShowAllReminders((v) => !v)}
                      className="w-full pt-1 text-center text-xs font-bold text-[#004AAD]"
                    >
                      {showAllReminders ? 'Show less' : 'Show all reminders'}
                    </button>
                  ) : null}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm space-y-2">
              <h3 className="font-black text-[#023D95] mb-1">Quick actions</h3>
              <button type="button" onClick={() => setShowWhatsAppModal(true)} className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-[#004AAD] text-[#004AAD] py-2.5 text-sm font-bold hover:bg-blue-50">
                <MessageSquare className="w-4 h-4" /> Send WhatsApp
              </button>
              <button
                type="button"
                disabled={sendingPricing}
                onClick={() => void sendPricingWhatsApp()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#004AAD] text-white py-2.5 text-sm font-bold disabled:opacity-50"
              >
                <TrendingUp className="w-4 h-4" />
                {sendingPricing ? 'Sending…' : 'Send Pricing on WhatsApp'}
              </button>
            </div>
          </div>
        </div>
          </>
        )}
      </div>

      {shareOpen && typeof document !== 'undefined'
        ? createPortal(
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/40 p-3">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b">
              <h3 className="font-black text-[#023D95]">{isLeadManager ? 'Assign telecaller' : 'Transfer Lead'}</h3>
              <button type="button" onClick={() => setShareOpen(false)} className="p-1 rounded-lg hover:bg-slate-100"><X className="w-5 h-5" /></button>
            </div>
            <div className="max-h-80 overflow-y-auto p-2">
              {peersLoading ? <p className="text-sm text-slate-400 text-center py-8">Loading…</p> : peers.length === 0 ? <p className="text-sm text-slate-400 text-center py-8">No telecallers found</p> : peers.map((peer) => (
                <button key={peer.id} type="button" disabled={assigningTc} onClick={() => void assignOrTransferTelecaller(peer.id)} className="w-full text-left rounded-xl px-3 py-2.5 hover:bg-indigo-50 flex items-center justify-between gap-2 disabled:opacity-50">
                  <div>
                    <p className="font-bold text-sm text-slate-900">{peer.full_name || 'Telecaller'}</p>
                  </div>
                  <span className="text-[11px] font-bold text-indigo-700">{isLeadManager ? 'Assign' : 'Transfer'}</span>
                </button>
              ))}
            </div>
          </div>
        </div>,
        document.body,
      ) : null}

      <SendWhatsAppModal
        isOpen={showWhatsAppModal}
        onClose={() => setShowWhatsAppModal(false)}
        leadId={leadId}
        leadNumber={lead?.lead_number}
        defaultPhone={lead?.customer_phone}
        defaultCustomerName={lead?.customer_name}
      />
    </>,
  );
}

/** Legacy `/leads/[id]` URLs → drawer UI on `/leads?lead=…` (same as Leads list). */
function LeadDetailLegacyRedirect() {
  const params = useParams();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { base, layoutRole } = getCrmDashboardBase(pathname);

  useEffect(() => {
    const id = String(params?.id || '').trim();
    if (!id) {
      router.replace(`${base}/leads`);
      return;
    }
    const next = new URLSearchParams(searchParams?.toString() || '');
    next.set('lead', id);
    router.replace(`${base}/leads?${next.toString()}`, { scroll: false });
  }, [base, params?.id, router, searchParams]);

  return (
    <DashboardLayout role={layoutRole}>
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-b-2 border-brand-primary" />
          <p className="mt-3 text-sm text-gray-600">Opening lead…</p>
        </div>
      </div>
    </DashboardLayout>
  );
}

export default function LeadDetailPage() {
  return (
    <Suspense
      fallback={
        <DashboardLayout role="telecaller">
          <div className="flex items-center justify-center min-h-[40vh]">
            <div className="text-center">
              <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-brand-primary mx-auto" />
              <p className="mt-3 text-gray-600 text-sm">Loading lead details...</p>
            </div>
          </div>
        </DashboardLayout>
      }
    >
      <LeadDetailLegacyRedirect />
    </Suspense>
  );
}


interface InfoItemProps {
  icon: React.ReactNode;
  label: string;
  value: string;
  className?: string;
}

function InfoItem({ icon, label, value, className = '' }: InfoItemProps) {
  return (
    <div className={`flex items-start gap-2 sm:gap-3 ${className}`}>
      <div className="text-gray-400 mt-0.5 sm:mt-1 flex-shrink-0">{icon}</div>
      <div className="flex-1 min-w-0">
        <p className="text-xs sm:text-sm text-gray-500">{label}</p>
        <p className="font-semibold text-gray-900 break-words text-xs sm:text-sm">{value}</p>
      </div>
    </div>
  );
}

interface StatItemProps {
  label: string;
  value: string | number;
  icon: React.ReactNode;
}

function StatItem({ label, value, icon }: StatItemProps) {
  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-1.5 sm:gap-2">
        <div className="text-gray-400 flex-shrink-0">{icon}</div>
        <span className="text-xs sm:text-sm text-gray-600">{label}</span>
      </div>
      <span className="font-semibold text-xs sm:text-sm">{value}</span>
    </div>
  );
}

