import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Category, Till } from '@shared/types';
import * as productApi from '../services/productService';
import { VKeyboardInput } from './VKeyboardInput';
import ConfirmationModal from './ConfirmationModal';
import { FormModal } from './ui/FormModal';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { DataTable, type Column } from './ui/DataTable';

interface CategoryModalProps {
  category?: Category;
  tills: Till[];
  categories?: Category[];
  onClose: () => void;
  onSave: () => void;
}

const CategoryModal: React.FC<CategoryModalProps> = ({ category, tills, categories = [], onClose, onSave }) => {
  const { t } = useTranslation('admin');
  const [name, setName] = useState(category?.name || '');
  const [visibleTillIds, setVisibleTillIds] = useState<number[]>(category?.visibleTillIds ?? []);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const handleTillToggle = (tillId: number) => {
    setVisibleTillIds(prev =>
      prev.includes(tillId) ? prev.filter(id => id !== tillId) : [...prev, tillId]
    );
  };
  
  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};
    
    if (!name.trim()) {
      newErrors.name = t('categories.validation.nameRequired');
    } else if (name.trim().length > 255) {
      newErrors.name = t('categories.validation.nameMaxLength');
    } else if (
      categories.some(
        (c) => c.id !== category?.id && c.name.trim().toLowerCase() === name.trim().toLowerCase()
      )
    ) {
      newErrors.name = t('categories.validation.nameDuplicate');
    }
    
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!validateForm()) {
      return;
    }
    
    try {
      await productApi.saveCategory({ id: category?.id, name, visibleTillIds });
      onSave();
    } catch (error) {
      console.error('Error saving category:', error);
      alert(error instanceof Error ? error.message : t('categories.errors.failedToSave'));
    }
  };

  return (
    <FormModal
      title={category ? t('categories.editCategory') : t('categories.addCategory')}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <FormField label={t('categories.categoryName')} htmlFor="category-name" error={errors.name}>
        <VKeyboardInput
          id="category-name"
          k-type="full"
          type="text"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (errors.name) setErrors(prev => {
              const {[name]: _, ...rest} = prev;
              return rest;
            });
          }}
          maxLength={255}
          className={`w-full p-3 bg-slate-800 border rounded-md ${errors.name ? 'border-red-500' : 'border-slate-700'}`}
          autoFocus
          required
        />
      </FormField>
      <div>
        <label className="block text-sm text-slate-400">{t('categories.visibleTills')}</label>
        <p className="text-xs text-slate-500 mb-2">{t('categories.visibleTillsHint')}</p>
        <div className="space-y-2">
            {tills.map(till => (
                <label key={till.id} className="flex items-center gap-2 cursor-pointer">
                    <input
                        type="checkbox"
                        checked={visibleTillIds.includes(till.id)}
                        onChange={() => handleTillToggle(till.id)}
                        className="h-4 w-4 rounded text-amber-500 bg-slate-700 border-slate-600 focus:ring-amber-500"
                    />
                    <span>{till.name}</span>
                </label>
            ))}
        </div>
      </div>
    </FormModal>
  );
};


interface CategoryManagementProps {
    categories: Category[];
    tills: Till[];
    onDataUpdate: () => void;
}

export const CategoryManagement: React.FC<CategoryManagementProps> = ({ categories, tills, onDataUpdate }) => {
  const { t } = useTranslation('admin');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | undefined>(undefined);
  const [deletingCategory, setDeletingCategory] = useState<Category | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filteredCategories, setFilteredCategories] = useState<Category[]>([]);
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [orderDrafts, setOrderDrafts] = useState<Record<number, string>>({});

  // Filter categories based on search query
  useEffect(() => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }

    searchTimeoutRef.current = setTimeout(() => {
      if (!searchQuery.trim()) {
        setFilteredCategories(categories);
      } else {
        const query = searchQuery.toLowerCase();
        const filtered = categories.filter(category =>
          category.name.toLowerCase().includes(query)
        );
        setFilteredCategories(filtered);
      }
    }, 300);

    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
    };
  }, [searchQuery, categories]);

  // Reset filtered categories when categories changes
  useEffect(() => {
    setFilteredCategories(categories);
  }, [categories]);

  const handleSave = () => {
    setIsModalOpen(false);
    setEditingCategory(undefined);
    onDataUpdate();
  };

  const confirmDelete = async () => {
    if (deletingCategory) {
      const result = await productApi.deleteCategory(deletingCategory.id);
      if (!result.success) {
        alert(result.message || t('categories.errors.failedToDelete'));
        return;
      }
      setDeletingCategory(null);
      onDataUpdate();
    }
  };

  const getTillNames = (tillIds: number[] | null): string => {
    if (!tillIds || tillIds.length === 0) return t('categories.allTills');
    // Ensure tillIds is an array before calling .map()
    const idsArray = Array.isArray(tillIds) ? tillIds : [];
    return idsArray.map(id => tills.find(t => t.id === id)?.name).filter(Boolean).join(', ') || t('categories.none');
  }

  const handleOrderChange = (id: number, value: string) => {
    setOrderDrafts(prev => ({ ...prev, [id]: value }));
  };

  const handleOrderCommit = async (category: Category) => {
    const draft = orderDrafts[category.id];
    setOrderDrafts(prev => {
      const next = { ...prev };
      delete next[category.id];
      return next;
    });
    if (draft === undefined) return;
    const sortOrder = parseInt(draft, 10);
    if (isNaN(sortOrder) || sortOrder < 0 || sortOrder === category.sortOrder) {
      return;
    }
    try {
      await productApi.saveCategory({
        id: category.id,
        name: category.name,
        visibleTillIds: category.visibleTillIds,
        sortOrder,
      });
      onDataUpdate();
    } catch (error) {
      console.error('Error saving category order:', error);
      alert(error instanceof Error ? error.message : t('categories.errors.failedToSave'));
    }
  };

  const columns: Column<Category>[] = [
    {
      key: 'name',
      header: t('categories.categoryName'),
      mobileLabel: t('categories.categoryName'),
      render: (category) => <span className="font-semibold">{category.name}</span>,
    },
    {
      key: 'visibleOn',
      header: t('categories.visibleOn'),
      mobileLabel: t('categories.visibleOn'),
      render: (category) => (
        <span className="text-slate-400">{getTillNames(category.visibleTillIds)}</span>
      ),
    },
    {
      key: 'order',
      header: t('categories.order'),
      mobileLabel: t('categories.order'),
      render: (category) => (
        <input
          type="number"
          min="0"
          step="1"
          value={orderDrafts[category.id] ?? category.sortOrder}
          onChange={(e) => handleOrderChange(category.id, e.target.value)}
          onBlur={() => handleOrderCommit(category)}
          className="w-20 p-2 bg-slate-900 border border-slate-700 rounded-md text-right focus:ring-2 focus:ring-amber-500 focus:border-transparent"
        />
      ),
    },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (category) => (
        <div className="flex items-center gap-2 justify-end">
          <button
            onClick={() => { setEditingCategory(category); setIsModalOpen(true); }}
            className="btn btn-secondary btn-sm"
          >
            {t('buttons.edit', { ns: 'common' })}
          </button>
          <button
            onClick={() => setDeletingCategory(category)}
            className="btn btn-danger btn-sm"
          >
            {t('buttons.delete', { ns: 'common' })}
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="h-full flex flex-col">
      <div className="flex-shrink-0">
        <PageHeader
          title={t('categories.title')}
          actions={
            <button
              onClick={() => { setEditingCategory(undefined); setIsModalOpen(true); }}
              className="btn btn-primary"
            >
              {t('categories.addCategory')}
            </button>
          }
        />
      </div>
      
      {/* Search input */}
      <div className="flex-shrink-0 mb-4">
        <div className="relative">
          <VKeyboardInput
            k-type="full"
            type="text"
            placeholder={t('categories.searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full p-3 bg-slate-900 border border-slate-700 rounded-md pl-10"
          />
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
            <svg className="h-5 w-5 text-slate-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
          </div>
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute inset-y-0 right-0 pr-3 flex items-center"
            >
              <svg className="h-5 w-5 text-slate-400 hover:text-slate-300" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        {searchQuery.trim() && (
          <p className="text-sm text-slate-400 mt-2">
            {t('categories.searchResults', { count: filteredCategories.length })}
          </p>
        )}
      </div>
      
      <div className="flex-grow overflow-y-auto pr-2">
        <DataTable
          columns={columns}
          rows={filteredCategories}
          rowKey={(category) => category.id}
          emptyMessage={searchQuery.trim() ? t('categories.noSearchResults') : t('categories.noCategories')}
        />
      </div>
      {isModalOpen && (
        <CategoryModal
          category={editingCategory}
          tills={tills}
          categories={categories}
          onClose={() => { setIsModalOpen(false); setEditingCategory(undefined); }}
          onSave={handleSave}
        />
      )}
       <ConfirmationModal
         show={!!deletingCategory}
         title={t('confirmation.confirmDelete', { ns: 'common' })}
         message={t('categories.confirmDelete', { name: deletingCategory?.name })}
         onConfirm={confirmDelete}
         onCancel={() => setDeletingCategory(null)}
       />
    </div>
  );
};