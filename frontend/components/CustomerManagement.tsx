import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Customer, CreateCustomerInput, UpdateCustomerInput } from '@shared/types';
import { apiUrl, getAuthHeaders, notifyUpdates } from '../services/apiBase';
import { formatDate } from '../utils/formatting';
import { usePaginatedList } from '../hooks/usePaginatedList';
import { CustomerForm } from './CustomerForm';
import { FormModal } from './ui/FormModal';
import { PageHeader } from './ui/PageHeader';
import { DataTable } from './ui/DataTable';
import type { Column } from './ui/DataTable';
import { PaginationControls } from './analytics/PaginationControls';
import ConfirmationModal from './ConfirmationModal';

interface CustomerManagementProps {
  onDataUpdate?: () => void;
}

export const CustomerManagement: React.FC<CustomerManagementProps> = ({ onDataUpdate }) => {
  const { t } = useTranslation('admin');

  const {
    rows: customers,
    pagination,
    loading,
    error: listError,
    search,
    setSearch,
    setFilter,
    refresh,
    paginationControlsProps
  } = usePaginatedList<Customer>({
    endpoint: '/api/customers',
    pageSize: 20,
    errorMessage: t('customers.errors.fetchFailed')
  });

  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [mutationError, setMutationError] = useState<string | null>(null);

  const [showFormModal, setShowFormModal] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [formLoading, setFormLoading] = useState(false);

  const [showDetailModal, setShowDetailModal] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);

  const [togglingStatus, setTogglingStatus] = useState<number | null>(null);

  const [deletingCustomer, setDeletingCustomer] = useState<Customer | null>(null);
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async () => {
    if (!deletingCustomer) return;
    setDeleting(true);
    setMutationError(null);

    try {
      const response = await fetch(apiUrl(`/api/customers/${deletingCustomer.id}`), {
        method: 'DELETE',
        headers: getAuthHeaders(),
        credentials: 'include'
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || t('customers.errors.deleteFailed'));
      }

      setDeletingCustomer(null);
      refresh();
      notifyUpdates();
      onDataUpdate?.();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : t('customers.errors.anErrorOccurred'));
    } finally {
      setDeleting(false);
    }
  };

  const handleOpenCreate = () => {
    setEditingCustomer(null);
    setMutationError(null);
    setShowFormModal(true);
  };

  const handleOpenEdit = (customer: Customer) => {
    setEditingCustomer(customer);
    setMutationError(null);
    setShowFormModal(true);
  };

  const handleCloseForm = () => {
    setShowFormModal(false);
    setEditingCustomer(null);
    setFormLoading(false);
  };

  const handleFormSubmit = async (data: CreateCustomerInput) => {
    setFormLoading(true);
    setMutationError(null);

    try {
      const url = editingCustomer
        ? apiUrl(`/api/customers/${editingCustomer.id}`)
        : apiUrl('/api/customers');
      const method = editingCustomer ? 'PUT' : 'POST';

      const body: UpdateCustomerInput | CreateCustomerInput = editingCustomer
        ? { ...data, isActive: editingCustomer.isActive }
        : data;

      const response = await fetch(url, {
        method,
        headers: getAuthHeaders(),
        credentials: 'include',
        body: JSON.stringify(body)
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || t('customers.errors.saveFailed'));
      }

      handleCloseForm();
      refresh();
      notifyUpdates();
      onDataUpdate?.();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : t('customers.errors.anErrorOccurred'));
    } finally {
      setFormLoading(false);
    }
  };

  const handleToggleStatus = async (customer: Customer) => {
    setTogglingStatus(customer.id);
    setMutationError(null);

    try {
      const response = await fetch(apiUrl(`/api/customers/${customer.id}`), {
        method: 'PUT',
        headers: getAuthHeaders(),
        credentials: 'include',
        body: JSON.stringify({ isActive: !customer.isActive })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || t('customers.errors.updateStatusFailed'));
      }

      refresh();
      notifyUpdates();
      onDataUpdate?.();
    } catch (err) {
      setMutationError(err instanceof Error ? err.message : t('customers.errors.anErrorOccurred'));
    } finally {
      setTogglingStatus(null);
    }
  };

  const handleViewDetail = (customer: Customer) => {
    setSelectedCustomer(customer);
    setShowDetailModal(true);
  };

  const handleCloseDetail = () => {
    setShowDetailModal(false);
    setSelectedCustomer(null);
  };

  const handleStatusFilterChange = (value: 'all' | 'active' | 'inactive') => {
    setStatusFilter(value);
    setFilter('isActive', value === 'all' ? undefined : String(value === 'active'));
  };

  const handleClearFilters = () => {
    setSearch('');
    setFilter('isActive', undefined);
    setStatusFilter('all');
  };

  const getStatusBadgeClass = (isActive: boolean) => {
    return isActive
      ? 'bg-green-100 text-green-800'
      : 'bg-red-100 text-red-800';
  };

  const columns: Column<Customer>[] = [
    {
      key: 'name',
      header: t('customers.table.name', 'Name'),
      mobileLabel: t('customers.table.name', 'Name'),
      render: customer => (
        <span className="text-sm font-medium text-amber-400">
          {customer.name}
        </span>
      )
    },
    {
      key: 'email',
      header: t('customers.table.email', 'Email'),
      mobileLabel: t('customers.table.email', 'Email'),
      render: customer => (
        <span className="text-sm text-slate-300">
          {customer.email || '-'}
        </span>
      )
    },
    {
      key: 'phone',
      header: t('customers.table.phone', 'Phone'),
      mobileLabel: t('customers.table.phone', 'Phone'),
      render: customer => (
        <span className="text-sm text-slate-300">
          {customer.phone || '-'}
        </span>
      )
    },
    {
      key: 'vatNumber',
      header: t('customers.table.vatNumber', 'VAT Number'),
      mobileLabel: t('customers.table.vatNumber', 'VAT Number'),
      render: customer => (
        <span className="text-sm text-slate-300">
          {customer.vatNumber || '-'}
        </span>
      )
    },
    {
      key: 'status',
      header: t('customers.table.status', 'Status'),
      mobileLabel: t('customers.table.status', 'Status'),
      render: customer => (
        <span className={`px-2 py-1 rounded text-xs font-medium ${getStatusBadgeClass(customer.isActive)}`}>
          {customer.isActive
            ? t('customers.status.active', 'Active')
            : t('customers.status.inactive', 'Inactive')}
        </span>
      )
    },
    {
      key: 'actions',
      header: t('customers.table.actions', 'Actions'),
      mobileLabel: t('customers.table.actions', 'Actions'),
      render: customer => (
        <div className="flex items-center justify-center gap-2">
          <button
            onClick={() => handleViewDetail(customer)}
            className="p-1.5 bg-slate-700 hover:bg-slate-600 rounded transition"
            title={t('customers.actions.view', 'View details')}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
            </svg>
          </button>
          <button
            onClick={() => handleOpenEdit(customer)}
            className="p-1.5 bg-amber-600 hover:bg-amber-500 rounded transition"
            title={t('customers.actions.edit', 'Edit')}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
          </button>
          <button
            onClick={() => handleToggleStatus(customer)}
            disabled={togglingStatus === customer.id}
            className={`p-1.5 rounded transition disabled:opacity-50 disabled:cursor-not-allowed ${
              customer.isActive
                ? 'bg-red-700 hover:bg-red-600'
                : 'bg-green-700 hover:bg-green-600'
            }`}
            title={customer.isActive
              ? t('customers.actions.deactivate', 'Deactivate')
              : t('customers.actions.activate', 'Activate')}
          >
            {togglingStatus === customer.id ? (
              <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 2.198.803 4.212 2.14 5.77l1.86-2.479z"></path>
              </svg>
            ) : customer.isActive ? (
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
              </svg>
            ) : (
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            )}
          </button>
          <button
            onClick={() => setDeletingCustomer(customer)}
            className="p-1.5 bg-red-900 hover:bg-red-800 rounded transition"
            title={t('customers.actions.delete', 'Delete')}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </div>
      )
    }
  ];

  return (
    <div className="h-full flex flex-col">
      <div className="flex-shrink-0">
        <PageHeader
          title={t('customers.management.title', 'Customer Management')}
          actions={
            <button
              onClick={handleOpenCreate}
              className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-white font-bold rounded-md transition flex items-center gap-2"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              {t('customers.buttons.new', 'New Customer')}
            </button>
          }
        />
      </div>

      <div className="bg-slate-800 p-4 rounded-lg mb-4 flex-shrink-0">
        <div className="flex flex-wrap gap-4">
          <div className="flex-1 min-w-[200px]">
            <label htmlFor="customer-search" className="block text-sm font-medium text-slate-400 mb-1">
              {t('customers.filters.search', 'Search')}
            </label>
            <input
              id="customer-search"
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t('customers.filters.searchPlaceholder', 'Search by name, email, or phone...')}
              className="w-full bg-slate-900 p-2 rounded-md border border-slate-700 text-sm"
            />
          </div>

          <div className="w-40">
            <label htmlFor="customer-status" className="block text-sm font-medium text-slate-400 mb-1">
              {t('customers.filters.status', 'Status')}
            </label>
            <select
              id="customer-status"
              value={statusFilter}
              onChange={e => handleStatusFilterChange(e.target.value as 'all' | 'active' | 'inactive')}
              className="w-full bg-slate-900 p-2 rounded-md border border-slate-700 text-sm"
            >
              <option value="all">{t('customers.filters.allStatuses', 'All')}</option>
              <option value="active">{t('customers.status.active', 'Active')}</option>
              <option value="inactive">{t('customers.status.inactive', 'Inactive')}</option>
            </select>
          </div>

          <div className="flex items-end">
            <button
              onClick={handleClearFilters}
              className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-md transition"
            >
              {t('customers.buttons.clearFilters', 'Clear')}
            </button>
          </div>
        </div>
      </div>

      {(listError || mutationError) && (
        <div className="bg-red-900/30 border border-red-700 rounded-md p-3 mb-4 text-red-400">
          {listError || mutationError}
        </div>
      )}

      <div className="mb-2 text-slate-400 text-sm">
        {t('customers.pagination.showing', {
          count: customers.length,
          total: pagination.totalItems,
          defaultValue: `Showing ${customers.length} of ${pagination.totalItems} customers`
        })}
      </div>

      <div className="flex-grow overflow-hidden">
        <div className="h-full flex flex-col">
          <div className="flex-grow overflow-y-auto">
            <DataTable
              columns={columns}
              rows={customers}
              rowKey={customer => customer.id}
              loading={loading}
              emptyMessage={t('customers.noCustomers', 'No customers found')}
            />
          </div>

          {pagination.totalPages > 1 && (
            <div className="flex-shrink-0">
              <PaginationControls {...paginationControlsProps} />
            </div>
          )}
        </div>
      </div>

      {showFormModal && (
        <FormModal
          title={editingCustomer
            ? t('customers.form.editTitle', 'Edit Customer')
            : t('customers.form.newTitle', 'New Customer')}
          onClose={handleCloseForm}
          hideSubmit
          maxWidth="lg"
        >
          <CustomerForm
            mode={editingCustomer ? 'edit' : 'create'}
            onSubmit={handleFormSubmit}
            onCancel={handleCloseForm}
            initialData={editingCustomer || undefined}
            isLoading={formLoading}
            error={mutationError}
          />
        </FormModal>
      )}

      {showDetailModal && selectedCustomer && (
        <FormModal
          title={selectedCustomer.name}
          onClose={handleCloseDetail}
          hideSubmit
          maxWidth="lg"
          footer={
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={handleCloseDetail}
                className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-md transition"
              >
                {t('buttons.close', { ns: 'common', defaultValue: 'Close' })}
              </button>
              <button
                type="button"
                onClick={() => {
                  handleCloseDetail();
                  handleOpenEdit(selectedCustomer);
                }}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-md transition flex items-center gap-2"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                </svg>
                {t('customers.buttons.edit', 'Edit')}
              </button>
            </div>
          }
        >
          <p className="text-sm text-slate-400">
            {t('customers.detail.id', { id: selectedCustomer.id })}
          </p>
            <div className="bg-slate-800 rounded-md p-4">
              <h4 className="text-sm font-medium text-slate-400 mb-2">
                {t('customers.detail.contactInfo', 'Contact Information')}
              </h4>
              <div className="space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-400">{t('customers.detail.email', 'Email')}</span>
                  <span className="text-slate-300">{selectedCustomer.email || '-'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">{t('customers.detail.phone', 'Phone')}</span>
                  <span className="text-slate-300">{selectedCustomer.phone || '-'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">{t('customers.detail.vatNumber', 'VAT Number')}</span>
                  <span className="text-slate-300">{selectedCustomer.vatNumber || '-'}</span>
                </div>
              </div>
            </div>

            <div className="bg-slate-800 rounded-md p-4">
              <h4 className="text-sm font-medium text-slate-400 mb-2">
                {t('customers.detail.address', 'Address')}
              </h4>
              <div className="space-y-2">
                <p className="text-slate-300">{selectedCustomer.address || '-'}</p>
                <p className="text-slate-300">
                  {selectedCustomer.postalCode} {selectedCustomer.city}
                </p>
                <p className="text-slate-300">{selectedCustomer.country || '-'}</p>
              </div>
            </div>

            {selectedCustomer.notes && (
              <div className="bg-slate-800 rounded-md p-4">
                <h4 className="text-sm font-medium text-slate-400 mb-2">
                  {t('customers.detail.notes', 'Notes')}
                </h4>
                <p className="text-slate-300 whitespace-pre-wrap">{selectedCustomer.notes}</p>
              </div>
            )}

            <div className="bg-slate-800 rounded-md p-4">
              <h4 className="text-sm font-medium text-slate-400 mb-2">
                {t('customers.detail.metadata', 'Metadata')}
              </h4>
              <div className="space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-400">{t('customers.detail.status', 'Status')}</span>
                  <span className={`px-2 py-1 rounded text-xs font-medium ${getStatusBadgeClass(selectedCustomer.isActive)}`}>
                    {selectedCustomer.isActive
                      ? t('customers.status.active', 'Active')
                      : t('customers.status.inactive', 'Inactive')}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">{t('customers.detail.createdBy', 'Created by')}</span>
                  <span className="text-slate-300">{selectedCustomer.createdBy?.name || '-'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">{t('customers.detail.createdAt', 'Created at')}</span>
                  <span className="text-slate-300">
                    {formatDate(selectedCustomer.createdAt)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">{t('customers.detail.updatedAt', 'Updated at')}</span>
                  <span className="text-slate-300">
                    {formatDate(selectedCustomer.updatedAt)}
                  </span>
                </div>
              </div>
            </div>
        </FormModal>
      )}

      <ConfirmationModal
        show={!!deletingCustomer}
        title={t('confirmation.confirmDelete', { ns: 'common' })}
        message={t('customers.confirmDelete', { name: deletingCustomer?.name })}
        onConfirm={handleDelete}
        onCancel={() => { if (!deleting) setDeletingCustomer(null); }}
      />
    </div>
  );
};

export default CustomerManagement;
