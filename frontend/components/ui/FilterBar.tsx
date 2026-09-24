import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Generic one-row filter bar (auto-apply: no Search/Apply buttons).
 * Renders a single flex-wrap row; optionally shows removable active-filter chips.
 */
export const FilterBar: React.FC<{
  children: React.ReactNode;
  chips?: { label: string; onRemove: () => void }[];
  onClearAll?: () => void;
}> = ({ children, chips, onClearAll }) => (
  <div className="flex flex-wrap gap-2 items-center py-2">
    {children}
    {chips && chips.length > 0 && <FilterChips chips={chips} onClearAll={onClearAll} />}
  </div>
);

const inputClass =
  'h-9 bg-slate-900 border border-slate-700 rounded-md text-sm text-slate-200 ' +
  'placeholder:text-slate-500 focus:border-amber-600 focus:outline-none';

/** Search input with magnifier icon and built-in debounce (default 300ms). */
export const FilterBarInput: React.FC<{
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  debounceMs?: number;
  className?: string;
}> = ({ value, onChange, placeholder, ariaLabel, debounceMs = 300, className = '' }) => {
  const [local, setLocal] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Re-sync when the parent clears/resets the filter externally.
  useEffect(() => { setLocal(value); }, [value]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <div className={`relative ${className}`}>
      <svg
        className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 pointer-events-none"
        fill="none" stroke="currentColor" viewBox="0 0 24 24"
      >
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
      </svg>
      <input
        type="text"
        value={local}
        aria-label={ariaLabel}
        placeholder={placeholder}
        onChange={(e) => {
          const v = e.target.value;
          setLocal(v);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => onChange(v), debounceMs);
        }}
        className={`${inputClass} pl-8 pr-2 w-52`}
      />
    </div>
  );
};

/** Compact select — no visible label; pass ariaLabel/title instead. */
export const FilterBarSelect: React.FC<{
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  ariaLabel?: string;
  title?: string;
  className?: string;
}> = ({ value, onChange, options, ariaLabel, title, className = '' }) => (
  <select
    value={value}
    aria-label={ariaLabel}
    title={title ?? ariaLabel}
    onChange={(e) => onChange(e.target.value)}
    className={`${inputClass} px-2.5 ${className}`}
  >
    {options.map((o) => (
      <option key={o.value} value={o.value}>{o.label}</option>
    ))}
  </select>
);

/** Native date input (`<input type="date">` — no picker lib). */
export const FilterBarDate: React.FC<{
  value: string;
  onChange: (v: string) => void;
  min?: string;
  max?: string;
  ariaLabel?: string;
  className?: string;
}> = ({ value, onChange, min, max, ariaLabel, className = '' }) => (
  <input
    type="date"
    value={value}
    min={min}
    max={max}
    aria-label={ariaLabel}
    title={ariaLabel}
    onChange={(e) => onChange(e.target.value)}
    className={`${inputClass} px-2.5 ${className}`}
  />
);

/** 'More filters' button + absolute popover. Closes on outside click via a fixed overlay. */
export const FilterBarPopover: React.FC<{
  children: React.ReactNode;
  label?: string;
  activeCount?: number;
}> = ({ children, label, activeCount = 0 }) => {
  const { t } = useTranslation('admin');
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="h-9 px-3 bg-slate-700 hover:bg-slate-600 rounded-md text-sm text-slate-200 flex items-center gap-1.5"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707L14 14.414V19a1 1 0 01-1 1h-2a1 1 0 01-1-1v-4.586L3.293 7.293A1 1 0 013 6.586V4z" />
        </svg>
        {label ?? t('filterBar.moreFilters')}
        {activeCount > 0 && (
          <span className="px-1.5 min-w-[1.25rem] rounded-full bg-amber-600 text-white text-xs font-medium text-center">
            {activeCount}
          </span>
        )}
      </button>
      {open && (
        <>
          {/* invisible click-catcher */}
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-40 mt-2 w-72 bg-slate-800 border border-slate-700 rounded-md shadow-xl p-3 flex flex-col gap-3">
            {children}
          </div>
        </>
      )}
    </div>
  );
};

/** Removable chips for active filters + clear-all link. */
export const FilterChips: React.FC<{
  chips: { label: string; onRemove: () => void }[];
  onClearAll?: () => void;
}> = ({ chips, onClearAll }) => {
  const { t } = useTranslation('admin');
  if (chips.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1.5 items-center">
      {chips.map((chip, i) => (
        <span
          key={i}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-700 text-slate-200 text-xs"
        >
          <span className="max-w-[180px] truncate">{chip.label}</span>
          <button
            type="button"
            onClick={chip.onRemove}
            className="text-slate-400 hover:text-white"
            aria-label={t('filterBar.removeFilter', { filter: chip.label })}
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </span>
      ))}
      {onClearAll && (
        <button
          type="button"
          onClick={onClearAll}
          className="text-xs text-amber-400 hover:text-amber-300 underline underline-offset-2"
        >
          {t('filterBar.clearAll')}
        </button>
      )}
    </div>
  );
};
