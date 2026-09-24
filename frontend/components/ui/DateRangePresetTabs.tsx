import React from 'react';

export interface DateRangePresetOption {
  key: string;
  label: string;
}

/** Shared preset toggle group (today/yesterday/7days/30days/custom). Amber = selected. */
export const DateRangePresetTabs: React.FC<{
  presets: DateRangePresetOption[];
  value: string;
  onChange: (key: string) => void;
}> = ({ presets, value, onChange }) => (
  <div role="group" className="flex flex-wrap gap-1.5 items-center">
    {presets.map((p) => (
      <button
        key={p.key}
        type="button"
        onClick={() => onChange(p.key)}
        aria-pressed={value === p.key}
        data-testid={`date-range-${p.key}`}
        className={`h-9 px-3 text-sm rounded-md transition ${
          value === p.key
            ? 'bg-amber-600 text-white'
            : 'bg-slate-700 hover:bg-slate-600 text-slate-200'
        }`}
      >
        {p.label}
      </button>
    ))}
  </div>
);
