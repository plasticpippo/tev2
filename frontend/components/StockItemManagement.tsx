import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
// Fix: Import the 'Product' type to resolve type errors in prop definitions.
import type { StockItem, PurchasingUnit, Product } from '@shared/types';
import * as inventoryApi from '../services/inventoryService';
import { parseDecimalInput } from '../utils/money';
import { VKeyboardInput } from './VKeyboardInput';
import ConfirmationModal from './ConfirmationModal';
import { FormModal } from './ui/FormModal';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { DataTable, type Column } from './ui/DataTable';
import { FilterBar, FilterBarInput, FilterBarSelect } from './ui/FilterBar';
import { v4 as uuidv4 } from 'uuid';

interface StockItemModalProps {
  item?: StockItem;
  onClose: () => void;
  onSave: () => void;
  products: Product[];
}

const StockItemModal: React.FC<StockItemModalProps> = ({ item, onClose, onSave, products: _products }) => {
  const { t } = useTranslation('admin');
  const [name, setName] = useState(item?.name || '');
  const [type, setType] = useState<'Ingredient' | 'Sellable Good'>(item?.type || 'Sellable Good');
  const [baseUnit, setBaseUnit] = useState(item?.baseUnit || 'pcs');
  const [quantity, setQuantity] = useState(item?.quantity || 0);
  const [purchasingUnits, setPurchasingUnits] = useState<PurchasingUnit[]>(item?.purchasingUnits || []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState(false);

  const handleAddPurchasingUnit = () => {
    setPurchasingUnits([...purchasingUnits, { id: uuidv4(), name: '', multiplier: 1 }]);
  };

  const handleUpdatePurchasingUnit = (index: number, field: keyof PurchasingUnit, value: string | number) => {
    const newUnits = [...purchasingUnits];
    if (typeof newUnits[index][field] === 'number') {
        newUnits[index] = { ...newUnits[index], [field]: Number(value) };
    } else {
        newUnits[index] = { ...newUnits[index], [field]: value };
    }
    setPurchasingUnits(newUnits);
  };
  
  const handleRemovePurchasingUnit = (index: number) => {
    setPurchasingUnits(purchasingUnits.filter((_, i) => i !== index));
  };

  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};
    
    if (!name.trim()) {
      newErrors.name = t('stockItems.validation.nameRequired');
    } else if (name.length > 255) {
      newErrors.name = t('stockItems.validation.nameMaxLength');
    }
    
    if (!baseUnit.trim()) {
      newErrors.baseUnit = t('stockItems.validation.baseUnitRequired');
    } else if (baseUnit.length > 50) {
      newErrors.baseUnit = t('stockItems.validation.baseUnitMaxLength');
    }
    
    if (Number.isNaN(quantity) || quantity < 0) {
      newErrors.quantity = t('stockItems.validation.quantityMin');
    }
    
    // Validate purchasing units
    for (let i = 0; i < purchasingUnits.length; i++) {
      const unit = purchasingUnits[i];
      if (unit.name && unit.name.length > 50) {
        newErrors[`purchasingUnit-${i}-name`] = t('stockItems.validation.unitNameMaxLength');
      }
      if (unit.name && (Number.isNaN(unit.multiplier) || unit.multiplier <= 0)) {
        newErrors[`purchasingUnit-${i}-multiplier`] = t('stockItems.validation.multiplierMin');
      }
    }
    
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!validateForm()) {
      return;
    }

    setIsSaving(true);
    try {
      const itemData = {
          id: item?.id,
          name,
          type,
          baseUnit,
          quantity: item?.id ? item.quantity : quantity,
          purchasingUnits: purchasingUnits.filter(pu => pu.name && pu.name.trim() && pu.multiplier > 0)
      };
      await inventoryApi.saveStockItem(itemData);
      onSave();
    } catch (error) {
      console.error('Error saving stock item:', error);
      alert(error instanceof Error ? error.message : t('stockItems.failedToSave'));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <FormModal
      title={item ? t('stockItems.editStockItem') : t('stockItems.addStockItem')}
      onSubmit={handleSubmit}
      onClose={onClose}
      submitting={isSaving}
      maxWidth="lg"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={isSaving} className="bg-slate-600 hover:bg-slate-500 text-white font-bold py-2 px-4 min-h-11 rounded-md disabled:opacity-50 disabled:cursor-not-allowed">{t('stockItems.cancel')}</button>
          <button type="submit" disabled={isSaving} className={`bg-amber-600 hover:bg-amber-500 text-white font-bold py-2 px-4 min-h-11 rounded-md ${isSaving ? 'opacity-75 cursor-not-allowed' : ''}`}>
            {isSaving ? (
              <span className="flex items-center">
                <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                {t('stockItems.saving')}
              </span>
            ) : t('stockItems.save')}
          </button>
        </div>
      }
    >
      <FormField label={t('stockItems.itemName')} htmlFor="stock-item-name" error={errors.name}>
        <VKeyboardInput
          id="stock-item-name"
          k-type="full"
          type="text"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (errors.name) setErrors(prev => {
              const { name: _, ...rest } = prev;
              return rest;
            });
          }}
          className={`w-full p-3 bg-slate-800 border rounded-md ${errors.name ? 'border-red-500' : 'border-slate-700'}`}
          required
          autoFocus
        />
      </FormField>
      <div className="grid grid-cols-2 gap-4">
        <FormField label={t('stockItems.type')} htmlFor="stock-item-type">
          <select id="stock-item-type" value={type} onChange={e => setType(e.target.value as any)} className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md">
              <option value="Sellable Good">{t('stockItems.types.sellableGood')}</option>
              <option value="Ingredient">{t('stockItems.types.ingredient')}</option>
          </select>
        </FormField>
        <FormField label={t('stockItems.baseTrackingUnit')} htmlFor="stock-item-base-unit" error={errors.baseUnit}>
          <VKeyboardInput
            id="stock-item-base-unit"
            k-type="full"
            type="text"
            value={baseUnit}
            onChange={(e) => {
              setBaseUnit(e.target.value);
              if (errors.baseUnit) setErrors(prev => {
                const { baseUnit: _, ...rest } = prev;
                return rest;
              });
            }}
            placeholder={t('stockItems.unitPlaceholder')}
            className={`w-full p-3 bg-slate-800 border rounded-md ${errors.baseUnit ? 'border-red-500' : 'border-slate-700'}`}
            required
          />
        </FormField>
      </div>
      {!item && (
        <FormField label={t('stockItems.initialQuantity')} htmlFor="stock-item-quantity" error={errors.quantity}>
          <VKeyboardInput
            id="stock-item-quantity"
            k-type="numeric"
            type="number"
            value={Number.isNaN(quantity) || quantity === 0 ? '' : quantity}
            onChange={e => {
              const value = parseDecimalInput(e.target.value);
              setQuantity(value);
              if (errors.quantity) setErrors(prev => {
                const { quantity: _, ...rest } = prev;
                return rest;
              });
            }}
            className={`w-full p-3 bg-slate-800 border rounded-md ${errors.quantity ? 'border-red-500' : 'border-slate-700'}`}
            required
          />
        </FormField>
      )}
          
          <div className="border-t border-slate-700 pt-4">
              <h4 className="text-lg font-semibold text-slate-300 mb-2">{t('stockItems.purchasingUnits')}</h4>
              <p className="text-xs text-slate-500 mb-3">{t('stockItems.purchasingUnitsDescription')}</p>
              <div className="space-y-2">
                  {purchasingUnits.map((unit, index) => (
                       <div key={unit.id} className="flex items-center gap-2 p-2 bg-slate-800 rounded-md">
                           <VKeyboardInput
                             k-type="full"
                             type="text"
                             value={unit.name}
                             onChange={e => {
                               handleUpdatePurchasingUnit(index, 'name', e.target.value);
                               // Clear any error for this specific unit if there was one
                               if (errors[`purchasingUnit-${index}-name`] || errors[`purchasingUnit-${index}-multiplier`]) setErrors(prev => {
                                 const {[`purchasingUnit-${index}-name`]: _, [`purchasingUnit-${index}-multiplier`]: __, ...rest} = prev;
                                 return rest;
                               });
                             }}
                             maxLength={50}
                             placeholder={t('stockItems.unitNamePlaceholder')}
                             className={`flex-grow p-2 bg-slate-700 border rounded-md text-sm ${errors[`purchasingUnit-${index}-name`] || errors[`purchasingUnit-${index}-multiplier`] ? 'border-red-500' : 'border-slate-600'}`}
                           />
                           <span className="text-slate-400">=</span>
                           <VKeyboardInput
                             k-type="numeric"
                             type="number"
                             value={Number.isNaN(unit.multiplier) ? '' : unit.multiplier}
                             onChange={e => {
                               const value = parseDecimalInput(e.target.value);
                               handleUpdatePurchasingUnit(index, 'multiplier', value);
                               // Clear any error for this specific unit if there was one
                               if (errors[`purchasingUnit-${index}-name`] || errors[`purchasingUnit-${index}-multiplier`]) setErrors(prev => {
                                 const {[`purchasingUnit-${index}-name`]: _, [`purchasingUnit-${index}-multiplier`]: __, ...rest} = prev;
                                 return rest;
                               });
                             }}
                             placeholder={t('stockItems.multiplierPlaceholder')}
                             className={`w-24 p-2 bg-slate-700 border rounded-md text-sm ${errors[`purchasingUnit-${index}-name`] || errors[`purchasingUnit-${index}-multiplier`] ? 'border-red-500' : 'border-slate-600'}`}
                           />
                           <span className="text-slate-400 text-sm">{baseUnit}</span>
                           <button type="button" onClick={() => handleRemovePurchasingUnit(index)} className="text-red-500 hover:text-red-400 font-bold px-2">&times;</button>
                           {(errors[`purchasingUnit-${index}-name`] || errors[`purchasingUnit-${index}-multiplier`]) && <p className="text-red-500 text-xs mt-1 col-span-2">{errors[`purchasingUnit-${index}-name`] || errors[`purchasingUnit-${index}-multiplier`]}</p>}
                       </div>
                   ))}
              </div>
              <button type="button" onClick={handleAddPurchasingUnit} className="mt-3 w-full min-h-11 bg-sky-700 hover:bg-sky-600 text-white font-bold py-2 rounded-md text-sm">{t('stockItems.addPurchasingUnit')}</button>
          </div>
    </FormModal>
  );
};


interface StockItemManagementProps {
    stockItems: StockItem[];
    products: Product[];
    onDataUpdate: () => void;
}

export const StockItemManagement: React.FC<StockItemManagementProps> = ({ stockItems, products, onDataUpdate }) => {
  const { t } = useTranslation('admin');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<StockItem | undefined>(undefined);
  const [deletingItem, setDeletingItem] = useState<StockItem | null>(null);
  const [deleteError, setDeleteError] = useState<string>('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'Ingredient' | 'Sellable Good'>('all');
  const [filteredItems, setFilteredItems] = useState<StockItem[]>([]);
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Filter stock items based on search query + type filter
  useEffect(() => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }

    searchTimeoutRef.current = setTimeout(() => {
      const query = searchQuery.toLowerCase().trim();
      const filtered = stockItems.filter(item =>
        (typeFilter === 'all' || item.type === typeFilter) &&
        (!query ||
          item.name.toLowerCase().includes(query) ||
          item.type.toLowerCase().includes(query) ||
          item.baseUnit.toLowerCase().includes(query))
      );
      setFilteredItems(filtered);
    }, 300);

    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
    };
  }, [searchQuery, typeFilter, stockItems]);

  // Reset filtered items when stockItems changes
  useEffect(() => {
    setFilteredItems(stockItems);
  }, [stockItems]);

    const handleSave = () => {
        setIsModalOpen(false);
        setEditingItem(undefined);
        onDataUpdate();
    };

    const handleDeleteClick = (item: StockItem) => {
        setDeleteError('');
        setDeletingItem(item);
    };

    const confirmDelete = async () => {
        if (deletingItem) {
            setIsDeleting(true);
            try {
                const result = await inventoryApi.deleteStockItem(deletingItem.id);
                if (result.success) {
                    setDeletingItem(null);
                    onDataUpdate();
                } else {
                    setDeleteError(result.message || t('stockItems.unknownError'));
                }
            } finally {
                setIsDeleting(false);
            }
        }
    };

  const columns: Column<StockItem>[] = [
    {
      key: 'name',
      header: t('stockItems.itemName'),
      mobileLabel: t('stockItems.itemName'),
      render: (item) => <span className="font-semibold">{item.name}</span>,
    },
    {
      key: 'type',
      header: t('stockItems.type'),
      mobileLabel: t('stockItems.type'),
      render: (item) => <span className="text-slate-400">{item.type === 'Ingredient' ? t('stockItems.types.ingredient') : t('stockItems.types.sellableGood')}</span>,
    },
    {
      key: 'unit',
      header: t('stockItems.baseTrackingUnit'),
      hideOnMobile: true,
      render: (item) => (
        <span className="text-slate-400">{t('stockItems.trackedIn', { unit: item.baseUnit })}</span>
      ),
    },
    {
      key: 'quantity',
      header: t('stockItems.currentStock'),
      mobileLabel: t('stockItems.currentStock'),
      render: (item) => (
        <span className="text-lg font-bold text-amber-400">
          {t('stockItems.inStockValue', { quantity: item.quantity, unit: item.baseUnit })}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (item) => (
        <div className="flex items-center gap-2 justify-end">
          <button
            onClick={() => { setEditingItem(item); setIsModalOpen(true); }}
            className="bg-sky-600 hover:bg-sky-500 text-white font-bold py-1 px-3 text-sm rounded-md"
          >
            {t('stockItems.edit')}
          </button>
          <button
            onClick={() => handleDeleteClick(item)}
            disabled={isDeleting}
            className={`font-bold py-1 px-3 text-sm rounded-md ${
              isDeleting
                ? 'bg-gray-500 cursor-not-allowed'
                : 'bg-red-700 hover:bg-red-600 text-white'
            }`}
          >
            {isDeleting ? (
              <span className="flex items-center">
                <svg className="animate-spin -ml-1 mr-1 h-3 w-3 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                {t('stockItems.deleting')}
              </span>
            ) : t('stockItems.delete')}
          </button>
        </div>
      ),
    },
  ];

return (
    <div className="h-full flex flex-col">
      <div className="flex-shrink-0">
        <PageHeader
          title={t('stockItems.stockItems')}
          actions={
            <button
              onClick={() => { setEditingItem(undefined); setIsModalOpen(true); }}
              className="bg-amber-600 hover:bg-amber-500 text-white font-bold py-2 px-4 min-h-11 rounded-md"
            >
              {t('stockItems.addStockItem')}
            </button>
          }
        />
      </div>
      
      {/* Search + type filter */}
      <div className="flex-shrink-0 mb-4">
        <FilterBar
          chips={typeFilter !== 'all' ? [{ label: `${t('filterBar.stockItemType')}: ${t(typeFilter === 'Ingredient' ? 'stockItems.types.ingredient' : 'stockItems.types.sellableGood')}`, onRemove: () => setTypeFilter('all') }] : []}
          onClearAll={typeFilter !== 'all' ? () => setTypeFilter('all') : undefined}
        >
          <FilterBarInput
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder={t('stockItems.searchPlaceholder')}
            ariaLabel={t('stockItems.searchPlaceholder')}
          />
          <FilterBarSelect
            value={typeFilter}
            onChange={v => setTypeFilter(v as 'all' | 'Ingredient' | 'Sellable Good')}
            options={[
              { value: 'all', label: t('filterBar.stockItemType') },
              { value: 'Ingredient', label: t('stockItems.types.ingredient') },
              { value: 'Sellable Good', label: t('stockItems.types.sellableGood') },
            ]}
            ariaLabel={t('filterBar.stockItemType')}
          />
        </FilterBar>
        {searchQuery.trim() && (
          <p className="text-sm text-slate-400 mt-2">
            {t('stockItems.searchResults', { count: filteredItems.length })}
          </p>
        )}
      </div>
      
      <div className="flex-grow overflow-y-auto pr-2">
        <DataTable
          columns={columns}
          rows={filteredItems}
          rowKey={(item) => item.id}
          emptyMessage={searchQuery.trim() ? t('stockItems.noSearchResults') : t('stockItems.noStockItems')}
        />
      </div>
            {isModalOpen && (
                <StockItemModal
                    item={editingItem}
                    onClose={() => { setIsModalOpen(false); setEditingItem(undefined); }}
                    onSave={handleSave}
                    products={products}
                />
            )}
            <ConfirmationModal
                show={!!deletingItem}
                title={t('stockItems.confirmDeleteTitle')}
                message={deleteError || t('stockItems.confirmDeleteMessage', { name: deletingItem?.name })}
                onConfirm={deleteError ? () => { setDeletingItem(null); setDeleteError(''); } : confirmDelete}
                onCancel={() => { setDeletingItem(null); setDeleteError(''); }}
                confirmText={isDeleting ? t('stockItems.deleting') : (deleteError ? t('stockItems.ok') : t('stockItems.confirm'))}
                disabled={isDeleting}
            />
        </div>
    );
};