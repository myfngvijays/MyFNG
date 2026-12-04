'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Plus, SlidersHorizontal, Trash2 } from 'lucide-react';

const DIRECT_MAX = 5;

type Row = { id: string; name: string; owner_id: string };

function pickDirectViews(views: Row[], activeId: string, showAll: boolean) {
  if (showAll || views.length <= DIRECT_MAX) return views;
  const head = views.slice(0, DIRECT_MAX);
  const activeIdx = views.findIndex((row) => row.id === activeId);
  if (activeIdx < DIRECT_MAX || activeIdx < 0) return head;
  const active = views[activeIdx];
  return [...head.slice(0, DIRECT_MAX - 1), active];
}

export default function CrmSavedFiltersNav({
  leadsHref,
  collapsed,
}: {
  leadsHref: string;
  collapsed: boolean;
}) {
  const pathname = usePathname();
  const [activeId, setActiveId] = useState('');
  const [views, setViews] = useState<Row[]>([]);
  const [me, setMe] = useState('');
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/lead-manager/saved-views', { credentials: 'include' });
      const json = await res.json().catch(() => ({}));
      const rows = (Array.isArray(json?.views) ? json.views : [])
        .filter((row: any) => row?.filters?.kind === 'crm_leads')
        .map((row: any) => ({
          id: String(row.id),
          name: String(row.name || 'View'),
          owner_id: String(row.owner_id || ''),
        }));
      setViews(rows);
      setMe(String(json?.me || ''));
    } catch {
      setViews([]);
    }
  }, []);

  useEffect(() => {
    const read = () => {
      const id = new URLSearchParams(window.location.search).get('view') || '';
      setActiveId(id);
    };
    read();
    void load();
    const onChange = () => {
      read();
      void load();
    };
    window.addEventListener('myfng:crm-views-changed', onChange);
    window.addEventListener('popstate', read);
    return () => {
      window.removeEventListener('myfng:crm-views-changed', onChange);
      window.removeEventListener('popstate', read);
    };
  }, [load, pathname]);

  useEffect(() => {
    if (!activeId) return;
    const idx = views.findIndex((row) => row.id === activeId);
    if (idx >= DIRECT_MAX) setShowAll(true);
  }, [activeId, views]);

  const remove = async (id: string) => {
    await fetch(`/api/lead-manager/saved-views?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    setViews((prev) => prev.filter((row) => row.id !== id));
    if (activeId === id) setActiveId('');
    window.dispatchEvent(new CustomEvent('myfng:crm-views-changed'));
  };

  const visible = useMemo(() => pickDirectViews(views, activeId, showAll), [views, activeId, showAll]);
  const hiddenCount = showAll ? 0 : Math.max(0, views.length - visible.length);

  if (!views.length) return null;

  const childOn = views.some((row) => row.id === activeId);

  const renderRow = (row: Row) => {
    const on = activeId === row.id;
    return (
      <div key={row.id} className="group flex items-center gap-1 pr-2">
        <Link
          href={`${leadsHref}?view=${encodeURIComponent(row.id)}`}
          title={row.name}
          className={`min-w-0 flex-1 truncate rounded-lg py-1.5 pl-2 text-[13px] leading-tight sm:text-sm ${
            on
              ? 'bg-white/20 font-semibold text-white'
              : 'font-medium text-white/85 hover:bg-white/10 hover:text-white'
          }`}
        >
          {row.name}
        </Link>
        {row.owner_id === me ? (
          <button
            type="button"
            className="hidden flex-shrink-0 rounded p-1 text-white/60 hover:bg-white/10 hover:text-white group-hover:inline-flex"
            title="Delete"
            onClick={(e) => {
              e.preventDefault();
              void remove(row.id);
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <div className={`${collapsed ? 'lg:px-0' : ''}`}>
      <div
        className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-medium transition-all duration-200 sm:gap-2.5 sm:px-3 sm:py-2 sm:text-[15px] ${
          childOn ? 'bg-white/15 font-semibold text-white' : 'text-white hover:bg-blue-500/30'
        } ${collapsed ? 'lg:justify-center lg:px-0' : ''}`}
        title={collapsed ? 'Filters' : undefined}
      >
        <span className="flex-shrink-0">
          <SlidersHorizontal className="h-5 w-5" />
        </span>
        <span className={`${collapsed ? 'lg:hidden' : ''} min-w-0 leading-snug`}>Filters</span>
      </div>
      {!collapsed ? (
        <div className="space-y-0.5 pb-0.5 pl-11 sm:pl-11">
          {visible.map(renderRow)}
          {hiddenCount > 0 ? (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              title={`${hiddenCount} aur filters`}
              className="flex w-full items-center gap-2 rounded-md py-1.5 pl-2 text-[13px] font-semibold text-white/80 hover:bg-white/10 hover:text-white"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-full border border-white/35 bg-white/10">
                <Plus className="h-3.5 w-3.5" />
              </span>
              <span>{hiddenCount} more</span>
            </button>
          ) : showAll && views.length > DIRECT_MAX ? (
            <button
              type="button"
              onClick={() => setShowAll(false)}
              className="py-1 pl-2 text-left text-[12px] font-medium text-white/60 hover:text-white/90"
            >
              Show less
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}