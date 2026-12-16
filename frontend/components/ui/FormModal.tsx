import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

type FormModalWidth = 'xs' | 'md' | 'lg' | 'xl' | 'full';

interface FormModalProps {
  title: string;
  onSubmit?: (e: React.FormEvent) => void | Promise<void>;
  onClose: () => void;
  submitting?: boolean;
  submitLabel?: string;
  hideSubmit?: boolean;
  maxWidth?: FormModalWidth;
  /** Disable native browser form validation. Defaults to true since forms implement custom validation. */
  noValidate?: boolean;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

const WIDTHS: Record<FormModalWidth, string> = {
  xs: 'max-w-xs',
  md: 'max-w-md',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  full: 'max-w-none w-full h-full',
};

export function FormModal({
  title,
  onSubmit,
  onClose,
  submitting = false,
  submitLabel,
  hideSubmit = false,
  maxWidth = 'md',
  noValidate = true,
  footer,
  children,
}: FormModalProps) {
  const { t } = useTranslation('common');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, submitting]);

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <form
        noValidate={noValidate}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit?.(e);
        }}
        className={`bg-slate-900 shadow-xl w-full flex flex-col ${
          maxWidth === 'full'
            ? 'max-w-none h-full max-h-none rounded-none border-0' // WIDTHS.full, without the boxed-modal styling it must override
            : `rounded-lg border border-slate-700 max-h-[90vh] ${WIDTHS[maxWidth]}`
        }`}
      >
        <header className="px-6 pt-6 pb-4 border-b border-slate-700">
          <h3 className="text-xl font-bold text-amber-400">{title}</h3>
        </header>
        <div className="p-6 overflow-y-auto flex-grow space-y-4">{children}</div>
        {footer ? (
          <div className="px-6 py-4 border-t border-slate-700">{footer}</div>
        ) : !hideSubmit ? (
          <footer className="px-6 py-4 border-t border-slate-700 flex justify-end gap-2">
            <button type="button" onClick={onClose} className="btn btn-secondary" disabled={submitting}>
              {t('buttons.cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? t('buttons.saving') : (submitLabel ?? t('buttons.save'))}
            </button>
          </footer>
        ) : null}
      </form>
    </div>
  );
}
