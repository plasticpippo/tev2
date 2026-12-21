import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Settings } from '@shared/types';
import ConfirmationModal from './ConfirmationModal';
import { createDailyClosing } from '../services/dailyClosingService';
import { useToast } from '../contexts/ToastContext';
import { formatDate } from '../utils/formatting';

interface DailyClosingButtonProps {
  settings: Settings;
  /** User publicId (UUID string) */
  userId: string;
  userName: string;
  disabled?: boolean;
}

export const DailyClosingButton: React.FC<DailyClosingButtonProps> = ({ settings: _settings, userId, userName: _userName, disabled = false }) => {
  const { t } = useTranslation('admin');
  const { addToast } = useToast();
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleManualClose = async () => {
    setIsProcessing(true);
    setSuccessMessage(null);
    try {
      // Call the new API endpoint to create a daily closing
      const result = await createDailyClosing(new Date().toISOString(), userId);
      setIsConfirmModalOpen(false);
      setSuccessMessage(t('dailyClosing.successMessage', { date: formatDate(result.closedAt) }));
    } catch (error) {
      console.error('Error creating daily closing:', error);
      // Terminal failure: surface it as a toast like the other modals do, and
      // close the confirm dialog instead of leaving it open behind a blocking
      // alert. A 409 with existingClosedAt means the day is already closed.
      setIsConfirmModalOpen(false);
      const details = (error as { details?: { existingClosedAt?: string } }).details;
      if (details?.existingClosedAt) {
        addToast(t('dailyClosing.alreadyClosed', { time: formatDate(details.existingClosedAt) }), 'error');
      } else {
        addToast(t('dailyClosing.errorMessage'), 'error');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <>
      <div className="w-full">
        <button
          onClick={() => setIsConfirmModalOpen(true)}
          disabled={disabled || isProcessing}
          className={`w-full bg-amber-600 hover:bg-amber-500 text-white font-bold py-3 rounded-md transition ${
            disabled || isProcessing ? 'opacity-50 cursor-not-allowed' : ''
          }`}
        >
          {isProcessing ? t('dailyClosing.processing') : t('dailyClosing.closeCurrentBusinessDay')}
        </button>
        
        {successMessage && (
          <div className="mt-2 p-2 bg-green-100 text-green-800 rounded-md text-sm">
            {successMessage}
          </div>
        )}
      </div>

      <ConfirmationModal
        show={isConfirmModalOpen}
        title={t('dailyClosing.confirmTitle')}
        message={t('dailyClosing.confirmMessage')}
        confirmText={t('dailyClosing.confirmButton')}
        onConfirm={handleManualClose}
        onCancel={() => setIsConfirmModalOpen(false)}
      />
    </>
  );
};