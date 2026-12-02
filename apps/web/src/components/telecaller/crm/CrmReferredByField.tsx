'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Search, UserPlus, X } from 'lucide-react';
import type { CrmReferredBy, CrmReferrerSearchHit } from '@/lib/telecaller/crmLeadReference';
import { referredByFromSearchHit, referredByLabel } from '@/lib/telecaller/crmLeadReference';

type Hit = CrmReferrerSearchHit;

export function CrmTheyReferredTable({
  referredTo,
  leadHref,
  className = '',
}: {
  referredTo: Hit[];
  leadHref: (id: string) => string;
  className?: string;
}) {
  if (!referredTo.length) return null;
  return (
    <div className={`${className} w-full max-w-[17rem] shrink-0 sm:max-w-[19rem]`}>
      <div className="overflow-hidden rounded-lg border border-[#023D95]/25 bg-[#E8F2FF] shadow-sm">
        <div className="flex items-center justify-between bg-[#C5DCFF] px-2 py-1">
          <span className="text-[10px] font-bold uppercase tracking-wide text-[#023D95]">They referred</span>
          <span className="min-w-[1.25rem] rounded-full bg-[#023D95]/15 px-1.5 text-center text-[9px] font-bold tabular-nums text-[#023D95]">
            {referredTo.length}
          </span>
        </div>
        <ul className="max-h-20 overflow-y-auto overscroll-contain bg-[#F3F8FF]">
          {referredTo.map((row) => (
            <li
              key={row.id}
              className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-1.5 border-t border-[#023D95]/10 px-2 py-1 first:border-t-0"
            >
              <span
                className="truncate text-[11px] font-semibold leading-tight text-slate-800"
                title={row.customer_name || ''}
              >
                {row.customer_name || '—'}
              </span>
              <span className="truncate text-[10px] tabular-nums text-slate-600" title={row.customer_phone || ''}>
                {row.customer_phone || '—'}
              </span>
              <Link
                href={leadHref(row.id)}
                className="text-[10px] font-bold leading-none text-[#023D95] hover:underline"
              >
                {row.lead_number || 'Open'}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function CrmReferredByField({
  leadId,
  value,
  onChange,
  referredTo,
  leadHref,
  className,
  hideLabel = false,
  dense = false,
  hideReferredTo = false,
}: {
  leadId: string;
  value: CrmReferredBy | null;
  onChange: (next: CrmReferredBy | null) => void;
  referredTo: Hit[];
  leadHref: (id: string) => string;
  className?: string;
  /** Parent already shows FieldLabel — avoid duplicate "Referred by". */
  hideLabel?: boolean;
  dense?: boolean;
  /** When true, parent renders "They referred" (e.g. beside service date). */
  hideReferredTo?: boolean;
}) {
  const inputCls = dense
    ? 'w-full min-w-0 rounded-lg border border-slate-200 bg-white py-1.5 pl-9 pr-3 text-sm text-slate-800 shadow-sm outline-none focus:border-[#023D95] focus:ring-2 focus:ring-[#023D95]/20'
    : 'w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-800 outline-none focus:border-[#023D95] focus:ring-2 focus:ring-[#023D95]/15';
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const term = q.trim();
    if (term.length < 4) {
      setHits([]);
      return;
    }
    timer.current = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(
          `/api/telecaller/crm/lead-reference?q=${encodeURIComponent(term)}&exclude=${encodeURIComponent(leadId)}`,
        );
        const json = await res.json().catch(() => ({}));
        setHits(Array.isArray(json.results) ? json.results : []);
      } catch {
        setHits([]);
      } finally {
        setSearching(false);
      }
    }, 280);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [q, leadId]);

  return (
    <div className={className || 'sm:col-span-2 lg:col-span-4 space-y-3'}>
      <div>
        {hideLabel ? null : (
          <label className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-slate-600">
            Referred by
          </label>
        )}
        {value ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2">
            <UserPlus className="h-4 w-4 text-violet-700" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-slate-900">{referredByLabel(value)}</p>
              {value.lead_number ? (
                <p className="text-[11px] text-slate-500">{value.lead_number}</p>
              ) : value.customer_id ? (
                <p className="text-[11px] text-slate-500">App customer</p>
              ) : null}
            </div>
            {value.lead_id ? (
              <Link
                href={leadHref(value.lead_id)}
                className="text-xs font-bold text-violet-700 hover:underline"
              >
                Open lead
              </Link>
            ) : null}
            <button
              type="button"
              onClick={() => onChange(null)}
              className="rounded-lg p-1 text-slate-500 hover:bg-white hover:text-rose-600"
              aria-label="Clear referred by"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="relative">
            <Search
              className={`pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 ${
                dense ? 'h-3.5 w-3.5' : 'h-4 w-4 left-3'
              }`}
            />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search referrer — CRM lead or app customer"
              className={inputCls}
            />
            {searching ? (
              <p className="mt-1 text-[11px] text-slate-500">Searching…</p>
            ) : null}
            {hits.length > 0 ? (
              <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                {hits.map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    className="flex w-full items-start justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50"
                    onClick={() => {
                      onChange(referredByFromSearchHit(hit));
                      setQ('');
                      setHits([]);
                    }}
                  >
                    <span>
                      <span className="block text-sm font-bold text-slate-900">
                        {hit.customer_name || 'Unknown'}
                      </span>
                      <span className="block text-xs text-slate-500">
                        {hit.customer_phone}
                        {hit.lead_number ? ` · ${hit.lead_number}` : ''}
                        {hit.source === 'customer' ? ' · app' : ''}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {hideReferredTo ? null : <CrmTheyReferredTable referredTo={referredTo} leadHref={leadHref} />}
    </div>
  );
}
