import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import type { User, Transaction, OrderActivityLog, Settings } from '@shared/types';
import * as userApi from '../services/userService';
import { VKeyboardInput } from './VKeyboardInput';
import ConfirmationModal from './ConfirmationModal';
import { UserPerformanceReportModal } from './UserPerformanceReportModal';
import ErrorMessage from './ErrorMessage';
import { loadPersistedState } from '../utils/persistState';
import { FormModal } from './ui/FormModal';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { DataTable, type Column } from './ui/DataTable';

interface UserModalProps {
  user?: User;
  onClose: () => void;
  onSave: () => void;
}

const UserModal: React.FC<UserModalProps> = ({ user, onClose, onSave }) => {
  const { t } = useTranslation('admin');
  const [name, setName] = useState(user?.name || '');
  const [username, setUsername] = useState(user?.username || '');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [role, setRole] = useState<'Admin' | 'Cashier'>(user?.role || 'Cashier');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const removeError = (key: string) => {
    setErrors(prev => {
      const { [key]: _, ...rest } = prev;
      return rest;
    });
  };

  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!name.trim()) {
      newErrors.name = t('users.validation.nameRequired');
    }

    if (!username.trim()) {
      newErrors.username = t('users.validation.usernameRequired');
    }

    if (!user && !password.trim()) {
      newErrors.password = t('users.validation.passwordRequired');
    }

    if (pin.trim() && !/^\d{4,6}$/.test(pin.trim())) {
      newErrors.pin = t('users.validation.pinInvalid');
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setApiError(null);

    if (!validateForm()) return;

    const userData = {
        id: user?.id,
        name,
        username,
        password: password || undefined,
        pin: pin.trim() ? pin.trim() : (user ? '' : undefined),
        role
    };

    setIsSaving(true);
    try {
      await userApi.saveUser(userData);
      onSave();
    } catch (error) {
      console.error('Error saving user:', error);
      const message = error instanceof Error ? error.message : t('users.errors.failedToSave');
      // Check for duplicate username
      if (message.includes('duplicate') || message.includes('already exists') || message.includes('409')) {
        setApiError(t('users.errors.duplicateUsername'));
      } else {
        setApiError(message);
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <FormModal
      title={user ? t('users.editUser') : t('users.addUser')}
      onSubmit={handleSubmit}
      onClose={onClose}
      submitting={isSaving}
    >
      {apiError && (
        <ErrorMessage message={apiError} type="error" onClear={() => setApiError(null)} showClear={true} />
      )}

      <FormField label={t('users.fullName')} htmlFor="user-name" error={errors.name}>
        <VKeyboardInput
          id="user-name"
          k-type="full"
          type="text"
          placeholder={t('users.fullName')}
          value={name}
          onChange={(e) => { setName(e.target.value); removeError('name'); }}
          className={`w-full p-3 bg-slate-800 border rounded-md ${errors.name ? 'border-red-500' : 'border-slate-700'}`}
          autoFocus
        />
      </FormField>
      <FormField label={t('users.username')} htmlFor="user-username" error={errors.username}>
        <VKeyboardInput
          id="user-username"
          k-type="full"
          type="text"
          placeholder={t('users.username')}
          value={username}
          onChange={(e) => { setUsername(e.target.value); removeError('username'); }}
          className={`w-full p-3 bg-slate-800 border rounded-md ${errors.username ? 'border-red-500' : 'border-slate-700'}`}
        />
      </FormField>
      <FormField label={user ? t('users.newPasswordOptional') : t('users.password')} htmlFor="user-password" error={errors.password}>
        <VKeyboardInput
          id="user-password"
          k-type="full"
          type="password"
          placeholder={user ? t('users.newPasswordOptional') : t('users.password')}
          value={password}
          onChange={(e) => { setPassword(e.target.value); removeError('password'); }}
          className={`w-full p-3 bg-slate-800 border rounded-md ${errors.password ? 'border-red-500' : 'border-slate-700'}`}
        />
      </FormField>

      <FormField label={t('users.pin')} htmlFor="user-pin" error={errors.pin}>
        <VKeyboardInput
          id="user-pin"
          k-type="numeric"
          type="password"
          inputMode="numeric"
          maxLength={6}
          placeholder={t('users.pinPlaceholder')}
          value={pin}
          onChange={(e) => { setPin(e.target.value.replace(/\D/g, '')); removeError('pin'); }}
          className={`w-full p-3 bg-slate-800 border rounded-md ${errors.pin ? 'border-red-500' : 'border-slate-700'}`}
        />
      </FormField>
      <select value={role} onChange={e => setRole(e.target.value as any)} className="w-full p-3 bg-slate-800 border border-slate-700 rounded-md">
        <option value="Cashier">{t('users.roles.cashier')}</option>
        <option value="Admin">{t('users.roles.admin')}</option>
      </select>
    </FormModal>
  );
};


interface UserManagementProps {
    users: User[];
    transactions: Transaction[];
    orderActivityLogs: OrderActivityLog[];
    settings: Settings;
    onDataUpdate: () => void;
}

export const UserManagement: React.FC<UserManagementProps> = ({ users, transactions, orderActivityLogs, settings, onDataUpdate }) => {
  const { t } = useTranslation('admin');
  const [searchParams, setSearchParams] = useSearchParams();
  // Logged-in user (persisted at login): used to hide self-delete (the backend
  // rejects it separately; here we just don't offer the button).
  const currentUserId = loadPersistedState().currentUser?.id;
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | undefined>(undefined);
  const [deletingUser, setDeletingUser] = useState<User | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [reportingUser, setReportingUser] = useState<User | null>(null);

  // Quick-action deep link: /users?new=1 opens the create modal once
  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setEditingUser(undefined);
      setIsModalOpen(true);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams]);

  const handleSave = () => {
    setIsModalOpen(false);
    setEditingUser(undefined);
    onDataUpdate();
  };

  const confirmDelete = async () => {
    if (deletingUser) {
        const result = await userApi.deleteUser(deletingUser.id);
        if (!result.success) {
            setDeleteError(result.message || t('users.errors.deleteFailed'));
            return;
        }
        setDeletingUser(null);
        onDataUpdate();
    }
  };

  const columns: Column<User>[] = [
    {
      key: 'name',
      header: t('users.fullName'),
      mobileLabel: t('users.fullName'),
      render: (user) => <span className="font-semibold">{user.name}</span>,
    },
    {
      key: 'username',
      header: t('users.username'),
      mobileLabel: t('users.username'),
      render: (user) => user.username,
    },
    {
      key: 'role',
      header: t('users.role'),
      mobileLabel: t('users.role'),
      render: (user) => (
        <span className="font-semibold text-amber-400">
          {user.role === 'Admin' ? t('users.roles.admin') : t('users.roles.cashier')}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (user) => (
        <div className="flex items-center gap-2 justify-end">
          <button
            onClick={() => setReportingUser(user)}
            className="btn btn-success btn-sm"
          >
            {t('users.report')}
          </button>
          <button
            onClick={() => { setEditingUser(user); setIsModalOpen(true); }}
            className="btn btn-secondary btn-sm"
          >
            {t('buttons.edit', { ns: 'common' })}
          </button>
          {user.id !== currentUserId && (
            <button
              onClick={() => setDeletingUser(user)}
              className="btn btn-danger btn-sm"
            >
              {/* GDPR: this is erasure (anonymize), not a hard delete — the row
                  stays pseudonymous so receipt/audit history stays consistent. */}
              {t('users.removeAnonymize')}
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="h-full flex flex-col">
      {deleteError && (
        <ErrorMessage message={deleteError} type="error" onClear={() => setDeleteError(null)} showClear={true} />
      )}
      <div className="flex-shrink-0">
        <PageHeader
          title={t('users.title')}
          actions={
            <button
              onClick={() => { setEditingUser(undefined); setIsModalOpen(true); }}
              className="btn btn-primary"
            >
              {t('users.addUser')}
            </button>
          }
        />
      </div>
      <div className="flex-grow overflow-y-auto pr-2">
        <DataTable
          columns={columns}
          rows={users}
          rowKey={(user) => user.id}
          emptyMessage={t('users.noUsers')}
        />
      </div>
      {isModalOpen && (
        <UserModal
          user={editingUser}
          onClose={() => { setIsModalOpen(false); setEditingUser(undefined); }}
          onSave={handleSave}
        />
      )}
      {reportingUser && (
        <UserPerformanceReportModal
            isOpen={!!reportingUser}
            onClose={() => setReportingUser(null)}
            user={reportingUser}
            transactions={transactions}
            orderActivityLogs={orderActivityLogs}
            settings={settings}
        />
      )}
      <ConfirmationModal
        show={!!deletingUser}
        message={t('users.confirmDelete', { name: deletingUser?.name })}
        onConfirm={confirmDelete}
        onCancel={() => { setDeletingUser(null); setDeleteError(null); }}
      />
    </div>
  );
};
