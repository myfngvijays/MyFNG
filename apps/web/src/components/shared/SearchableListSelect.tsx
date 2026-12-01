'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';

export type SearchableListOption = {
  value: string;
  label: string;
  disabled?: boolean;
  searchText?: string;
};

type SearchableListSelectProps = {
  value: string;
  onChange: (value: string) => void;
  options: SearchableListOption[];
  placeholder?: string;
  emptyOptionLabel?: string;
  className?: string;
  buttonClassName?: string;
  disabled?: boolean;
  listMaxHeight?: string;
  searchPlaceholder?: string;
};

export default function SearchableListSelect({
  value,
  onChange,
  options,
  placeholder = 'Choose…',
  emptyOptionLabel,
  className = '',
  buttonClassName = '',
  disabled = false,
  listMaxHeight = 'max-h-52',
  searchPlaceholder = 'Search…',
}: SearchableListSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const selected = options.find((item) => item.value === value);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((item) => {
      const hay = (item.searchText || `${item.label} ${item.value}`).toLowerCase();
      return hay.includes(q);
    });
  }, [options, query]);

  function pick(next: string) {
    onChange(next);
    setOpen(false);
    setQuery('');
  }

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        className={`flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left text-xs text-slate-900 outline-none focus:border-violet-400 disabled:opacity-50 ${buttonClassName}`}
      >
        <span className={`truncate ${selected ? '' : 'text-slate-500'}`}>{selected?.label || placeholder}</span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open ? (
        <div className="absolute z-[80] mt-1 w-full min-w-[min(100%,280px)] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
          <div className="border-b border-slate-100 p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={searchPlaceholder}
                className="w-full rounded-md border border-slate-200 py-1.5 pl-7 pr-2 text-xs outline-none focus:border-violet-400"
                autoFocus
              />
            </div>
          </div>
          <ul className={`${listMaxHeight} overflow-y-auto py-1`}>
            {emptyOptionLabel ? (
              <li>
                <button
                  type="button"
                  className={`block w-full px-3 py-2 text-left text-xs hover:bg-slate-50 ${value === '' ? 'bg-violet-50 font-medium text-violet-800' : 'text-slate-600'}`}
                  onClick={() => pick('')}
                >
                  {emptyOptionLabel}
                </button>
              </li>
            ) : null}
            {filtered.map((item) => (
              <li key={`${item.value}-${item.label}`}>
                <button
                  type="button"
                  disabled={item.disabled}
                  className={`block w-full px-3 py-2 text-left text-xs hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 ${
                    item.value === value ? 'bg-violet-50 font-medium text-violet-900' : 'text-slate-800'
                  }`}
                  onClick={() => pick(item.value)}
                >
                  {item.label}
                </button>
              </li>
            ))}
            {!filtered.length ? <li className="px-3 py-2 text-xs text-slate-500">No match</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}