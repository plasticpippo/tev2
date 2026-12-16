import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { StockItem, StockAdjustment, User, Category, Product } from '@shared/types';
import * as inventoryApi from '../services/inventoryService';
import { parseDecimalInput } from '../utils/money';
import { StockAdjustmentHistory } from './StockAdjustmentHistory';
import { VKeyboardInput } from './VKeyboardInput';
import { FormModal } from './ui/FormModal';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { FilterBar, FilterBarInput, FilterBarSelect } from './ui/FilterBar';

interface AdjustmentModalProps {
    stockItems: StockItem[];
    currentUser: User;
    onClose: () => void;
    onSave: () => void;
    preselectedItemId?: string;
}

const AdjustmentModal: React.FC<AdjustmentModalProps> = ({ stockItems, currentUser, onClose, onSave, preselectedItemId }) => {
    // Labels come from common.json; declaring validation/errors makes
    // t('validation:…') / t('errors:…') resolve instead of echoing the key.
    const { t } = useTranslation(['common', 'validation', 'errors']);
    const [stockItemId, setStockItemId] = useState<string | ''>(preselectedItemId || '');
    const [quantity, setQuantity] = useState<number | ''>('');
    const [selectedUnitId, setSelectedUnitId] = useState<string>('base');
    const [reason, setReason] = useState('');
    const [error, setError] = useState('');
    
    const selectedItem = useMemo(() => stockItems.find(si => si.id === stockItemId), [stockItems, stockItemId]);
    const availableUnits = useMemo(() => {
        if (!selectedItem) return [];
        return [{ id: 'base', name: selectedItem.baseUnit, multiplier: 1 }, ...selectedItem.purchasingUnits];
    }, [selectedItem]);
    
    // Reset unit when item changes
    React.useEffect(() => {
        setSelectedUnitId('base');
    }, [stockItemId]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        if (!stockItemId) { setError(t('validation:required')); return; }
        if (quantity === '' || Number.isNaN(quantity)) { setError(t('validation:quantity.required')); return; }
        if (quantity === 0) { setError(t('validation:mustBePositive')); return; }
        if (!reason.trim()) { setError(t('validation:required')); return; }

        const unit = availableUnits.find(u => u.id === selectedUnitId);
        if (!unit) { setError(t('validation:required')); return; }

        const finalQuantityInBaseUnits = Number(quantity) * unit.multiplier;

        try {
            await inventoryApi.saveStockAdjustment({
                stockItemId,
                itemName: selectedItem?.name || t('inventoryManagement.unknown'),
                quantity: finalQuantityInBaseUnits,
                reason,
                userId: currentUser.id,
                userName: currentUser.name
            });
        } catch (err) {
            setError(err instanceof Error ? err.message : t('errors:general.saveFailed'));
            return;
        }
        onSave();
    };

    return (
        <FormModal
            title={t('inventoryManagement.newStockAdjustment')}
            onSubmit={handleSubmit}
            onClose={onClose}
            submitLabel={t('inventoryManagement.saveAdjustment')}
        >
            {error && <div className="p-3 bg-red-900/40 border border-red-700/50 rounded-md text-red-300 text-sm">{error}</div>}
            <FormField label={t('inventoryManagement.stockItem')}>
                <select value={stockItemId} onChange={e => setStockItemId(e.target.value)} className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md" required>
                    <option value="" disabled>{t('inventoryManagement.selectAnItem')}</option>
                    {stockItems.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
            </FormField>
            <div className="flex gap-2">
                <div className="flex-grow">
                    <FormField label={t('inventoryManagement.quantity')}>
                        <VKeyboardInput k-type="numeric" type="number" value={quantity} onChange={e => setQuantity(e.target.value === '' ? '' : parseDecimalInput(e.target.value))} placeholder={t('inventoryManagement.quantityPlaceholder')} className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md" required />
                    </FormField>
                </div>
                <div className="w-1/3">
                    <FormField label={t('inventoryManagement.unit')}>
                        <select value={selectedUnitId} onChange={e => setSelectedUnitId(e.target.value)} disabled={!selectedItem} className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md disabled:opacity-50">
                            {availableUnits.map(unit => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                        </select>
                    </FormField>
                </div>
            </div>
            <FormField label={t('inventoryManagement.reason')}>
                <VKeyboardInput k-type="full" type="text" value={reason} onChange={e => setReason(e.target.value)} placeholder={t('inventoryManagement.reasonPlaceholder')} className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md" required />
            </FormField>
        </FormModal>
    );
};


interface InventoryManagementProps {
    stockItems: StockItem[];
    stockAdjustments: StockAdjustment[];
    currentUser: User;
    products: Product[];
    categories: Category[];
    onDataUpdate: () => void;
}

export const InventoryManagement: React.FC<InventoryManagementProps> = ({ stockItems, stockAdjustments, currentUser, products, categories, onDataUpdate }) => {
    const { t } = useTranslation();
    const [activeTab, setActiveTab] = useState<'ingredients' | 'goods'>('ingredients');
    const [isAdjustmentModalOpen, setIsAdjustmentModalOpen] = useState(false);
    const [preselectedItemId, setPreselectedItemId] = useState<string | undefined>(undefined);
    const [searchTerm, setSearchTerm] = useState('');
    const [stockLevelFilter, setStockLevelFilter] = useState<'all' | 'low' | 'out'>('all');
    const [categoryFilter, setCategoryFilter] = useState<number | 'all'>('all');

    const handleSave = () => {
        setIsAdjustmentModalOpen(false);
        setPreselectedItemId(undefined);
        onDataUpdate();
    };

    const handleOpenAdjustModal = (itemId: string) => {
        setPreselectedItemId(itemId);
        setIsAdjustmentModalOpen(true);
    };

    const filteredStockItems = useMemo(() => {
        let items = stockItems.filter(item => {
            if (activeTab === 'ingredients') return item.type === 'Ingredient';
            return item.type === 'Sellable Good';
        });

        if (categoryFilter !== 'all') {
            const stockItemIdsInCategory = new Set<string>();
            const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
            products.forEach(p => {
                if (p.categoryId === categoryFilter) {
                    p.variants.forEach(v => {
                        v.stockConsumption.forEach(sc => {
                            // Only add to the set if the stockItemId is a valid UUID format
                            if (uuidRegex.test(sc.stockItemId)) {
                                stockItemIdsInCategory.add(sc.stockItemId);
                            }
                        });
                    });
                }
            });
            items = items.filter(item => stockItemIdsInCategory.has(item.id));
        }

        if (searchTerm) {
            items = items.filter(item => item.name.toLowerCase().includes(searchTerm.toLowerCase()));
        }

        if (stockLevelFilter === 'low') {
            items = items.filter(item => item.quantity > 0 && item.quantity <= 10);
        } else if (stockLevelFilter === 'out') {
            items = items.filter(item => item.quantity <= 0);
        }
        
        return items;
    }, [stockItems, activeTab, searchTerm, stockLevelFilter, categoryFilter, products]);

    return (
        <div className="flex flex-col h-full">
            <PageHeader title={t('inventory.title', { ns: 'admin' })} />
            <div className="flex-shrink-0 space-y-4">
                <div className="flex gap-2">
<button onClick={() => setActiveTab('ingredients')} className={`btn min-h-11 ${activeTab === 'ingredients' ? 'btn-primary' : 'btn-secondary'}`}>
{t('inventoryManagement.ingredients')}
</button>
<button onClick={() => setActiveTab('goods')} className={`btn min-h-11 ${activeTab === 'goods' ? 'btn-primary' : 'btn-secondary'}`}>
{t('inventoryManagement.sellableGoods')}
</button>
                </div>
                <FilterBar>
                    <FilterBarInput
                        value={searchTerm}
                        onChange={setSearchTerm}
                        placeholder={t('inventoryManagement.searchByName')}
                        ariaLabel={t('inventoryManagement.searchByName')}
                    />
                    <FilterBarSelect
                        value={String(categoryFilter)}
                        onChange={v => setCategoryFilter(v === 'all' ? 'all' : Number(v))}
                        options={[
                            { value: 'all', label: t('inventoryManagement.allCategories') },
                            ...categories.map(c => ({ value: String(c.id), label: c.name })),
                        ]}
                        ariaLabel={t('inventoryManagement.allCategories')}
                    />
<button onClick={() => setStockLevelFilter('all')} className={`btn min-h-11 ${stockLevelFilter === 'all' ? 'btn-primary' : 'btn-secondary'} btn-sm`}>{t('inventoryManagement.all')}</button>
<button onClick={() => setStockLevelFilter('low')} className={`btn min-h-11 ${stockLevelFilter === 'low' ? 'btn-warning' : 'btn-secondary'} btn-sm`}>{t('inventoryManagement.low')}</button>
<button onClick={() => setStockLevelFilter('out')} className={`btn min-h-11 ${stockLevelFilter === 'out' ? 'btn-danger' : 'btn-secondary'} btn-sm`}>{t('inventoryManagement.out')}</button>
                </FilterBar>
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4 overflow-hidden h-full">
                <div className="overflow-y-auto pr-2 space-y-2">
                    {filteredStockItems.map(item => (
                        <div key={item.id} className="bg-slate-800 p-4 rounded-md flex justify-between items-center">
                            <div>
                                <p className="font-semibold">{item.name}</p>
                                <p className="text-sm text-slate-400">{t('inventoryManagement.trackedIn', { unit: item.baseUnit })}</p>
                            </div>
                            <div className="flex items-center gap-4">
                                <span className={`text-xl font-bold ${item.quantity <= 0 ? 'text-red-400' : item.quantity <= 10 ? 'text-yellow-400' : 'text-green-400'}`}>
                                    {t('inventoryManagement.inStock', { quantity: item.quantity })}
                                </span>
                                <button onClick={() => handleOpenAdjustModal(item.id)} className="btn btn-success btn-sm">
                                    {t('inventoryManagement.adjust')}
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
                <div className="overflow-y-auto">
                    <StockAdjustmentHistory adjustments={stockAdjustments} stockItems={stockItems} />
                </div>
            </div>

            {isAdjustmentModalOpen && (
                <AdjustmentModal
                    stockItems={stockItems}
                    currentUser={currentUser}
                    onClose={() => setIsAdjustmentModalOpen(false)}
                    onSave={handleSave}
                    preselectedItemId={preselectedItemId}
                />
            )}
        </div>
    );
};
