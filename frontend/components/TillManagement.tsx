import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Till } from '@shared/types';
import * as tillApi from '../services/tillService';
import { VKeyboardInput } from './VKeyboardInput';
import ConfirmationModal from './ConfirmationModal';
import { FormModal } from './ui/FormModal';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { DataTable, type Column } from './ui/DataTable';

interface TillModalProps {
  till?: Till;
  onClose: () => void;
  onSave: () => void;
}

const TillModal: React.FC<TillModalProps> = ({ till, onClose, onSave }) => {
  const { t } = useTranslation('admin');
  const [name, setName] = useState(till?.name || '');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!name.trim()) {
      newErrors.name = t('tills.validation.nameRequired');
    } else if (name.trim().length > 100) {
      newErrors.name = t('tills.validation.nameMaxLength');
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
      await tillApi.saveTill({ id: till?.id, name });
      onSave();
    } catch (err) {
      // Server-side rejects (e.g. duplicate name) only surface here — show
      // the backend's translated message on the name field.
      setErrors({ name: err instanceof Error ? err.message : t('tills.saveFailed') });
    }
  };

  return (
    <FormModal title={till ? t('tills.editTill') : t('tills.addTill')} onSubmit={handleSubmit} onClose={onClose}>
      <FormField label={t('tills.tillName')} htmlFor="till-name" error={errors.name}>
        <VKeyboardInput
          id="till-name"
          k-type="full"
          type="text"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (errors.name) setErrors({});
          }}
          className={`w-full p-3 bg-slate-800 border rounded-md ${errors.name ? 'border-red-500' : 'border-slate-700'}`}
          autoFocus
          required
        />
      </FormField>
    </FormModal>
  );
};

interface TillManagementProps {
    tills: Till[];
    onDataUpdate: () => void;
    assignedTillId: number | null;
    onAssignDevice: (tillId: number) => void;
}

export const TillManagement: React.FC<TillManagementProps> = ({ tills, onDataUpdate, assignedTillId, onAssignDevice }) => {
  const { t } = useTranslation('admin');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTill, setEditingTill] = useState<Till | undefined>(undefined);
  const [deletingTill, setDeletingTill] = useState<Till | null>(null);
  const [assigningTill, setAssigningTill] = useState<Till | null>(null);

  const handleSave = () => {
    setIsModalOpen(false);
    setEditingTill(undefined);
    onDataUpdate();
  };

  const confirmDelete = async () => {
    if (deletingTill) {
        await tillApi.deleteTill(deletingTill.id);
        setDeletingTill(null);
        onDataUpdate();
    }
  };
  
  const confirmAssign = () => {
    if (assigningTill) {
        onAssignDevice(assigningTill.id);
        setAssigningTill(null);
    }
  };

  const currentTillName = tills.find(t => t.id === assignedTillId)?.name || t('tills.unassigned');

  const columns: Column<Till>[] = [
    {
      key: 'name',
      header: t('tills.tillName'),
      mobileLabel: t('tills.tillName'),
      render: (till) => <span className="font-semibold">{till.name}</span>,
    },
    {
      key: 'assigned',
      header: t('tills.assigned'),
      mobileLabel: t('tills.assigned'),
      render: (till) =>
        till.id === assignedTillId ? (
          <span className="bg-slate-600 text-slate-300 font-bold py-1 px-3 text-sm rounded-md">{t('tills.currentlyAssigned')}</span>
        ) : (
          <button
            onClick={() => setAssigningTill(till)}
            className="btn btn-success btn-sm"
          >
            {t('tills.assignThisDevice')}
          </button>
        ),
    },
    {
      key: 'actions',
      header: '',
      className: 'text-right',
      render: (till) => (
        <div className="flex items-center gap-2 justify-end">
          <button
            onClick={() => { setEditingTill(till); setIsModalOpen(true); }}
            className="btn btn-secondary btn-sm"
          >
            {t('buttons.edit', { ns: 'common' })}
          </button>
          <button
            onClick={() => setDeletingTill(till)}
            className="btn btn-danger btn-sm"
          >
            {t('buttons.delete', { ns: 'common' })}
          </button>
        </div>
      ),
    },
  ];

  return (
    <div>
      <div className="mb-6 bg-slate-800 p-4 rounded-md border border-slate-700">
        <p className="text-slate-300">{t('tills.deviceAssignedAs')} <span className="font-bold text-lg text-amber-400">{currentTillName}</span></p>
        <p className="text-xs text-slate-500 mt-1">{t('tills.reassignHint')}</p>
      </div>

      <PageHeader
        title={t('tills.manageAllTills')}
        actions={
          <button
            onClick={() => { setEditingTill(undefined); setIsModalOpen(true); }}
            className="btn btn-primary"
          >
            {t('tills.addTill')}
          </button>
        }
      />
      <div className="max-h-[55vh] overflow-y-auto pr-2">
        <DataTable
          columns={columns}
          rows={tills}
          rowKey={(till) => till.id}
          emptyMessage={t('tills.noTills')}
        />
      </div>
      {isModalOpen && (
        <TillModal
          till={editingTill}
          onClose={() => { setIsModalOpen(false); setEditingTill(undefined); }}
          onSave={handleSave}
        />
      )}
      <ConfirmationModal
        show={!!deletingTill}
        title={t('tills.confirmDeleteTitle')}
        message={t('tills.confirmDeleteMessage', { name: deletingTill?.name })}
        onConfirm={confirmDelete}
        onCancel={() => setDeletingTill(null)}
      />
      <ConfirmationModal
        show={!!assigningTill}
        title={t('tills.confirmAssignmentTitle')}
        message={t('tills.confirmAssignmentMessage', { name: assigningTill?.name })}
        confirmText={t('tills.confirmAndRestart')}
        onConfirm={confirmAssign}
        onCancel={() => setAssigningTill(null)}
      />
    </div>
  );
};