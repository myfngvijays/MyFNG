'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Smartphone,
  Search,
  Wallet,
  Crown,
  Ticket,
  ClipboardList,
  X,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  User,
  Car,
  ShieldBan,
  ShieldOff,
  ShieldCheck,
  Plus,
  Minus,
  Bell,
  BellOff,
  BellRing,
  Trash2,
  MapPin,
  Gift,
  MessageCircle,
  ShoppingCart,
  ExternalLink,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import Link from 'next/link';
import { appPlatformBadgeClass, appPlatformLabel } from '@/lib/app-platform';
import {
  customerAccountStatusBadgeClass,
  customerAccountStatusLabel,
  type CustomerAccountStatus,
} from '@/lib/customer-account-admin';
import ExportDateRangeMenu from '@/components/admin/ExportDateRangeMenu';
import { getLeadServiceLabel, getLeadVehicleLabel, getLeadPricingBreakdown } from '@/lib/booking-lead-utils';
import {
  buildCheckoutLeadIndex,
  checkoutSiblingsFor,
  checkoutServiceLines,
  collapseCheckoutChildLeads,
} from '@/lib/admin-checkout-lead-group';
import {
  ADMIN_CRM_STATUS_OPTIONS,
  LOST_REASON_FILTERS,
  leadStatusCardColors,
  resolveAdminCrmStatusId,
} from '@/lib/telecaller/leadDisplayStatus';
import { resolveReportDateRange, type ReportDatePreset } from '@/lib/report-date-range';
import { filterAppMembershipPlans } from '@/lib/membership-plans-db';
import AppActivityTimeline from '@/components/admin/AppActivityTimeline';

type Overview = {
  total_customers: number;
  android_users: number;
  ios_users: number;
  unknown_platform_users: number;
  customers_with_wallet_balance: number;
  total_wallet_balance: number;
  active_memberships: number;
  total_service_bookings: number;
  bookings_with_coupon: number;
  coupon_redemptions: number;
  open_coupon_assignments: number;
  push_on?: number;
  push_off?: number;
  push_no_token?: number;
  push_uninstalled?: number;
};

type AppPlatform = 'ANDROID' | 'IOS' | null;
type PushStatus = 'ON' | 'OFF' | 'NO_TOKEN' | 'UNINSTALLED';

type CustomerRow = {
  id: string;
  phone: string;
  email?: string | null;
  full_name?: string | null;
  last_login_at?: string | null;
  created_at: string;
  wallet_balance: number;
  bookings_count: number;
  coupon_bookings_count: number;
  coupon_assigned_count: number;
  coupon_redeemed_count: number;
  has_membership: boolean;
  membership_plan?: string | null;
  membership_plan_code?: string | null;
  membership_type?: string | null;
  is_app_user: boolean;
  app_platform?: AppPlatform;
  account_status?: CustomerAccountStatus;
  push_status?: PushStatus;
  push_enabled?: boolean;
  push_has_device?: boolean;
  push_last_seen_at?: string | null;
  push_device_name?: string | null;
};

function pushStatusLabel(status?: PushStatus | null) {
  if (status === 'ON') return 'Push On';
  if (status === 'OFF') return 'Push Off';
  if (status === 'UNINSTALLED') return 'Uninstalled';
  return 'No Token';
}

function pushStatusBadgeClass(status?: PushStatus | null) {
  if (status === 'ON') return 'bg-emerald-100 text-emerald-800';
  if (status === 'OFF') return 'bg-red-100 text-red-700';
  if (status === 'UNINSTALLED') return 'bg-slate-800 text-white';
  return 'bg-amber-100 text-amber-800';
}

type DetailTab = 'profile' | 'bookings' | 'wallet' | 'membership' | 'coupons' | 'activity';

function inr(n: number) {
  return `₹${Number(n || 0).toLocaleString('en-IN')}`;
}

function fmtDate(value?: string | null) {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function fmtDay(value?: string | null) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatAddressLine(a: {
  label?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
}) {
  return [a.line1, a.line2, a.city, a.state, a.pincode].filter(Boolean).join(', ');
}

function toDateTimeLocalValue(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isPrimeMembership(customer?: {
  membership_type?: string | null;
  membership_plan?: string | null;
  membership_plan_code?: string | null;
} | null) {
  if (!customer) return false;
  const parts = [
    customer.membership_type,
    customer.membership_plan,
    customer.membership_plan_code,
  ]
    .map((v) => String(v || '').trim().toUpperCase())
    .filter(Boolean);
  return parts.some((v) => v.includes('PRIME'));
}

function membershipCrownClass(customer?: {
  membership_type?: string | null;
  membership_plan?: string | null;
  membership_plan_code?: string | null;
} | null) {
  return isPrimeMembership(customer) ? 'text-yellow-400' : 'text-amber-500';
}

function membershipEndDate(start: Date, durationDays: number) {
  const end = new Date(start.getTime() + Number(durationDays || 365) * 24 * 60 * 60 * 1000);
  end.setHours(23, 59, 0, 0);
  return end;
}

function buildDefaultActivateDates(plan?: { duration_days?: number | null }) {
  const start = new Date();
  return {
    start: toDateTimeLocalValue(start),
    end: toDateTimeLocalValue(membershipEndDate(start, Number(plan?.duration_days || 365))),
  };
}

function factCellClass(i: number, len: number, cols = 4) {
  const lastRowStart = len - (len % cols || cols);
  return [
    'min-w-0 px-2 py-1.5',
    (i + 1) % cols !== 0 ? 'border-r border-gray-100' : '',
    i < lastRowStart ? 'border-b border-gray-100' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function crmLeadPath(leadId?: string | null) {
  const id = String(leadId || '').trim();
  if (!id || id.startsWith('customer:')) return null;
  return `/dashboard/lead_manager/leads/${id}`;
}

function LeadOpenLink({
  leadId,
  children,
  className,
}: {
  leadId?: string | null;
  children: React.ReactNode;
  className?: string;
}) {
  const href = crmLeadPath(leadId);
  if (!href) return <span className={className}>{children}</span>;
  return (
    <Link
      href={href}
      className={`${className || ''} inline-flex max-w-full items-center gap-1 hover:underline underline-offset-2`}
    >
      <span className="min-w-0">{children}</span>
      <ExternalLink className="h-3 w-3 shrink-0 opacity-80 mt-0.5" />
    </Link>
  );
}

function StatCard({
  label,
  value,
  sub,
  icon,
  onClick,
  active,
}: {
  label: string;
  value: string | number;
  sub?: string;
  icon: React.ReactNode;
  onClick?: () => void;
  active?: boolean;
}) {
  const className = `rounded-2xl border p-4 shadow-sm text-left ${
    active ? 'border-blue-500 bg-blue-50' : 'border-gray-200 bg-white'
  } ${onClick ? 'cursor-pointer hover:border-blue-300' : ''}`;
  const inner = (
    <div className="flex items-start justify-between gap-2">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</p>
        <p className="mt-1 text-2xl font-extrabold text-gray-900">{value}</p>
        {sub ? <p className="mt-1 text-xs text-gray-500">{sub}</p> : null}
      </div>
      <div className="rounded-xl bg-blue-50 p-2 text-blue-600">{icon}</div>
    </div>
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={className}>
        {inner}
      </button>
    );
  }
  return <div className={className}>{inner}</div>;
}

export default function CustomerInsightsApp() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [platform, setPlatform] = useState('ALL');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Deep link from Bookings & Leads "App user" badge: ?customer=<id> opens that customer.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('customer');
    if (id) setSelectedId(id);
  }, []);
  const [detail, setDetail] = useState<any>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('profile');
  const [error, setError] = useState<string | null>(null);
  const [membershipPlans, setMembershipPlans] = useState<any[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [activatePlanId, setActivatePlanId] = useState('');
  const [activateSecondCar, setActivateSecondCar] = useState(false);
  const [activateNotes, setActivateNotes] = useState('');
  const [activateStartDate, setActivateStartDate] = useState('');
  const [activateEndDate, setActivateEndDate] = useState('');
  const [activateLoading, setActivateLoading] = useState(false);
  const [activateMessage, setActivateMessage] = useState<string | null>(null);
  const [accountReason, setAccountReason] = useState('');
  const [accountLoading, setAccountLoading] = useState(false);
  const [accountMessage, setAccountMessage] = useState<string | null>(null);
  const [walletCreditAmount, setWalletCreditAmount] = useState('');
  const [walletCreditNote, setWalletCreditNote] = useState('');
  const [walletCreditLoading, setWalletCreditLoading] = useState(false);
  const [walletCreditMessage, setWalletCreditMessage] = useState<string | null>(null);
  const [datePreset, setDatePreset] = useState<ReportDatePreset>('all_time');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [bookingCrmUpdatingId, setBookingCrmUpdatingId] = useState<string | null>(null);
  const [bookingCrmSelectKey, setBookingCrmSelectKey] = useState(0);
  const [claimingBenefitCode, setClaimingBenefitCode] = useState<string | null>(null);
  const [reviewingClaimRequestId, setReviewingClaimRequestId] = useState<string | null>(null);
  const [revokingClaimId, setRevokingClaimId] = useState<string | null>(null);
  const detailPanelRef = useRef<HTMLDivElement>(null);
  const detailBodyRef = useRef<HTMLDivElement>(null);

  const reloadDetail = useCallback(async (customerId: string) => {
    const res = await fetch(`/api/super_admin/customers/${customerId}`);
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Failed to load customer');
    setDetail(json);
    return json;
  }, []);

  const handleBookingCrmStatus = async (lead: any, statusId: string) => {
    const leadId = String(lead?.id || '').trim();
    if (!leadId || !selectedId) return;
    if (resolveAdminCrmStatusId(lead) === statusId && statusId !== 'LOST') return;

    let lostReason: string | undefined;
    if (statusId === 'LOST') {
      const reason = window.prompt(
        `Lost reason (required)\n${LOST_REASON_FILTERS.filter((r) => r.id).map((r) => r.label).join('\n')}`,
        'Not Interested',
      );
      if (!reason?.trim()) {
        setBookingCrmSelectKey((k) => k + 1);
        return;
      }
      lostReason = reason.trim();
    }

    setBookingCrmUpdatingId(leadId);
    setError(null);
    try {
      const res = await fetch(`/api/super_admin/leads/${leadId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          crm_status: statusId,
          lost_reason: lostReason || null,
          crm_note: 'Changed from App Customers admin',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to update lead status');
      await reloadDetail(selectedId);
    } catch (e: any) {
      setError(e?.message || 'Failed to update lead status');
    } finally {
      setBookingCrmUpdatingId(null);
    }
  };

  const fetchList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: '40',
        filter,
        platform,
        preset: datePreset,
      });
      if (datePreset === 'custom') {
        if (customStart) params.set('start', customStart);
        if (customEnd) params.set('end', customEnd);
      }
      if (search.trim()) params.set('search', search.trim());

      const res = await fetch(`/api/super_admin/customers?${params.toString()}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load customers');

      setOverview(json.overview || null);
      setCustomers(json.customers || []);
      setTotal(json.pagination?.total || 0);
      setSelectedIds(new Set());
    } catch (e: any) {
      setError(e?.message || 'Failed to load');
      setCustomers([]);
    } finally {
      setLoading(false);
    }
  }, [customEnd, customStart, datePreset, filter, page, platform, search]);

  const allPageSelected =
    customers.length > 0 && customers.every((c) => selectedIds.has(c.id));

  const toggleSelectAllPage = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allPageSelected) {
        for (const c of customers) next.delete(c.id);
      } else {
        for (const c of customers) next.add(c.id);
      }
      return next;
    });
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const deleteSelected = async () => {
    const ids = [...selectedIds];
    if (!ids.length) {
      setError('Select at least one customer to delete');
      return;
    }
    const ok = window.confirm(
      `Delete ${ids.length} selected customer(s)?\n\nThis permanently removes their app account data. Cannot undo.`,
    );
    if (!ok) return;

    setDeleting(true);
    setError(null);
    try {
      const res = await fetch('/api/super_admin/customers/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Delete failed');

      if (selectedId && ids.includes(selectedId)) {
        setSelectedId(null);
        setDetail(null);
      }
      setSelectedIds(new Set());
      await fetchList();
    } catch (e: any) {
      setError(e?.message || 'Delete failed');
    } finally {
      setDeleting(false);
    }
  };

  const purgeTestFriends = useCallback(async (opts?: { silent?: boolean }) => {
    try {
      const res = await fetch('/api/super_admin/customers/purge-test-friends', { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to remove Test Friends');
      if (!opts?.silent && json.deleted_customers > 0) {
        setError(null);
      }
      return Number(json.deleted_customers || 0);
    } catch (e: any) {
      if (!opts?.silent) setError(e?.message || 'Failed to remove Test Friends');
      return 0;
    }
  }, []);

  const didPurgeTestFriends = useRef(false);
  useEffect(() => {
    let active = true;
    (async () => {
      if (!didPurgeTestFriends.current) {
        didPurgeTestFriends.current = true;
        await purgeTestFriends({ silent: true });
      }
      if (active) fetchList();
    })();
    return () => {
      active = false;
    };
  }, [fetchList, purgeTestFriends]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let active = true;
    (async () => {
      setDetailLoading(true);
      try {
        const res = await fetch(`/api/super_admin/customers/${selectedId}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed to load customer');
        if (active) setDetail(json);
      } catch (e: any) {
        if (active) setError(e?.message || 'Failed to load customer detail');
      } finally {
        if (active) setDetailLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [selectedId]);

  useEffect(() => {
    detailBodyRef.current?.scrollTo({ top: 0 });
  }, [selectedId, detailTab]);

  useEffect(() => {
    if (detailTab !== 'membership') return;
    let active = true;
    (async () => {
      setPlansLoading(true);
      try {
        const res = await fetch('/api/super_admin/membership-plans');
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || 'Failed to load plans');
        const plans = filterAppMembershipPlans(
          (json.data || []).filter((p: any) => p.active !== false),
        );
        if (active) {
          setMembershipPlans(plans);
          setActivatePlanId((prev) => prev || (plans[0]?.id ? String(plans[0].id) : ''));
        }
      } catch {
        if (active) setMembershipPlans([]);
      } finally {
        if (active) setPlansLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [detailTab]);

  useEffect(() => {
    setActivateMessage(null);
    setAccountMessage(null);
    setWalletCreditMessage(null);
    setAccountReason('');
    setWalletCreditAmount('');
    setWalletCreditNote('');
  }, [selectedId, detailTab]);

  useEffect(() => {
    if (detailTab !== 'membership' || membershipPlans.length === 0) return;
    const plan = membershipPlans[0];
    if (!plan?.id) return;
    const defaults = buildDefaultActivateDates(plan);
    setActivatePlanId(String(plan.id));
    setActivateStartDate(defaults.start);
    setActivateEndDate(defaults.end);
    setActivateSecondCar(false);
    setActivateNotes('');
  }, [detailTab, selectedId, membershipPlans]);

  const handleActivatePlanChange = (planId: string) => {
    setActivatePlanId(planId);
    const plan = membershipPlans.find((p) => String(p.id) === planId);
    const start = activateStartDate ? new Date(activateStartDate) : new Date();
    const safeStart = Number.isNaN(start.getTime()) ? new Date() : start;
    const end = membershipEndDate(safeStart, Number(plan?.duration_days || 365));
    setActivateStartDate(toDateTimeLocalValue(safeStart));
    setActivateEndDate(toDateTimeLocalValue(end));
  };

  const activeMembership = useMemo(() => {
    const now = Date.now();
    return (detail?.memberships || []).find(
      (m: any) =>
        m.status === 'ACTIVE' && new Date(String(m.ends_at || 0)).getTime() > now,
    );
  }, [detail?.memberships]);

  const membershipClaimsPanel = detail?.membership_claims_panel as
    | {
        benefits?: any[];
        claim_history?: any[];
        pending_claim_requests?: any[];
        claims_unlocked?: boolean;
        claims_unlock_message?: string | null;
      }
    | null
    | undefined;

  const membershipBenefitRows = useMemo(() => {
    const all = membershipClaimsPanel?.benefits || [];
    return {
      info: all.filter((b) => !b.show_claim_button),
      claim: all.filter((b) => b.show_claim_button),
    };
  }, [membershipClaimsPanel?.benefits]);

  const handleManualActivate = async () => {
    if (!selectedId || !activatePlanId) return;

    const startsAt = new Date(activateStartDate);
    const endsAt = new Date(activateEndDate);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
      setError('Please enter valid start and end dates');
      return;
    }
    if (endsAt.getTime() <= startsAt.getTime()) {
      setError('End date must be after start date');
      return;
    }

    setActivateLoading(true);
    setActivateMessage(null);
    setError(null);
    try {
      const primaryVehicle = detail?.vehicles?.[0];
      const res = await fetch(`/api/super_admin/customers/${selectedId}/membership`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plan_id: activatePlanId,
          add_second_car: activateSecondCar,
          notes: activateNotes.trim() || null,
          starts_at: startsAt.toISOString(),
          ends_at: endsAt.toISOString(),
          primary_vehicle_id: primaryVehicle?.id || null,
          primary_vehicle_snapshot: primaryVehicle
            ? {
                vehicle_number: primaryVehicle.vehicle_number,
                make: primaryVehicle.make,
                model: primaryVehicle.model,
                vehicle_id: primaryVehicle.id,
              }
            : {},
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || json.details || 'Activation failed');

      await reloadDetail(selectedId);
      await fetchList();
      setActivateNotes('');
      setActivateMessage(
        `Membership activated: ${json.membership?.plan?.name || 'Plan'} · ${fmtDate(json.starts_at)} → ${fmtDate(json.ends_at)}`,
      );
    } catch (e: any) {
      setError(e?.message || 'Failed to activate membership');
    } finally {
      setActivateLoading(false);
    }
  };

  const handleAccountAction = async (action: 'deactivate' | 'ban' | 'reactivate') => {
    if (!selectedId) return;

    if ((action === 'ban' || action === 'deactivate') && !accountReason.trim()) {
      setError(action === 'ban' ? 'Ban reason required' : 'Deactivate reason required');
      return;
    }

    const confirmText =
      action === 'ban'
        ? 'Ban this customer? They will be logged out and cannot login again.'
        : action === 'deactivate'
          ? 'Deactivate this account? They will be logged out immediately.'
          : 'Reactivate this customer account?';

    if (!window.confirm(confirmText)) return;

    setAccountLoading(true);
    setAccountMessage(null);
    setError(null);
    try {
      const res = await fetch(`/api/super_admin/customers/${selectedId}/account`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          reason: accountReason.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Account update failed');

      await reloadDetail(selectedId);
      await fetchList();
      setAccountReason('');
      setAccountMessage(
        action === 'reactivate'
          ? 'Account reactivated successfully.'
          : action === 'ban'
            ? 'Account banned and all sessions revoked.'
            : 'Account deactivated and all sessions revoked.',
      );
    } catch (e: any) {
      setError(e?.message || 'Failed to update account');
    } finally {
      setAccountLoading(false);
    }
  };

  const customerAccountStatus = useMemo(
    () =>
      detail?.customer?.account_status ||
      customers.find((c) => c.id === selectedId)?.account_status ||
      'ACTIVE',
    [customers, detail?.customer?.account_status, selectedId],
  );

  const handleManualExpire = async () => {
    if (!selectedId) return;
    if (!window.confirm('Expire this customer\'s active membership now?')) return;
    setActivateLoading(true);
    setActivateMessage(null);
    setError(null);
    try {
      const res = await fetch(`/api/super_admin/customers/${selectedId}/membership`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'expire',
          notes: activateNotes.trim() || 'Expired from App Customers admin',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to expire membership');

      await reloadDetail(selectedId);
      await fetchList();
      setActivateMessage('Active membership expired.');
    } catch (e: any) {
      setError(e?.message || 'Failed to expire membership');
    } finally {
      setActivateLoading(false);
    }
  };

  const handleClaimsButtonOverride = async (mode: 'AUTO' | 'SHOW' | 'HIDE') => {
    if (!selectedId) return;
    setActivateLoading(true);
    setActivateMessage(null);
    setError(null);
    try {
      const res = await fetch(`/api/super_admin/customers/${selectedId}/membership`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'claims_button',
          mode,
          membership_id: activeMembership?.id || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to update claim buttons');
      await reloadDetail(selectedId);
      setActivateMessage(
        mode === 'SHOW'
          ? 'App claim buttons are now shown.'
          : mode === 'HIDE'
            ? 'App claim buttons are now hidden.'
            : 'App claim buttons follow automatic unlock rules.',
      );
    } catch (e: any) {
      setError(e?.message || 'Failed to update claim buttons');
    } finally {
      setActivateLoading(false);
    }
  };

  const handleAdminBenefitClaim = async (benefit: { benefit_code: string; title: string }) => {
    if (!selectedId || !activeMembership) return;
    const vehicles = detail?.vehicles || [];
    const defaultPlate = String(vehicles[0]?.vehicle_number || '').trim();
    const vehicleNumber =
      vehicles.length <= 1
        ? defaultPlate
        : window.prompt(`Car number for “${benefit.title}” claim`, defaultPlate)?.trim() || '';
    if (!vehicleNumber) {
      setError('Vehicle number required to claim this benefit');
      return;
    }
    const confirmMsg = `Claim “${benefit.title}” for this customer?\nCar: ${vehicleNumber}\n\n• Isi phone ki purani CRM lead reopen hogi → Fresh (duplicate row nahi)\n• Service type / description = Membership Claim update\n• Customer ko WhatsApp “claim approved” template\n• Cancel → Claim history → Cancel claim`;
    if (!window.confirm(confirmMsg)) return;

    setClaimingBenefitCode(benefit.benefit_code);
    setError(null);
    setActivateMessage(null);
    try {
      const res = await fetch(`/api/super_admin/customers/${selectedId}/membership`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'claim',
          benefit_code: benefit.benefit_code,
          vehicle_number: vehicleNumber,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Claim failed');
      await reloadDetail(selectedId);
      setActivateMessage(
        `Claim approved · WhatsApp sent · Same lead #${json.lead?.lead_number || '—'} reopened Fresh (no duplicate). Cancel → Claim history.`,
      );
    } catch (e: any) {
      setError(e?.message || 'Failed to claim benefit');
    } finally {
      setClaimingBenefitCode(null);
    }
  };

  const handleReviewClaimRequest = async (requestId: string, action: 'approve' | 'reject') => {
    const verb = action === 'approve' ? 'Approve' : 'Reject';
    if (!window.confirm(`${verb} this pending benefit claim?`)) return;
    if (!selectedId) return;
    setReviewingClaimRequestId(requestId);
    setError(null);
    try {
      const res = await fetch(`/api/super_admin/membership-customers/claim-requests/${requestId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Failed to ${action} claim`);
      await reloadDetail(selectedId);
      setActivateMessage(action === 'approve' ? 'Claim approved.' : 'Claim rejected.');
    } catch (e: any) {
      setError(e?.message || `Failed to ${action} claim`);
    } finally {
      setReviewingClaimRequestId(null);
    }
  };

  const handleRevokeClaim = async (claim: {
    id: string;
    benefit_title?: string;
    benefit_code?: string;
    lead_number?: string | null;
  }) => {
    const label = claim.benefit_title || claim.benefit_code || 'this benefit';
    if (
      !window.confirm(
        `Cancel "${label}" claim${claim.lead_number ? ` (Booking #${claim.lead_number})` : ''}?\n\n• Benefit quota wapas (2× mein +1)\n• Booking Fresh/Open par cancel\n• Customer ko WhatsApp “could not approve” / cancel template`,
      )
    ) {
      return;
    }
    if (!selectedId) return;
    setRevokingClaimId(claim.id);
    setError(null);
    try {
      const res = await fetch(`/api/super_admin/membership-customers/claims/${claim.id}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to revoke claim');
      await reloadDetail(selectedId);
      setActivateMessage('Claim cancelled · quota restored · customer notified on WhatsApp.');
      if (json.warning) window.alert(json.warning);
    } catch (e: any) {
      setError(e?.message || 'Failed to revoke claim');
    } finally {
      setRevokingClaimId(null);
    }
  };

  const handleWalletAdjust = async (action: 'credit' | 'debit') => {
    if (!selectedId) return;

    const amount = Number(walletCreditAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError('Enter a valid wallet amount');
      return;
    }

    const currentBalance = Number(
      detail?.wallet?.spendable_balance ?? detail?.wallet?.current_balance ?? 0,
    );
    if (action === 'debit' && amount > currentBalance) {
      setError(`Insufficient balance. Available: ${inr(currentBalance)}`);
      return;
    }

    const confirmText =
      action === 'credit'
        ? `Add ${inr(amount)} to this customer's wallet?`
        : `Remove ${inr(amount)} from this customer's wallet?`;

    if (!window.confirm(confirmText)) return;

    setWalletCreditLoading(true);
    setWalletCreditMessage(null);
    setError(null);
    try {
      const res = await fetch(`/api/super_admin/customers/${selectedId}/wallet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          amount,
          note: walletCreditNote.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Wallet update failed');

      await reloadDetail(selectedId);
      await fetchList();
      setWalletCreditAmount('');
      setWalletCreditNote('');

      if (json.duplicate) {
        setWalletCreditMessage('This adjustment was already applied.');
      } else if (action === 'credit') {
        setWalletCreditMessage(
          `Added ${inr(json.credited)} · New balance ${inr(json.balance_after)}`,
        );
      } else {
        setWalletCreditMessage(
          `Removed ${inr(json.debited)} · New balance ${inr(json.balance_after)}`,
        );
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to update wallet balance');
    } finally {
      setWalletCreditLoading(false);
    }
  };

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedId) || detail?.customer || null,
    [customers, selectedId, detail],
  );

  const totalPages = Math.max(1, Math.ceil(total / 40));

  const rangeLabel = useMemo(
    () => resolveReportDateRange(datePreset, customStart, customEnd).label,
    [customEnd, customStart, datePreset],
  );

  const handleExport = async () => {
    setError(null);
    try {
      const params = new URLSearchParams({ export: '1', preset: datePreset, filter, platform });
      if (datePreset === 'custom') {
        if (customStart) params.set('start', customStart);
        if (customEnd) params.set('end', customEnd);
      }
      if (search.trim()) params.set('search', search.trim());

      const res = await fetch(`/api/super_admin/customers?${params.toString()}`);
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || 'Export failed');
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `app-customers-${datePreset}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setError(e?.message || 'Export failed');
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-[1600px] mx-auto">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Smartphone className="h-6 w-6 text-blue-600" />
            App Customers
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            App install users — service bookings, coupons, wallet, membership &amp; benefit usage
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ExportDateRangeMenu
            preset={datePreset}
            customStart={customStart}
            customEnd={customEnd}
            onRangeChange={({ preset, customStart: start, customEnd: end }) => {
              setDatePreset(preset);
              setCustomStart(start);
              setCustomEnd(end);
              setPage(1);
            }}
            onExport={handleExport}
            disabled={loading}
          />
          <button
            type="button"
            onClick={async () => {
              setLoading(true);
              await purgeTestFriends();
              await fetchList();
            }}
            className="inline-flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-100"
          >
            Remove Test Friends
          </button>
          <button
            type="button"
            onClick={fetchList}
            className="inline-flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
        </div>
      </div>

      {overview ? (
        <div className="space-y-3 mb-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 xl:grid-cols-8 gap-3">
            <StatCard label="All App Users" value={overview.total_customers} icon={<Smartphone className="h-5 w-5" />} />
            <StatCard label="Android" value={overview.android_users} icon={<Smartphone className="h-5 w-5" />} />
            <StatCard label="iOS" value={overview.ios_users} icon={<Smartphone className="h-5 w-5" />} />
            <StatCard label="Unknown Platform" value={overview.unknown_platform_users} icon={<Smartphone className="h-5 w-5" />} />
            <StatCard label="Service Bookings" value={overview.total_service_bookings} icon={<ClipboardList className="h-5 w-5" />} />
            <StatCard
              label="Coupon Bookings"
              value={overview.bookings_with_coupon}
              sub={`${overview.coupon_redemptions} redeemed · ${overview.open_coupon_assignments} open`}
              icon={<Ticket className="h-5 w-5" />}
            />
            <StatCard label="Active Memberships" value={overview.active_memberships} icon={<Crown className="h-5 w-5" />} />
            <StatCard
              label="Wallet Users"
              value={overview.customers_with_wallet_balance}
              sub={`Total ${inr(overview.total_wallet_balance)}`}
              icon={<Wallet className="h-5 w-5" />}
            />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <StatCard
              label="Push On"
              value={overview.push_on ?? 0}
              sub="Active FCM token"
              icon={<BellRing className="h-5 w-5" />}
              active={filter === 'PUSH_ON'}
              onClick={() => {
                setFilter('PUSH_ON');
                setPage(1);
              }}
            />
            <StatCard
              label="Push Off"
              value={overview.push_off ?? 0}
              sub="Disabled in app settings"
              icon={<BellOff className="h-5 w-5" />}
              active={filter === 'PUSH_OFF'}
              onClick={() => {
                setFilter('PUSH_OFF');
                setPage(1);
              }}
            />
            <StatCard
              label="Uninstalled"
              value={overview.push_uninstalled ?? 0}
              sub="Had app, FCM token gone"
              icon={<Smartphone className="h-5 w-5" />}
              active={filter === 'UNINSTALLED'}
              onClick={() => {
                setFilter('UNINSTALLED');
                setPage(1);
              }}
            />
            <StatCard
              label="No Push Token"
              value={overview.push_no_token ?? 0}
              sub="Permission denied / never registered"
              icon={<Bell className="h-5 w-5" />}
              active={filter === 'PUSH_NO_TOKEN'}
              onClick={() => {
                setFilter('PUSH_NO_TOKEN');
                setPage(1);
              }}
            />
          </div>
        </div>
      ) : null}

      {datePreset !== 'all_time' ? (
        <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-900">
          Showing customers who joined in <strong>{rangeLabel}</strong>
          {total > 0 ? (
            <>
              {' '}
              · <strong>{total}</strong> matched
            </>
          ) : null}
        </div>
      ) : null}

      <div className="mb-4 flex flex-wrap gap-2">
        {(
          [
            ['ALL', 'All Platforms'],
            ['ANDROID', 'Android'],
            ['IOS', 'iOS'],
            ['UNKNOWN', 'Unknown'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => {
              setPlatform(value);
              setPage(1);
            }}
            className={`rounded-full px-4 py-2 text-xs font-bold border ${
              platform === value
                ? value === 'ANDROID'
                  ? 'bg-green-600 text-white border-green-600'
                  : value === 'IOS'
                    ? 'bg-slate-800 text-white border-slate-800'
                    : 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div
        className={`grid grid-cols-1 xl:grid-cols-5 gap-4 ${
          selectedId
            ? 'xl:sticky xl:top-2 xl:z-10 xl:h-[calc(100dvh-1rem)] xl:min-h-0 xl:items-stretch'
            : 'xl:items-start'
        }`}
      >
        <div
          className={`${
            selectedId ? 'xl:col-span-2 xl:h-full xl:min-h-0' : 'xl:col-span-5'
          } flex min-h-0 flex-col gap-4`}
        >
          <div className="shrink-0 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input
                  className="w-full rounded-xl border border-gray-200 pl-10 pr-3 py-2.5 text-sm"
                  placeholder="Search name, phone, email..."
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
              <select
                className="rounded-xl border border-gray-200 px-3 py-2.5 text-sm font-medium"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="ALL">All customers</option>
                <option value="WITH_BOOKING">With service booking</option>
                <option value="WITH_MEMBERSHIP">With membership</option>
                <option value="WITH_WALLET">With wallet balance</option>
                <option value="WITH_COUPON">With coupons</option>
                <option value="PUSH_ON">Push On</option>
                <option value="PUSH_OFF">Push Off (app)</option>
                <option value="UNINSTALLED">Uninstalled</option>
                <option value="PUSH_NO_TOKEN">No Push Token</option>
              </select>
            </div>
          </div>

          {error ? (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
          ) : null}

          {selectedIds.size > 0 ? (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-semibold text-red-800">
                {selectedIds.size} customer{selectedIds.size === 1 ? '' : 's'} selected
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => void deleteSelected()}
                  disabled={deleting}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {deleting ? 'Deleting…' : 'Delete selected'}
                </button>
              </div>
            </div>
          ) : null}

          <div
            className={`rounded-2xl border border-gray-200 bg-white shadow-sm overflow-hidden flex min-h-0 flex-col ${
              selectedId ? 'xl:flex-1' : 'max-h-[calc(100dvh-14rem)]'
            }`}
          >
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-20 bg-gray-50 border-b border-gray-200">
                  <tr>
                    <th className="sticky top-0 left-0 z-30 bg-gray-50 px-3 py-3 w-12 min-w-[3rem] border-r border-gray-200 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-blue-600 rounded border-gray-400 cursor-pointer"
                        checked={allPageSelected}
                        onChange={toggleSelectAllPage}
                        aria-label="Select all on page"
                        title="Select all on page"
                      />
                    </th>
                    <th className="px-4 py-3 text-left font-bold text-gray-600">Customer</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-600">Platform</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-600">Push</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-600">Joined</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-600">Last Login</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-600">Bookings</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-600">Wallet</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-600">Membership</th>
                    <th className="px-4 py-3 text-left font-bold text-gray-600">Coupons</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-10 text-center text-gray-400">
                        Loading customers...
                      </td>
                    </tr>
                  ) : customers.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-10 text-center text-gray-400">
                        No customers found
                      </td>
                    </tr>
                  ) : (
                    customers.map((c) => (
                      <tr
                        key={c.id}
                        className={`border-t border-gray-100 cursor-pointer hover:bg-blue-50/40 ${
                          selectedId === c.id ? 'bg-blue-50' : ''
                        } ${selectedIds.has(c.id) ? 'bg-red-50/40' : ''}`}
                        onClick={() => {
                          setSelectedId(c.id);
                          setDetailTab('profile');
                          if (typeof window !== 'undefined' && window.matchMedia('(max-width: 1279px)').matches) {
                            requestAnimationFrame(() => {
                              detailPanelRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
                            });
                          }
                        }}
                      >
                        <td
                          className={`sticky left-0 z-10 px-3 py-3 w-12 min-w-[3rem] border-r border-gray-100 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] ${
                            selectedIds.has(c.id)
                              ? 'bg-red-50'
                              : selectedId === c.id
                                ? 'bg-blue-50'
                                : 'bg-white'
                          }`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-blue-600 rounded border-gray-400 cursor-pointer"
                            checked={selectedIds.has(c.id)}
                            onChange={() => toggleSelectOne(c.id)}
                            aria-label={`Select ${c.full_name || c.phone || c.id}`}
                          />
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-bold text-gray-900 flex items-center gap-1.5">
                            <span>{c.full_name || 'Unnamed'}</span>
                            {c.has_membership ? (
                              <Crown
                                className={`h-3.5 w-3.5 shrink-0 ${membershipCrownClass(c)}`}
                                title={c.membership_plan || 'Member'}
                              />
                            ) : null}
                          </div>
                          <div className="text-xs text-gray-500">{c.phone}</div>
                          {c.email ? <div className="text-[11px] text-gray-400 truncate max-w-[180px]">{c.email}</div> : null}
                          {c.account_status && c.account_status !== 'ACTIVE' ? (
                            <span
                              className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${customerAccountStatusBadgeClass(c.account_status)}`}
                            >
                              {customerAccountStatusLabel(c.account_status)}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${appPlatformBadgeClass(c.app_platform || null)}`}
                          >
                            {appPlatformLabel(c.app_platform || null)}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${pushStatusBadgeClass(c.push_status)}`}
                            title={
                              c.push_status === 'OFF'
                                ? 'Push disabled in app settings'
                                : c.push_status === 'ON'
                                  ? c.push_device_name
                                    ? `Token on ${c.push_device_name}`
                                    : 'Active push token'
                                  : c.push_status === 'UNINSTALLED'
                                    ? 'App token was registered, then FCM marked it invalid (uninstall)'
                                    : 'No active FCM token (permission / not registered)'
                            }
                          >
                            {pushStatusLabel(c.push_status)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-gray-600">{fmtDate(c.created_at)}</td>
                        <td className="px-4 py-3 text-xs text-gray-600">{fmtDate(c.last_login_at)}</td>
                        <td className="px-4 py-3">
                          <span className="font-semibold">{c.bookings_count}</span>
                          {c.coupon_bookings_count > 0 ? (
                            <span className="ml-1 text-xs text-emerald-600">({c.coupon_bookings_count} coupon)</span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 font-semibold text-blue-700">{inr(c.wallet_balance)}</td>
                        <td className="px-4 py-3">
                          {c.has_membership ? (
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${
                                isPrimeMembership(c)
                                  ? 'bg-violet-100 text-violet-700'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              <Crown className={`h-3 w-3 ${membershipCrownClass(c)}`} />
                              {c.membership_plan || 'Active'}
                            </span>
                          ) : (
                            <span className="text-xs text-gray-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {c.coupon_assigned_count} assigned
                          {c.coupon_redeemed_count > 0 ? ` · ${c.coupon_redeemed_count} used` : ''}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between border-t border-gray-100 px-4 py-3">
              <span className="text-xs text-gray-500">
                Page {page} of {totalPages} · {total} total
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded-lg border px-2 py-1 disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded-lg border px-2 py-1 disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {selectedId ? (
          <div className="xl:col-span-3 min-h-0 xl:h-full">
            <div
              ref={detailPanelRef}
              className="rounded-2xl border border-gray-200 bg-white shadow-sm max-h-[calc(100dvh-6rem)] xl:max-h-none xl:h-full overflow-hidden flex flex-col"
            >
              <div className="flex items-center gap-2 bg-[#023D95] px-3 py-2.5">
                <div className="min-w-0 shrink">
                  <h2 className="text-sm font-bold text-white flex items-center gap-1.5">
                    <span className="truncate">{selectedCustomer?.full_name || detail?.customer?.full_name || 'Customer'}</span>
                    {(selectedCustomer?.has_membership || detail?.memberships?.some((m: any) => m.status === 'ACTIVE')) ? (
                      <Crown
                        className={`h-3.5 w-3.5 shrink-0 ${membershipCrownClass({
                          membership_type:
                            selectedCustomer?.membership_type ||
                            detail?.memberships?.[0]?.plan?.membership_type,
                          membership_plan:
                            selectedCustomer?.membership_plan || detail?.memberships?.[0]?.plan?.name,
                          membership_plan_code:
                            selectedCustomer?.membership_plan_code || detail?.memberships?.[0]?.plan?.code,
                        })}`}
                        title={
                          selectedCustomer?.membership_plan ||
                          detail?.memberships?.[0]?.plan?.name ||
                          'Member'
                        }
                      />
                    ) : null}
                    <span
                      className={`inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-bold ${customerAccountStatusBadgeClass(customerAccountStatus)}`}
                    >
                      {customerAccountStatusLabel(customerAccountStatus)}
                    </span>
                  </h2>
                  <p className="text-xs text-blue-100">{selectedCustomer?.phone || detail?.customer?.phone}</p>
                  {detail?.customer?.account_status_reason ? (
                    <p className="mt-0.5 max-w-[16rem] truncate text-[10px] text-amber-200" title={detail.customer.account_status_reason}>
                      {detail.customer.account_status_reason}
                      {detail.customer.account_status_changed_at
                        ? ` · ${fmtDate(detail.customer.account_status_changed_at)}`
                        : ''}
                    </p>
                  ) : null}
                  {accountMessage ? (
                    <p className="mt-0.5 text-[10px] font-semibold text-emerald-200">{accountMessage}</p>
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5 px-3">
                  {customerAccountStatus === 'ACTIVE' ? (
                    <>
                      <input
                        type="text"
                        value={accountReason}
                        onChange={(e) => setAccountReason(e.target.value)}
                        disabled={accountLoading}
                        placeholder="Reason"
                        aria-label="Account action reason"
                        className="h-7 w-[8.5rem] shrink-0 rounded-md border border-gray-200 bg-white px-2 text-[11px] text-gray-900"
                      />
                      <button
                        type="button"
                        onClick={() => handleAccountAction('deactivate')}
                        disabled={accountLoading || !accountReason.trim()}
                        title={
                          accountReason.trim()
                            ? 'Deactivate temporarily'
                            : 'Enter a reason first'
                        }
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-amber-200 bg-white px-2 text-[11px] font-bold text-amber-800 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <ShieldOff className="h-3 w-3" />
                        {accountLoading ? '…' : 'Deactivate'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAccountAction('ban')}
                        disabled={accountLoading || !accountReason.trim()}
                        title={accountReason.trim() ? 'Ban permanently' : 'Enter a reason first'}
                        className="inline-flex h-7 items-center gap-1 rounded-md bg-red-600 px-2 text-[11px] font-bold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <ShieldBan className="h-3 w-3" />
                        {accountLoading ? '…' : 'Ban'}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleAccountAction('reactivate')}
                      disabled={accountLoading}
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <ShieldCheck className="h-3 w-3" />
                      {accountLoading ? '…' : 'Reactivate'}
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="ml-2 shrink-0 rounded-md bg-white p-1.5 text-[#023D95] shadow-sm hover:bg-gray-100"
                  aria-label="Close customer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex flex-wrap gap-1 border-b border-gray-100 px-3 py-2">
                {(
                  [
                    ['profile', 'Profile', User],
                    ['bookings', 'Bookings', ClipboardList],
                    ['activity', 'App activity', Smartphone],
                    ['wallet', 'Wallet', Wallet],
                    ['membership', 'Membership', Crown],
                    ['coupons', 'Coupons', Ticket],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setDetailTab(id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold ${
                      detailTab === id ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-100'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {label}
                  </button>
                ))}
              </div>

              <div ref={detailBodyRef} className="overflow-y-auto p-3 flex-1 min-h-0">
                {detailLoading ? (
                  <div className="py-16 text-center text-gray-400">Loading details...</div>
                ) : !detail ? (
                  <div className="py-16 text-center text-gray-400">Select a customer</div>
                ) : detailTab === 'profile' ? (
                  <div className="space-y-2.5 text-sm">
                    <div className="grid grid-cols-4 overflow-hidden rounded-xl border border-gray-100">
                      {[
                        { label: 'Phone', value: detail.customer.phone || '—' },
                        { label: 'Email', value: detail.customer.email || '—' },
                        {
                          label: 'App platform',
                          value: (
                            <span
                              className={`inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-bold ${appPlatformBadgeClass(detail.customer.app_platform || null)}`}
                            >
                              {appPlatformLabel(detail.customer.app_platform || null)}
                            </span>
                          ),
                        },
                        {
                          label: 'Push',
                          value: (
                            <div>
                              <span
                                className={`inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-bold ${pushStatusBadgeClass(detail.customer.push_status)}`}
                              >
                                {pushStatusLabel(detail.customer.push_status)}
                              </span>
                              <div className="text-[10px] text-gray-500 leading-tight mt-0.5">
                                {detail.customer.push_status === 'OFF'
                                  ? 'Off in app'
                                  : detail.customer.push_status === 'ON'
                                    ? [
                                        detail.customer.push_device_name,
                                        detail.customer.push_last_seen_at
                                          ? `seen ${fmtDate(detail.customer.push_last_seen_at)}`
                                          : null,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ') || 'Active token'
                                    : detail.customer.push_status === 'UNINSTALLED'
                                      ? 'App uninstalled (FCM token invalid)'
                                      : 'No device token'}
                              </div>
                            </div>
                          ),
                        },
                        { label: 'Last login', value: fmtDate(detail.customer.last_login_at) },
                        { label: 'Joined', value: fmtDate(detail.customer.created_at) },
                        {
                          label: 'Account',
                          value: (
                            <span
                              className={`inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-bold ${customerAccountStatusBadgeClass(customerAccountStatus)}`}
                            >
                              {customerAccountStatusLabel(customerAccountStatus)}
                            </span>
                          ),
                        },
                        { label: 'Loyalty', value: detail.profile?.loyalty_tier || '—' },
                        ...(detail.profile?.gender
                          ? [{ label: 'Gender', value: detail.profile.gender }]
                          : []),
                        ...(detail.profile?.dob
                          ? [{ label: 'Date of birth', value: fmtDay(detail.profile.dob) }]
                          : []),
                        ...(detail.profile?.alt_phone
                          ? [{ label: 'Alt phone', value: detail.profile.alt_phone }]
                          : []),
                      ].map((f, i, arr) => (
                        <div key={f.label} className={factCellClass(i, arr.length, 4)}>
                          <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-400 leading-none">
                            {f.label}
                          </div>
                          <div className="mt-0.5 text-[13px] font-semibold text-gray-900 leading-snug break-all">
                            {f.value}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-4 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDetailTab('wallet')}
                        className="rounded-lg border border-emerald-100 bg-emerald-50/70 px-2 py-1.5 text-left hover:border-emerald-300"
                      >
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Wallet</div>
                        <div className="text-sm font-extrabold text-emerald-900 leading-tight">
                          {inr(Number(detail.wallet?.spendable_balance ?? detail.wallet?.current_balance ?? 0))}
                        </div>
                        {detail.wallet?.welcome_bonus_expires_at ? (
                          <div className="text-[10px] text-emerald-700">
                            Welcome till {fmtDay(detail.wallet.welcome_bonus_expires_at)}
                          </div>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDetailTab('membership')}
                        className="rounded-lg border border-violet-100 bg-violet-50/70 px-2 py-1.5 text-left hover:border-violet-300"
                      >
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-violet-700">Membership</div>
                        <div className="text-sm font-extrabold text-violet-900 leading-tight">
                          {activeMembership
                            ? activeMembership.plan?.name || 'Active'
                            : 'None'}
                        </div>
                        {activeMembership?.ends_at ? (
                          <div className="text-[10px] text-violet-700">
                            Till {fmtDay(activeMembership.ends_at)}
                          </div>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDetailTab('bookings')}
                        className="rounded-lg border border-blue-100 bg-blue-50/70 px-2 py-1.5 text-left hover:border-blue-300"
                      >
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-blue-700">Bookings</div>
                        <div className="text-sm font-extrabold text-blue-900 leading-tight">
                          {collapseCheckoutChildLeads(detail.service_bookings || []).length}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDetailTab('coupons')}
                        className="rounded-lg border border-amber-100 bg-amber-50/70 px-2 py-1.5 text-left hover:border-amber-300"
                      >
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-amber-700">Coupons</div>
                        <div className="text-sm font-extrabold text-amber-900 leading-tight">
                          {detail.coupon_assignments?.length || 0} assigned
                        </div>
                      </button>
                    </div>

                    <div>
                      <h3 className="font-bold text-gray-800 mb-1 flex items-center gap-1.5 text-[13px]">
                        <MapPin className="h-3.5 w-3.5" /> Addresses
                      </h3>
                      {detail.addresses?.length ? (
                        <div className="space-y-1">
                          {detail.addresses.map((a: any) => (
                            <div key={a.id} className="rounded-lg border border-gray-100 px-2.5 py-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <div className="font-bold text-[13px]">{a.label || 'Address'}</div>
                                {a.is_default ? (
                                  <span className="text-[10px] font-bold rounded-full bg-blue-100 text-blue-800 px-1.5 py-0.5">
                                    Default
                                  </span>
                                ) : null}
                              </div>
                              <div className="text-xs text-gray-600">{formatAddressLine(a) || '—'}</div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-gray-400 text-xs">No address saved</p>
                      )}
                    </div>

                    <div>
                      <h3 className="font-bold text-gray-800 mb-1 flex items-center gap-1.5 text-[13px]">
                        <Car className="h-3.5 w-3.5" /> Vehicles
                      </h3>
                      {detail.vehicles?.length ? (
                        <div className="space-y-1">
                          {detail.vehicles.map((v: any) => (
                            <div key={v.id} className="rounded-lg border border-gray-100 px-2.5 py-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <div className="font-bold text-[13px]">{v.vehicle_number}</div>
                                {v.is_default ? (
                                  <span className="text-[10px] font-bold rounded-full bg-blue-100 text-blue-800 px-1.5 py-0.5">
                                    Default
                                  </span>
                                ) : null}
                              </div>
                              <div className="text-xs text-gray-600">
                                {[v.make, v.model, v.variant, v.year, v.fuel_type].filter(Boolean).join(' · ')}
                              </div>
                              {v.odometer_km != null ? (
                                <div className="text-[10px] text-gray-500">
                                  Odometer {Number(v.odometer_km).toLocaleString('en-IN')} km
                                </div>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-gray-400 text-xs">No vehicles saved</p>
                      )}
                    </div>

                    <div>
                      <h3 className="font-bold text-gray-800 mb-1 flex items-center gap-1.5 text-[13px]">
                        <ShoppingCart className="h-3.5 w-3.5" /> Cart / incomplete booking
                      </h3>
                      {detail.cart?.items?.length ? (
                        <div className="rounded-lg border border-gray-100 px-2.5 py-1.5 space-y-1">
                          <div className="flex justify-between text-[10px] text-gray-500">
                            <span>{detail.cart.status || 'ACTIVE'}</span>
                            <span>Updated {fmtDate(detail.cart.updated_at)}</span>
                          </div>
                          {detail.cart.items.map((item: any) => (
                            <div key={item.id} className="flex justify-between gap-2 text-xs border-t border-gray-100 pt-1">
                              <div>
                                <div className="font-semibold text-gray-800">{item.service_type}</div>
                                <div className="text-gray-500">Qty {item.quantity}</div>
                              </div>
                              <div className="font-bold">{inr(Number(item.total_price || item.unit_price || 0))}</div>
                            </div>
                          ))}
                          {Number(detail.cart.grand_total) > 0 ? (
                            <div className="text-xs font-bold text-gray-800 pt-0.5">
                              Total {inr(Number(detail.cart.grand_total))}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <p className="text-gray-400 text-xs">No open cart</p>
                      )}
                    </div>

                    <div>
                      <h3 className="font-bold text-gray-800 mb-1 flex items-center gap-1.5 text-[13px]">
                        <Gift className="h-3.5 w-3.5" /> Referral
                      </h3>
                      <div className="space-y-2">
                        <div className="rounded-xl bg-[#023D95] p-3 text-white shadow-sm">
                          <div className="text-[10px] font-bold uppercase tracking-wide text-blue-200">
                            Manual (telecaller)
                          </div>
                          <div className="mt-1">
                            <div className="text-[10px] font-bold uppercase tracking-wide text-blue-200/80">
                              Referred by
                            </div>
                            {detail.manual_referral?.referred_by ? (
                              <LeadOpenLink
                                leadId={detail.manual_referral.referred_by.lead_id}
                                className="mt-0.5 text-sm font-semibold text-white"
                              >
                                {[
                                  detail.manual_referral.referred_by.customer_name,
                                  detail.manual_referral.referred_by.customer_phone,
                                  detail.manual_referral.referred_by.lead_number,
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </LeadOpenLink>
                            ) : (
                              <p className="mt-0.5 text-xs text-blue-100/70">
                                No one tagged a referrer on this customer&apos;s leads
                              </p>
                            )}
                          </div>
                          {detail.manual_referral?.telecallers?.length ? (
                            <div className="mt-0.5 text-xs text-blue-100">
                              Telecaller:{' '}
                              {detail.manual_referral.telecallers.map((t: any) => t.name).join(', ')}
                            </div>
                          ) : null}
                          <div className="mt-1.5 space-y-0.5">
                            <div className="text-[10px] font-bold uppercase tracking-wide text-blue-200/80">
                              They referred
                            </div>
                            {detail.manual_referral?.references_given?.length ? (
                              detail.manual_referral.references_given.map((row: any) => (
                                <LeadOpenLink
                                  key={row.lead_id}
                                  leadId={row.lead_id}
                                  className="w-full text-xs font-semibold text-white"
                                >
                                  {[
                                    row.customer_name || 'Lead',
                                    row.customer_phone || '—',
                                    row.lead_number,
                                    row.telecaller_name ? `TC: ${row.telecaller_name}` : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </LeadOpenLink>
                              ))
                            ) : (
                              <p className="text-xs text-blue-100/70">
                                No leads tagged as referred by this customer
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="rounded-xl border border-gray-100 px-2.5 py-1.5">
                          <div className="text-[10px] font-bold uppercase tracking-wide text-gray-500">
                            Refer &amp; Rise (app)
                          </div>
                          {detail.referral?.code ? (
                            <>
                              <div className="font-bold tracking-wide mt-0.5 text-gray-900">{detail.referral.code}</div>
                              <div className="text-[11px] text-gray-500">
                                {detail.referral.active === false ? 'Inactive' : 'Active'} · used{' '}
                                {detail.referral.usage_count || 0} time(s)
                              </div>
                              {detail.referral_events?.length ? (
                                <div className="text-[11px] text-gray-600 mt-0.5">
                                  {detail.referral_events.length} referral event(s)
                                </div>
                              ) : (
                                <div className="text-[11px] text-gray-400">No app referrals yet</div>
                              )}
                            </>
                          ) : (
                            <p className="text-gray-400 text-xs mt-0.5">No referral code</p>
                          )}
                        </div>
                      </div>
                    </div>

                    <div>
                      <h3 className="font-bold text-gray-800 mb-1 flex items-center gap-1.5 text-[13px]">
                        <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
                      </h3>
                      {detail.whatsapp_messages?.length ? (
                        <div className="space-y-1">
                          {detail.whatsapp_messages.slice(0, 8).map((m: any) => (
                            <div key={m.id} className="rounded-lg border border-gray-100 px-2.5 py-1.5">
                              <div className="flex justify-between gap-2 text-[10px] text-gray-500">
                                <span className="font-bold text-gray-700">
                                  {m.direction || 'MSG'} · {m.template_name || m.message_type || 'message'}
                                </span>
                                <span>{m.status} · {fmtDate(m.created_at)}</span>
                              </div>
                              {m.text_body ? (
                                <p className="text-xs text-gray-700 mt-0.5 whitespace-pre-line line-clamp-3">
                                  {m.text_body}
                                </p>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-gray-400 text-xs">No WhatsApp messages</p>
                      )}
                    </div>

                    {detail.rsa_leads?.length ? (
                      <div>
                        <h3 className="font-bold text-gray-800 mb-1 text-[13px]">RSA leads</h3>
                        <div className="space-y-1">
                          {detail.rsa_leads.map((r: any) => (
                            <div key={r.id} className="rounded-lg border border-gray-100 px-2.5 py-1.5">
                              <div className="flex justify-between gap-2">
                                <span className="font-bold text-[13px]">{r.service_type || 'RSA'}</span>
                                <span className="text-[10px] rounded-full bg-gray-100 px-2 py-0.5">
                                  {r.lead_status || r.complaint_status}
                                </span>
                              </div>
                              <div className="text-xs text-gray-600">
                                {[r.vehicle_number, r.vehicle_model, r.pincode].filter(Boolean).join(' · ')}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : detailTab === 'activity' ? (
                  <AppActivityTimeline
                    customerId={selectedId}
                    phone={detail.customer?.phone || null}
                  />
                ) : detailTab === 'bookings' ? (
                  <div className="space-y-3">
                    {(() => {
                      const allBookings = detail.service_bookings || [];
                      const bookingIndex = buildCheckoutLeadIndex(allBookings);
                      const visibleBookings = collapseCheckoutChildLeads(allBookings, allBookings, bookingIndex);
                      return (
                    <>
                    <h3 className="font-bold text-gray-800">Service Bookings ({visibleBookings.length})</h3>
                    {visibleBookings.length === 0 ? (
                      <p className="text-sm text-gray-400">No service bookings</p>
                    ) : (
                      visibleBookings.map((b: any) => {
                        const siblings = checkoutSiblingsFor(b, bookingIndex);
                        const serviceLabel =
                          siblings.length > 0
                            ? checkoutServiceLines(b, siblings).map((line) => line.name).join(', ')
                            : getLeadServiceLabel(b);
                        const vehicleLabel = b.vehicle_display || getLeadVehicleLabel(b);
                        const pricing = getLeadPricingBreakdown(b, {
                          walletTxAmount: b.wallet_used,
                          walletTxPercent: b.wallet_usage_percent,
                          payableOverride: b.payment_amount,
                        });
                        const reg =
                          b.vehicle_number && String(b.vehicle_number).trim().toUpperCase() !== 'NA'
                            ? String(b.vehicle_number).trim()
                            : null;
                        const crmStatusId = resolveAdminCrmStatusId(b);
                        const crmTint = leadStatusCardColors(crmStatusId);
                        return (
                        <div key={b.id} className="rounded-xl border p-3 text-sm">
                          <div className="flex justify-between gap-2">
                            {crmLeadPath(b.id) ? (
                              <Link
                                href={crmLeadPath(b.id)!}
                                className="font-bold text-[#023D95] hover:underline inline-flex items-center gap-1"
                              >
                                {b.lead_number || 'Lead'}
                                <ExternalLink className="h-3 w-3" />
                              </Link>
                            ) : (
                              <span className="font-bold">{b.lead_number || 'Lead'}</span>
                            )}
                            {b.lead_number ? (
                              <a
                                href={
                                  typeof window !== 'undefined' && window.location.pathname.startsWith('/dashboard/lead_manager')
                                    ? `/dashboard/lead_manager/leads?q=${encodeURIComponent(String(b.lead_number))}`
                                    : `/dashboard/super_admin/bookings?search=${encodeURIComponent(String(b.lead_number))}`
                                }
                                className="ml-2 inline-flex items-center gap-1 rounded-md bg-sky-50 px-1.5 py-0.5 text-[11px] font-bold text-sky-800 hover:bg-sky-100"
                                title="Open this lead in Bookings & Leads"
                              >
                                Bookings &amp; Leads ↗
                              </a>
                            ) : null}
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <select
                              key={`${b.id}:${bookingCrmSelectKey}`}
                              value={crmStatusId}
                              disabled={bookingCrmUpdatingId === String(b.id)}
                              onChange={(e) => void handleBookingCrmStatus(b, e.target.value)}
                              className="max-w-[150px] text-[11px] font-semibold rounded-full px-2 py-0.5"
                              style={{
                                backgroundColor: crmTint.badgeBg,
                                color: crmTint.badgeText,
                                boxShadow: `inset 0 0 0 1px ${crmTint.border}`,
                              }}
                              aria-label="Change lead status"
                            >
                              {ADMIN_CRM_STATUS_OPTIONS.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                            <span className="text-xs rounded-full bg-gray-100 px-2 py-0.5">{b.status}</span>
                          </div>
                          </div>
                          {Array.isArray(b.service_lines) && b.service_lines.length > 1 && siblings.length === 0 ? (
                            <div className="mt-1">
                              <div className="font-semibold text-gray-900">{b.service_lines[0]}</div>
                              <div className="mt-0.5 flex flex-wrap gap-1">
                                {b.service_lines.slice(1).map((name: string) => (
                                  <span key={name} className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700">
                                    + {name}
                                  </span>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <div className="font-semibold text-gray-900 mt-1">{serviceLabel}</div>
                          )}
                          {(() => {
                            const hist: any[] = Array.isArray(b.coupon_meta?.profile_history) ? b.coupon_meta.profile_history : [];
                            const removed = hist
                              .map((h) => String(h?.summary || ''))
                              .filter((t) => /^package removed:/i.test(t))
                              .map((t) => t.replace(/^package removed:\s*/i, ''));
                            return removed.length ? (
                              <div className="mt-1 text-[11px] font-semibold text-rose-600">
                                Removed later in CRM: {removed.join(', ')}
                              </div>
                            ) : null;
                          })()}
                          {vehicleLabel || reg ? (
                            <div className="mt-2 flex items-start gap-2 text-xs text-gray-700">
                              <Car className="h-3.5 w-3.5 text-gray-400 shrink-0 mt-0.5" />
                              <div>
                                {vehicleLabel ? <div className="font-semibold">{vehicleLabel}</div> : null}
                                {reg ? <div className="text-gray-500">{reg}</div> : null}
                              </div>
                            </div>
                          ) : null}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-xs text-gray-600 mt-2">
                            {b.city ? <div><span className="text-gray-400">City:</span> {b.city}</div> : null}
                            {b.booking_source_label ? <div><span className="text-gray-400">Source:</span> {b.booking_source_label}</div> : null}
                            {b.referred_by ? (
                              <div className="sm:col-span-2">
                                <span className="text-violet-600">Referred by (manual):</span>{' '}
                                <LeadOpenLink
                                  leadId={b.referred_by.lead_id}
                                  className="font-semibold text-[#023D95]"
                                >
                                  {[b.referred_by.customer_name, b.referred_by.customer_phone]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </LeadOpenLink>
                              </div>
                            ) : null}
                            {b.assigned_telecaller_name ? (
                              <div className="sm:col-span-2">
                                <span className="text-gray-400">Telecaller:</span> {b.assigned_telecaller_name}
                              </div>
                            ) : null}
                          </div>
                          {(() => {
                            const pb = b.price_breakdown || {};
                            const subtotal = Number(pb.serviceSubtotal || 0) || pricing.original;
                            const coupon = Number(pb.couponDiscount || 0) || pricing.couponDiscount;
                            const referral = pricing.referralDiscount;
                            const memberDisc = Number(pb.membershipBundleDiscount || 0);
                            const wallet = Number(pb.walletUsed || 0) || pricing.walletUsed;
                            const walletPct = b.wallet_usage_percent || pb.walletUsagePercent || pricing.walletUsagePercent;
                            const memberFee = Number(pb.membershipFee || 0);
                            const invoice = Number(pb.invoiceAmount || 0);
                            const payable = pricing.payable;
                            if (subtotal <= 0 && payable <= 0) return null;
                            const Row = ({ label, value, tone, sign }: { label: string; value: number; tone: string; sign: '−' | '+' | '' }) => (
                              <div className={`flex justify-between gap-3 ${tone}`}>
                                <span>{label}</span>
                                <span className="font-semibold">{sign}{inr(value)}</span>
                              </div>
                            );
                            return (
                              <div className="mt-3 rounded-lg bg-[#004AAD] border border-[#023D95] p-2.5 space-y-1 text-xs text-white shadow-sm">
                                {(() => {
                                  const lines: Array<{ kind: string; name: string; price: number }> = Array.isArray(b.price_lines) ? b.price_lines : [];
                                  if (!lines.length) {
                                    return subtotal > 0 ? <Row label="Service amount" value={subtotal} tone="text-white" sign="" /> : null;
                                  }
                                  const linesTotal = lines.reduce((sum, l) => sum + (Number(l.price) || 0), 0);
                                  return (
                                    <>
                                      {lines.map((l, idx) => (
                                        <div key={`${l.name}-${idx}`} className="flex justify-between gap-3 text-white">
                                          <span>
                                            {l.kind === 'addon' ? (
                                              <span className="mr-1 rounded bg-white/20 px-1 py-px text-[10px] font-bold text-white">ADD-ON</span>
                                            ) : null}
                                            {l.name}
                                          </span>
                                          <span className="font-semibold">{l.price > 0 ? inr(l.price) : '—'}</span>
                                        </div>
                                      ))}
                                      {lines.length > 1 || (subtotal > 0 && Math.abs(subtotal - linesTotal) > 1) ? (
                                        <div className="flex justify-between gap-3 border-t border-dashed border-white/30 pt-1 text-white">
                                          <span className="font-semibold">Subtotal</span>
                                          <span className="font-bold">{inr(subtotal > 0 ? subtotal : linesTotal)}</span>
                                        </div>
                                      ) : null}
                                    </>
                                  );
                                })()}
                                {coupon > 0 ? (
                                  <Row label={`Coupon discount${b.coupon_display_code ? ` (${b.coupon_display_code})` : ''}`} value={coupon} tone="text-emerald-200" sign="−" />
                                ) : null}
                                {referral > 0 ? <Row label="Referral reward" value={referral} tone="text-emerald-200" sign="−" /> : null}
                                {memberDisc > 0 && memberFee <= 0 ? <Row label="Membership discount (on service)" value={memberDisc} tone="text-emerald-200" sign="−" /> : null}
                                {wallet > 0 ? (
                                  <Row label={`Wallet used${walletPct ? ` (${walletPct}%)` : ''}`} value={wallet} tone="text-sky-200" sign="−" />
                                ) : null}
                                {memberFee > 0 ? (
                                  <div className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-amber-800">
                                    <div className="flex justify-between gap-3">
                                      <span className="font-semibold">MyFNG membership (bought with booking)</span>
                                      <span className="font-semibold">+{inr(memberFee)}</span>
                                    </div>
                                    {memberDisc > 0 ? (
                                      <div className="flex justify-between gap-3 text-emerald-700">
                                        <span>Booking + membership discount</span>
                                        <span className="font-semibold">−{inr(memberDisc)}</span>
                                      </div>
                                    ) : null}
                                    <div className="flex justify-between gap-3 border-t border-amber-200 pt-1 mt-1">
                                      <span>Membership net · not paid yet, collect with service</span>
                                      <span className="font-bold">{inr(Math.max(0, memberFee - memberDisc))}</span>
                                    </div>
                                  </div>
                                ) : null}
                                {pb.membershipPaidOnline ? (
                                  <div className="rounded-md border border-blue-200 bg-white px-2 py-1.5 text-blue-800">
                                    <div className="flex justify-between gap-3">
                                      <span className="font-semibold">MyFNG membership · paid online ✓</span>
                                      <span className="font-bold">
                                        {Number(pb.membershipPlanPrice || 0) > 0
                                          ? inr(Math.max(0, Number(pb.membershipPlanPrice) - memberDisc))
                                          : 'Paid'}
                                      </span>
                                    </div>
                                    {Number(pb.membershipPlanPrice || 0) > 0 ? (
                                      <div className="text-[11px]">
                                        Plan {inr(Number(pb.membershipPlanPrice))}
                                        {memberDisc > 0 ? ` − booking discount ${inr(memberDisc)}` : ''} · not part of payable below
                                      </div>
                                    ) : (
                                      <div className="text-[11px]">Not part of payable below</div>
                                    )}
                                  </div>
                                ) : null}
                                {invoice > 0 ? (
                                  <div className="text-[11px] text-blue-100">Final invoice amount used below</div>
                                ) : null}
                                <div className="flex justify-between gap-3 border-t border-white/30 pt-1.5 mt-1">
                                  <span className="font-bold text-white">Actual payable</span>
                                  <span className="font-extrabold text-white text-sm">{inr(payable)}</span>
                                </div>
                                {subtotal > 0 && coupon + referral + memberDisc + wallet > 0 ? (
                                  <div className="text-[11px] font-semibold text-emerald-200">
                                    Total saved {inr(coupon + referral + memberDisc + wallet)}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })()}
                          <div className="text-xs text-gray-500 mt-2">{fmtDate(b.created_at)}</div>
                          {b.coupon_display_code ? (
                            <div className="mt-2 text-xs font-bold text-emerald-700">
                              Coupon: {b.coupon_display_code}
                              {b.coupon_display_discount ? ` · −${inr(b.coupon_display_discount)}` : ''}
                            </div>
                          ) : null}
                        </div>
                      );})
                    )}
                    </>
                      );
                    })()}

                    {(detail.chatbot_bookings || []).length > 0 ? (
                      <>
                        <h3 className="font-bold text-gray-800 pt-2">MISA AI Bookings</h3>
                        {detail.chatbot_bookings.map((b: any) => (
                          <div key={b.id} className="rounded-xl border border-dashed p-3 text-sm">
                            <div className="font-bold">{b.service_name || 'Chatbot booking'}</div>
                            <div className="text-xs text-gray-600 mt-1">{b.car_model || '—'} · {b.city || '—'}</div>
                            {b.quoted_price ? (
                              <div className="text-xs font-bold text-emerald-700 mt-1">{inr(Number(b.quoted_price))}</div>
                            ) : null}
                            <div className="text-xs text-gray-400 mt-1">{fmtDate(b.created_at)} · {b.status || '—'}</div>
                          </div>
                        ))}
                      </>
                    ) : null}
                  </div>
                ) : detailTab === 'wallet' ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-xl bg-blue-50 p-3">
                        <div className="text-xs text-blue-700">Available balance</div>
                        <div className="text-xl font-extrabold text-blue-800">
                          {inr(detail.wallet?.spendable_balance ?? detail.wallet?.current_balance ?? 0)}
                        </div>
                      </div>
                      <div className="rounded-xl bg-emerald-50 p-3">
                        <div className="text-xs text-emerald-700">Cashback earned</div>
                        <div className="text-xl font-extrabold text-emerald-800">
                          {inr(detail.wallet?.totals?.earned_cashback ?? 0)}
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl border-2 border-dashed border-blue-200 bg-blue-50/60 p-4 space-y-3">
                      <div>
                        <h3 className="font-bold text-blue-900 flex items-center gap-2">
                          <Wallet className="h-4 w-4" />
                          Adjust Wallet Balance
                        </h3>
                        <p className="text-xs text-blue-700 mt-1">
                          Customer ke wallet mein amount add ya remove karo — app mein turant update hoga.
                        </p>
                      </div>

                      {walletCreditMessage ? (
                        <div className="rounded-xl bg-emerald-100 border border-emerald-200 px-3 py-2 text-xs font-semibold text-emerald-800">
                          {walletCreditMessage}
                        </div>
                      ) : null}

                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block text-xs font-semibold text-gray-700">
                          Amount (₹)
                          <input
                            type="number"
                            min="1"
                            step="1"
                            value={walletCreditAmount}
                            onChange={(e) => setWalletCreditAmount(e.target.value)}
                            disabled={walletCreditLoading}
                            placeholder="e.g. 500"
                            className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-900"
                          />
                        </label>

                        <label className="block text-xs font-semibold text-gray-700">
                          Note (optional)
                          <input
                            type="text"
                            value={walletCreditNote}
                            onChange={(e) => setWalletCreditNote(e.target.value)}
                            disabled={walletCreditLoading}
                            placeholder="Reason — refund, correction, etc."
                            className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-900"
                          />
                        </label>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => handleWalletAdjust('credit')}
                          disabled={walletCreditLoading || !walletCreditAmount}
                          className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          <Plus className="h-4 w-4" />
                          {walletCreditLoading ? 'Saving…' : 'Add to Wallet'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleWalletAdjust('debit')}
                          disabled={walletCreditLoading || !walletCreditAmount}
                          className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50"
                        >
                          <Minus className="h-4 w-4" />
                          {walletCreditLoading ? 'Saving…' : 'Remove from Wallet'}
                        </button>
                      </div>
                    </div>

                    <h3 className="font-bold text-gray-800">Wallet History</h3>
                    {(detail.wallet_transactions || []).length === 0 ? (
                      <p className="text-sm text-gray-400">No transactions</p>
                    ) : (
                      <div className="space-y-2">
                        {detail.wallet_transactions.map((tx: any) => (
                          <div key={tx.id} className="rounded-xl border p-3 text-sm flex justify-between gap-3">
                            <div>
                              <div className="font-bold">
                                {tx.metadata?.label
                                  ? String(tx.metadata.label)
                                  : `${tx.transaction_type} · ${tx.source}`}
                              </div>
                              <div className="text-xs text-gray-500">{fmtDate(tx.created_at)}</div>
                              {tx.metadata?.label ? (
                                <div className="text-xs text-gray-500 mt-1">
                                  {tx.transaction_type} · {tx.source}
                                </div>
                              ) : null}
                            </div>
                            <div className="text-right">
                              <div
                                className={`font-extrabold ${
                                  tx.transaction_type === 'CREDIT' ? 'text-emerald-600' : 'text-red-600'
                                }`}
                              >
                                {tx.transaction_type === 'CREDIT' ? '+' : '−'}
                                {inr(tx.amount)}
                              </div>
                              <div className="text-xs text-gray-400">Bal {inr(tx.balance_after)}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : detailTab === 'membership' ? (
                  <div className="space-y-4">
                    <div className="rounded-2xl border-2 border-dashed border-violet-200 bg-violet-50/60 p-4 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="font-bold text-violet-900 flex items-center gap-2">
                            <Crown className="h-4 w-4" />
                            Manual Activate
                          </h3>
                          <p className="text-xs text-violet-700 mt-1">
                            Payment ho gaya par app se activate nahi hua? Yahan se turant activate karo.
                          </p>
                        </div>
                        {activeMembership ? (
                          <span className="text-[11px] font-bold rounded-full bg-amber-100 text-amber-800 px-2 py-1 shrink-0">
                            Active plan replace hogi
                          </span>
                        ) : null}
                      </div>

                      {activateMessage ? (
                        <div className="rounded-xl bg-emerald-100 border border-emerald-200 px-3 py-2 text-xs font-semibold text-emerald-800">
                          {activateMessage}
                        </div>
                      ) : null}

                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block text-xs font-semibold text-gray-700">
                          Membership plan
                          <select
                            value={activatePlanId}
                            onChange={(e) => handleActivatePlanChange(e.target.value)}
                            disabled={plansLoading || activateLoading}
                            className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-900"
                          >
                            {plansLoading ? <option>Loading plans...</option> : null}
                            {!plansLoading && membershipPlans.length === 0 ? (
                              <option value="">No active plans</option>
                            ) : null}
                            {membershipPlans.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} · {p.membership_type || 'SERVICE'} · ₹{Number(p.price || 0).toLocaleString('en-IN')}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="block text-xs font-semibold text-gray-700">
                          Admin note (optional)
                          <input
                            type="text"
                            value={activateNotes}
                            onChange={(e) => setActivateNotes(e.target.value)}
                            disabled={activateLoading}
                            placeholder="e.g. Razorpay pay_xxx, UPI ref..."
                            className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900"
                          />
                        </label>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block text-xs font-semibold text-gray-700">
                          Start date
                          <input
                            type="datetime-local"
                            value={activateStartDate}
                            onChange={(e) => setActivateStartDate(e.target.value)}
                            disabled={activateLoading}
                            className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900"
                          />
                        </label>

                        <label className="block text-xs font-semibold text-gray-700">
                          End date
                          <input
                            type="datetime-local"
                            value={activateEndDate}
                            onChange={(e) => setActivateEndDate(e.target.value)}
                            disabled={activateLoading}
                            className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900"
                          />
                        </label>
                      </div>
                      <p className="text-[11px] text-violet-700">
                        End date plan duration se auto-fill hoti hai; zarurat ho to manually change kar sakte ho.
                      </p>

                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-gray-700">
                        <input
                          type="checkbox"
                          checked={activateSecondCar}
                          onChange={(e) => setActivateSecondCar(e.target.checked)}
                          disabled={activateLoading}
                          className="rounded border-gray-300"
                        />
                        Include 2nd car add-on
                      </label>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={handleManualActivate}
                          disabled={activateLoading || !activatePlanId || plansLoading || !activateStartDate || !activateEndDate}
                          className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-bold text-white hover:bg-violet-700 disabled:opacity-50"
                        >
                          {activateLoading ? 'Working...' : 'Activate Now'}
                        </button>
                        {activeMembership ? (
                          <button
                            type="button"
                            onClick={handleManualExpire}
                            disabled={activateLoading}
                            className="inline-flex items-center gap-2 rounded-xl border border-red-200 bg-white px-4 py-2 text-sm font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
                          >
                            Expire Active
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {activeMembership ? (
                      <div className="rounded-2xl border border-blue-200 bg-blue-50/50 p-4 space-y-3">
                        <div>
                          <h3 className="font-bold text-blue-900">App claim buttons</h3>
                          <p className="text-xs text-blue-800 mt-1">
                            Booking glitch / claims dikhe nahi — yahan se app pe claim buttons Show, Hide, ya Auto
                            (pehli completed service ke baad) set karo.
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {([
                            { id: 'AUTO', label: 'Auto (rules)' },
                            { id: 'SHOW', label: 'Show claims' },
                            { id: 'HIDE', label: 'Hide claims' },
                          ] as const).map((opt) => {
                            const current = String(activeMembership.claims_button_override || 'AUTO').toUpperCase();
                            const active = current === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                disabled={activateLoading}
                                onClick={() => handleClaimsButtonOverride(opt.id)}
                                className={`rounded-xl px-3 py-2 text-xs font-bold disabled:opacity-50 ${
                                  active
                                    ? 'bg-[#004AAD] text-white'
                                    : 'border border-blue-200 bg-white text-blue-900 hover:bg-blue-50'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {activeMembership && membershipClaimsPanel ? (
                      <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <h3 className="font-bold text-emerald-900 flex items-center gap-2">
                              <Gift className="h-4 w-4" />
                              Membership benefits
                            </h3>
                            <p className="text-xs text-emerald-800 mt-1">
                              App jaisi list — 2× / quota dikhega. Yahan se manual claim (booking lead banegi).
                            </p>
                          </div>
                          <span
                            className={`shrink-0 text-[10px] font-bold uppercase px-2 py-1 rounded-full ${
                              membershipClaimsPanel.claims_unlocked
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {membershipClaimsPanel.claims_unlocked ? 'Claims open' : 'App locked'}
                          </span>
                        </div>
                        {!membershipClaimsPanel.claims_unlocked && membershipClaimsPanel.claims_unlock_message ? (
                          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                            App: {membershipClaimsPanel.claims_unlock_message} — admin manual claim phir bhi kar sakte ho.
                          </p>
                        ) : null}
                        <div className="space-y-3">
                          {membershipBenefitRows.info.length > 0 ? (
                            <div>
                              <p className="text-[10px] font-bold uppercase tracking-wide text-gray-500 mb-1.5">
                                Always-on perks
                              </p>
                              <div className="grid grid-cols-5 gap-1.5 min-w-0">
                                {membershipBenefitRows.info.map((b: any) => (
                                  <div
                                    key={b.benefit_code}
                                    className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-center shadow-sm min-h-[72px] flex flex-col justify-between"
                                    title={b.title}
                                  >
                                    <p className="text-[10px] font-bold text-gray-900 leading-tight line-clamp-3">
                                      {b.title}
                                    </p>
                                    <span className="mt-1 inline-block self-center text-[8px] font-bold uppercase text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded">
                                      Info
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : null}

                          {membershipBenefitRows.claim.length > 0 ? (
                            <div>
                              <p className="text-[10px] font-bold uppercase tracking-wide text-gray-500 mb-1.5">
                                Claim benefits
                              </p>
                              <div className="grid grid-cols-3 gap-2">
                                {membershipBenefitRows.claim.map((b: any) => {
                                  const usedUp =
                                    b.max_usage != null &&
                                    (b.used_count ?? 0) + (b.pending_count ?? 0) >= b.max_usage;
                                  const canAdminClaim =
                                    b.show_claim_button && !b.approval_pending && !usedUp;
                                  return (
                                    <div
                                      key={b.benefit_code}
                                      className="rounded-xl border border-slate-200 bg-white p-2.5 text-sm flex flex-col min-h-[118px]"
                                    >
                                      <div className="flex items-start justify-between gap-1 min-h-0">
                                        <p className="text-[11px] font-bold text-gray-900 leading-snug line-clamp-2">
                                          {b.title}
                                        </p>
                                        <span
                                          className={`shrink-0 text-[8px] font-bold uppercase px-1.5 py-0.5 rounded ${
                                            b.approval_pending
                                              ? 'bg-amber-100 text-amber-800'
                                              : b.claimable
                                                ? 'bg-emerald-100 text-emerald-700'
                                                : 'bg-gray-100 text-gray-600'
                                          }`}
                                        >
                                          {b.quota_label || b.status_label}
                                        </span>
                                      </div>
                                      <div className="mt-1.5 text-[10px] text-gray-600">
                                        Used <strong>{b.used_count ?? 0}</strong>
                                        {b.max_usage != null ? `/${b.max_usage}` : ''}
                                        {b.remaining != null ? (
                                          <span className="text-emerald-700 font-semibold">
                                            {' '}
                                            · {b.remaining} left
                                          </span>
                                        ) : null}
                                      </div>
                                      <button
                                        type="button"
                                        disabled={!canAdminClaim || claimingBenefitCode === b.benefit_code}
                                        onClick={() => void handleAdminBenefitClaim(b)}
                                        className="mt-auto pt-2 w-full inline-flex items-center justify-center gap-1 rounded-lg bg-[#004AAD] px-2 py-1.5 text-[10px] font-bold text-white hover:bg-blue-800 disabled:opacity-50"
                                      >
                                        {claimingBenefitCode === b.benefit_code ? (
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : null}
                                        Claim
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}

                    {activeMembership && membershipClaimsPanel ? (
                      <div>
                        <h3 className="font-bold text-gray-800 mb-2 flex items-center gap-2">
                          <AlertTriangle className="h-4 w-4 text-amber-600" />
                          Pending approval
                        </h3>
                        {(membershipClaimsPanel.pending_claim_requests || []).length === 0 ? (
                          <p className="text-sm text-gray-400">No pending benefit claims</p>
                        ) : (
                          <div className="space-y-2">
                            {membershipClaimsPanel.pending_claim_requests.map((req: any) => (
                              <div
                                key={req.id}
                                className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-sm"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <div className="font-bold">{req.benefit_title || req.benefit_code}</div>
                                    <div className="text-xs text-gray-500 mt-1">{fmtDate(req.created_at)}</div>
                                    {req.vehicle_label || req.vehicle_number ? (
                                      <div className="text-xs text-gray-600 mt-1">
                                        {req.vehicle_label || req.vehicle_number}
                                      </div>
                                    ) : null}
                                  </div>
                                  <div className="flex flex-col gap-1.5 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => void handleReviewClaimRequest(req.id, 'approve')}
                                      disabled={reviewingClaimRequestId === req.id}
                                      className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
                                    >
                                      Approve
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleReviewClaimRequest(req.id, 'reject')}
                                      disabled={reviewingClaimRequestId === req.id}
                                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-50 disabled:opacity-60"
                                    >
                                      Reject
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : null}

                    <h3 className="font-bold text-gray-800">Memberships</h3>
                    {(detail.memberships || []).length === 0 ? (
                      <p className="text-sm text-gray-400">No membership purchased</p>
                    ) : (
                      detail.memberships.map((m: any) => (
                        <div key={m.id} className="rounded-xl border p-3 text-sm">
                          <div className="flex justify-between gap-2">
                            <span className="font-bold">{m.plan?.name || 'Plan'}</span>
                            <span className="text-xs rounded-full bg-violet-100 px-2 py-0.5 font-bold text-violet-700">
                              {m.status}
                            </span>
                          </div>
                          <div className="text-xs text-gray-500 mt-1">
                            {m.plan?.membership_type || 'SERVICE'} · {inr(Number(m.plan?.price || 0))}
                          </div>
                          <div className="text-xs text-gray-500">
                            {fmtDate(m.starts_at)} → {fmtDate(m.ends_at)}
                          </div>
                          {m.has_second_car ? (
                            <div className="mt-1 text-xs font-semibold text-blue-700">Includes 2nd car add-on</div>
                          ) : null}
                        </div>
                      ))
                    )}

                    <h3 className="font-bold text-gray-800 pt-2 flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4" />
                      Claim history
                    </h3>
                    {(membershipClaimsPanel?.claim_history || []).length === 0 &&
                    (detail.membership_usage || []).length === 0 ? (
                      <p className="text-sm text-gray-400">No membership benefits used yet</p>
                    ) : (
                      <div className="space-y-2">
                        {(membershipClaimsPanel?.claim_history?.length
                          ? membershipClaimsPanel.claim_history
                          : detail.membership_usage
                        ).map((h: any) => {
                          const claimStatus = String(h.claim_status || 'APPROVED').toUpperCase();
                          const isUsageOnly = !h.claim_status && h.reference_type;
                          if (isUsageOnly) {
                            return (
                              <div key={h.id} className="rounded-xl border p-3 text-sm flex justify-between gap-3">
                                <div>
                                  <div className="font-bold">{h.benefit_title || h.benefit_code}</div>
                                  <div className="text-xs text-gray-500">
                                    {h.reference_type || 'USAGE'} · {fmtDate(h.created_at)}
                                  </div>
                                </div>
                              </div>
                            );
                          }
                          return (
                            <div key={h.id} className="rounded-xl border p-3 text-sm">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="font-bold">{h.benefit_title || h.benefit_code}</div>
                                  <div className="text-xs text-gray-500 mt-1">{fmtDate(h.created_at)}</div>
                                  {h.vehicle_label || h.vehicle_number ? (
                                    <div className="text-xs text-gray-600 mt-1">
                                      {h.vehicle_label || h.vehicle_number}
                                    </div>
                                  ) : null}
                                  {h.lead_number ? (
                                    <div className="text-xs font-semibold text-violet-700 mt-1">
                                      Booking #{h.lead_number}
                                      {h.lead_status ? ` · ${h.lead_status}` : ''}
                                    </div>
                                  ) : null}
                                </div>
                                {claimStatus === 'APPROVED' && h.reference_type === 'LEAD' ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleRevokeClaim(h)}
                                    disabled={revokingClaimId === h.id}
                                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-bold text-red-700 hover:bg-red-100 disabled:opacity-60"
                                  >
                                    {revokingClaimId === h.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <RotateCcw className="h-3.5 w-3.5" />
                                    )}
                                    Cancel claim
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-4">
                    <h3 className="font-bold text-gray-800">Assigned Coupons</h3>
                    {(detail.coupon_assignments || []).length === 0 ? (
                      <p className="text-sm text-gray-400">No personal coupons assigned</p>
                    ) : (
                      detail.coupon_assignments.map((a: any) => (
                        <div key={a.id} className="rounded-xl border p-3 text-sm">
                          <div className="font-bold">{a.coupon?.code || 'Coupon'}</div>
                          <div className="text-xs text-gray-500">{a.coupon?.description || '—'}</div>
                          <div className="text-xs mt-1">
                            Assigned {fmtDate(a.created_at)} ·{' '}
                            <span className={a.redeemed_at ? 'text-emerald-700 font-bold' : 'text-amber-700 font-bold'}>
                              {a.redeemed_at ? `Redeemed ${fmtDate(a.redeemed_at)}` : 'Not used yet'}
                            </span>
                          </div>
                        </div>
                      ))
                    )}

                    <h3 className="font-bold text-gray-800 pt-2">Checkout Redemptions</h3>
                    {(detail.coupon_redemptions || []).length === 0 ? (
                      <p className="text-sm text-gray-400">No checkout redemptions linked to this phone</p>
                    ) : (
                      detail.coupon_redemptions.map((r: any) => (
                        <div key={r.id} className="rounded-xl border p-3 text-sm flex justify-between gap-3">
                          <div>
                            <div className="font-bold">{r.coupon?.code || 'Coupon'}</div>
                            <div className="text-xs text-gray-500">{fmtDate(r.created_at)}</div>
                          </div>
                          <div className="font-extrabold text-emerald-700">
                            −{inr(Number(r.discount_amount_applied || 0))}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
