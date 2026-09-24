import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Category, Product } from '@shared/types';
import { FilterBar, FilterBarSelect, FilterBarDate, FilterBarPopover } from '../ui/FilterBar';

interface AdvancedFilterProps {
  categories: Category[];
  products: Product[];
  onFilterChange: (filters: any) => void;
  initialFilters?: any;
  showTimeFilters?: boolean;
}

/** Time input with built-in debounce (native time inputs fire change per typed segment). */
const DebouncedTimeInput: React.FC<{
  value: string;
  onChange: (v: string) => void;
  ariaLabel?: string;
  debounceMs?: number;
}> = ({ value, onChange, ariaLabel, debounceMs = 300 }) => {
  const [local, setLocal] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { setLocal(value); }, [value]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <input
      type="time"
      value={local}
      aria-label={ariaLabel}
      onChange={(e) => {
        const v = e.target.value;
        setLocal(v);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => onChange(v), debounceMs);
      }}
      className="w-full h-9 bg-slate-900 border border-slate-700 rounded-md text-sm text-slate-200 px-2.5 focus:border-amber-600 focus:outline-none"
    />
  );
};

export const AdvancedFilter: React.FC<AdvancedFilterProps> = ({
  categories,
  products,
  onFilterChange,
  initialFilters = {},
  showTimeFilters = false
}) => {
  const { t } = useTranslation('admin');
  const [startDate, setStartDate] = useState<string>(initialFilters.startDate || '');
  const [endDate, setEndDate] = useState<string>(initialFilters.endDate || '');
  const [startTime, setStartTime] = useState<string>(initialFilters.startTime || '');
  const [endTime, setEndTime] = useState<string>(initialFilters.endTime || '');
  const [selectedProductId, setSelectedProductId] = useState<number | ''>(initialFilters.productId || '');
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | ''>(initialFilters.categoryId || '');
  const [sortBy, setSortBy] = useState<'revenue' | 'quantity' | 'name'>(initialFilters.sortBy || 'revenue');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(initialFilters.sortOrder || 'desc');

  // Clear time values when the corresponding date is cleared.
  useEffect(() => {
    if (!startDate && startTime) setStartTime('');
    if (!endDate && endTime) setEndTime('');
  }, [startDate, endDate, startTime, endTime]);

  useEffect(() => {
    onFilterChange({
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      startTime: (startTime && startDate) ? `${startDate}T${startTime}` : undefined,
      endTime: (endTime && endDate) ? `${endDate}T${endTime}` : undefined,
      productId: selectedProductId || undefined,
      categoryId: selectedCategoryId || undefined,
      sortBy,
      sortOrder
    });
  }, [startDate, endDate, startTime, endTime, selectedProductId, selectedCategoryId, sortBy, sortOrder]);

  const clearAll = () => {
    setStartDate('');
    setEndDate('');
    setStartTime('');
    setEndTime('');
    setSelectedProductId('');
    setSelectedCategoryId('');
    setSortBy('revenue');
    setSortOrder('desc');
  };

  const categoryName = categories.find(c => c.id === selectedCategoryId)?.name;
  const productName = products.find(p => p.id === selectedProductId)?.name;
  const chips = [
    startDate && { label: `${t('analytics.startDate')}: ${startDate}`, onRemove: () => setStartDate('') },
    endDate && { label: `${t('analytics.endDate')}: ${endDate}`, onRemove: () => setEndDate('') },
    selectedCategoryId && categoryName && { label: `${t('analytics.category')}: ${categoryName}`, onRemove: () => setSelectedCategoryId('') },
    selectedProductId && productName && { label: `${t('analytics.product')}: ${productName}`, onRemove: () => setSelectedProductId('') },
    sortBy !== 'revenue' && { label: `${t('analytics.sortBy')}: ${t(`analytics.${sortBy}`)}`, onRemove: () => setSortBy('revenue') },
    sortOrder !== 'desc' && { label: t(`analytics.${sortOrder}`), onRemove: () => setSortOrder('desc') },
  ].filter(Boolean) as { label: string; onRemove: () => void }[];

  const timeActive = (startTime ? 1 : 0) + (endTime ? 1 : 0);

  return (
    <FilterBar chips={chips} onClearAll={clearAll}>
      <FilterBarDate value={startDate} onChange={setStartDate} max={endDate || undefined} ariaLabel={t('analytics.startDate')} />
      <FilterBarDate value={endDate} onChange={setEndDate} min={startDate || undefined} ariaLabel={t('analytics.endDate')} />
      <FilterBarSelect
        value={String(selectedCategoryId)}
        onChange={(v) => setSelectedCategoryId(v ? Number(v) : '')}
        options={[
          { value: '', label: t('analytics.allCategories') },
          ...categories.map(c => ({ value: String(c.id), label: c.name })),
        ]}
        ariaLabel={t('analytics.category')}
      />
      <FilterBarSelect
        value={String(selectedProductId)}
        onChange={(v) => setSelectedProductId(v ? Number(v) : '')}
        options={[
          { value: '', label: t('analytics.allProducts') },
          ...products.map(p => ({ value: String(p.id), label: p.name })),
        ]}
        ariaLabel={t('analytics.product')}
      />
      <FilterBarSelect
        value={sortBy}
        onChange={(v) => setSortBy(v as 'revenue' | 'quantity' | 'name')}
        options={[
          { value: 'revenue', label: `${t('analytics.sortBy')}: ${t('analytics.revenue')}` },
          { value: 'quantity', label: `${t('analytics.sortBy')}: ${t('analytics.quantity')}` },
          { value: 'name', label: `${t('analytics.sortBy')}: ${t('analytics.name')}` },
        ]}
        ariaLabel={t('analytics.sortBy')}
      />
      <FilterBarSelect
        value={sortOrder}
        onChange={(v) => setSortOrder(v as 'asc' | 'desc')}
        options={[
          { value: 'asc', label: t('analytics.ascending') },
          { value: 'desc', label: t('analytics.descending') },
        ]}
        ariaLabel={t('analytics.order')}
      />
      {(showTimeFilters || startTime || endTime) && (
        <FilterBarPopover activeCount={timeActive}>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">{t('analytics.startTime')}</label>
            <DebouncedTimeInput value={startTime} onChange={setStartTime} ariaLabel={t('analytics.startTime')} />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">{t('analytics.endTime')}</label>
            <DebouncedTimeInput value={endTime} onChange={setEndTime} ariaLabel={t('analytics.endTime')} />
          </div>
        </FilterBarPopover>
      )}
    </FilterBar>
  );
};
