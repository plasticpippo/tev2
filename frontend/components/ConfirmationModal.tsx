import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

interface ConfirmationModalProps {
  show: boolean;
  /** Optional: when omitted only the message renders */
  title?: string;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmText?: string | React.ReactNode;
  cancelText?: string;
  confirmButtonType?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  /** Optional inline error rendered above the buttons (e.g. a refused delete) */
  error?: string | null;
}

const ConfirmationModal: React.FC<ConfirmationModalProps> = ({
  show,
  title,
  message,
  onConfirm,
  onCancel,
  confirmText,
  cancelText,
  confirmButtonType = 'danger',
  disabled = false,
  error
}) => {
  const { t } = useTranslation();
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Esc and backdrop both count as cancel. Real document-level handlers: the
  // kiosk context had fail-silent window.confirm issues, so this modal must
  // not rely on native dialog semantics.
  useEffect(() => {
    if (!show) return;
    cancelRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [show, onCancel]);

  if (!show) return null;

  const getConfirmButtonClass = () => {
    switch (confirmButtonType) {
      case 'primary':
        return 'bg-blue-600 hover:bg-blue-700';
      case 'secondary':
        return 'bg-bg-tertiary hover:bg-slate-700';
      case 'danger':
      default:
        return 'bg-accent-danger hover:bg-red-700';
    }
  };

  // Use translated defaults if not provided
  const confirmLabel = confirmText ?? t('buttons.confirm');
  const cancelLabel = cancelText ?? t('buttons.cancel');

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50"
      onClick={onCancel}
      data-testid="confirmation-backdrop"
    >
      <div className="bg-bg-primary rounded-lg p-spacing-xl w-full max-w-sm sm:max-w-md" onClick={(e) => e.stopPropagation()}>
        {title && <h3 className="text-xl font-bold mb-4 text-amber-400">{title}</h3>}
        <p className="mb-4 text-slate-200">{message}</p>
        {error && (
          <div className="bg-red-900 text-red-100 rounded-md p-3 mb-3">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2">
<button
ref={cancelRef}
onClick={onCancel}
className="bg-slate-600 hover:bg-slate-700 text-white py-2 px-4 min-h-11 rounded"
>
{cancelLabel}
</button>
<button
onClick={onConfirm}
disabled={disabled}
className={`${getConfirmButtonClass()} text-white py-2 px-4 min-h-11 rounded ${disabled ? 'opacity-75 cursor-not-allowed' : ''}`}
>
{confirmLabel}
</button>
        </div>
      </div>
    </div>
  );
};

export default ConfirmationModal;
