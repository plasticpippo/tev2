import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { Category, StockItem } from '../../../shared/types';
import { FilterBar, FilterBarSelect, FilterBarDate } from '../ui/FilterBar';

interface FilterProps {
  categories: Category[];
  stockItems: StockItem[];
  onFilterChange: (filters: {
    startDate?: string;
    endDate?: string;
    categoryId?: number;
    stockItemType?: string;
  }) => void;
}

export const ItemisedConsumptionFilter: React.FC<FilterProps> = ({
  categories,
  stockItems,
  onFilterChange
}) => {
  const { t } = useTranslation('admin');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedStockItemType, setSelectedStockItemType] = useState<string>('all');

  // Extract unique stock item types
  const stockItemTypes = [...new Set(stockItems.map(item => item.type))];

  // bug 019: a date input hands React only its value string — partial/garbage
  // entries arrive as '' (validity.valid=false) and an over-long year like
  // '61231-02-02' arrives as-is, so both are blocked here before any request.
  const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
  const rangeInvalid =
    (startDate !== '' && !DATE_REGEX.test(startDate)) ||
    (endDate !== '' && !DATE_REGEX.test(endDate)) ||
    (DATE_REGEX.test(startDate) && DATE_REGEX.test(endDate) && startDate > endDate);

  // Auto-apply filters whenever any value changes (blocked while invalid)
  useEffect(() => {
    if (rangeInvalid) return;
    const filters: {
      startDate?: string;
      endDate?: string;
      categoryId?: number;
      stockItemType?: string;
    } = {};

    if (startDate) filters.startDate = startDate;
    if (endDate) filters.endDate = endDate;
    if (selectedCategory !== 'all') filters.categoryId = parseInt(selectedCategory);
    if (selectedStockItemType !== 'all') filters.stockItemType = selectedStockItemType;

    onFilterChange(filters);
  }, [startDate, endDate, selectedCategory, selectedStockItemType, rangeInvalid]);

  const handleResetFilters = () => {
    setStartDate('');
    setEndDate('');
    setSelectedCategory('all');
    setSelectedStockItemType('all');
  };

  const categoryName = categories.find(c => c.id.toString() === selectedCategory)?.name;
  // DB enum values ('Ingredient'/'Sellable Good') shown as translated labels
  const typeLabel = (type: string): string => type === 'Ingredient' ? t('stockItems.types.ingredient') : t('stockItems.types.sellableGood');
  const chips = [
    ...(startDate ? [{ label: `${t('filterBar.dateFrom')}: ${startDate}`, onRemove: () => setStartDate('') }] : []),
    ...(endDate ? [{ label: `${t('filterBar.dateTo')}: ${endDate}`, onRemove: () => setEndDate('') }] : []),
    ...(selectedCategory !== 'all' ? [{ label: `${t('filterBar.category')}: ${categoryName}`, onRemove: () => setSelectedCategory('all') }] : []),
    ...(selectedStockItemType !== 'all' ? [{ label: `${t('filterBar.stockItemType')}: ${typeLabel(selectedStockItemType)}`, onRemove: () => setSelectedStockItemType('all') }] : []),
  ];

  return (
    <div className="mb-6">
      <FilterBar chips={chips} onClearAll={handleResetFilters}>
        <FilterBarDate value={startDate} onChange={setStartDate} max={endDate || undefined} ariaLabel={t('filterBar.dateFrom')} />
        <FilterBarDate value={endDate} onChange={setEndDate} min={startDate || undefined} ariaLabel={t('filterBar.dateTo')} />
        <FilterBarSelect
          value={selectedCategory}
          onChange={setSelectedCategory}
          options={[
            { value: 'all', label: t('itemisedConsumption.allCategories') },
            ...categories.map(c => ({ value: c.id.toString(), label: c.name })),
          ]}
          ariaLabel={t('filterBar.category')}
        />
        <FilterBarSelect
          value={selectedStockItemType}
          onChange={setSelectedStockItemType}
          options={[
            { value: 'all', label: t('itemisedConsumption.allTypes') },
            ...stockItemTypes.map(type => ({ value: type, label: typeLabel(type) })),
          ]}
          ariaLabel={t('filterBar.stockItemType')}
        />
      </FilterBar>
      {rangeInvalid && (
        <p className="mt-1 text-sm text-red-400" role="alert">
          {t('itemisedConsumption.invalidRange')}
        </p>
      )}
    </div>
  );
};
