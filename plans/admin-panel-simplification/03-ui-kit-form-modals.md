# Phase 3 — UI Kit: FormModal / FormField / PageHeader / EmptyState + Modal Migration

**Outcome:** One shared modal shell replaces the 12 hand-rolled copies; every page gets the same header pattern (title + description + "+ New" action). Esc-to-close and overlay-click-to-close become standard.

## 1. `frontend/components/ui/FormModal.tsx`

```tsx
import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

type FormModalWidth = 'xs' | 'md' | 'lg' | 'xl';

interface FormModalProps {
  title: string;
  onSubmit: (e: React.FormEvent) => void | Promise<void>;
  onClose: () => void;
  submitting?: boolean;
  submitLabel?: string;
  hideSubmit?: boolean;          // read-only variant (detail modals)
  maxWidth?: FormModalWidth;
  children: React.ReactNode;
}

export function FormModal({
  title, onSubmit, onClose, submitting = false,
  submitLabel, hideSubmit = false, maxWidth = 'md', children,
}: FormModalProps) {
  const { t } = useTranslation('common');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, submitting]);

  const width: Record<FormModalWidth, string> = {
    xs: 'max-w-xs', md: 'max-w-md', lg: 'max-w-2xl', xl: 'max-w-4xl',
  }[maxWidth];

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-70 flex items-center justify-center z-50 p-4"
      onClick={(e) => { if (e.target === e.currentTarget && !submitting) onClose(); }}
    >
      <form
        onSubmit={onSubmit}
        className={`bg-slate-900 rounded-lg shadow-xl w-full ${width} max-h-[90vh] flex flex-col border border-slate-700`}
      >
        <header className="px-6 pt-6 pb-4 border-b border-slate-700">
          <h3 className="text-xl font-bold text-amber-400">{title}</h3>
        </header>
        <div className="p-6 overflow-y-auto flex-grow space-y-4">{children}</div>
        {!hideSubmit && (
          <footer className="px-6 py-4 border-t border-slate-700 flex justify-end gap-2">
            <button type="button" onClick={onClose} className="btn btn-secondary" disabled={submitting}>
              {t('buttons.cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? t('buttons.saving') : (submitLabel ?? t('buttons.save'))}
            </button>
          </footer>
        )}
      </form>
    </div>
  );
}
```

## 2. `frontend/components/ui/FormField.tsx`

```tsx
import React from 'react';

interface FormFieldProps {
  label: string;
  htmlFor?: string;
  error?: string;
  children: React.ReactNode;
}

export function FormField({ label, htmlFor, error, children }: FormFieldProps) {
  return (
    <div>
      <label htmlFor={htmlFor} className="block text-sm text-slate-400">{label}</label>
      <div className="mt-1">{children}</div>
      {error && (
        <p className="text-red-400 text-xs mt-1" role="alert">{error}</p>
      )}
    </div>
  );
}
```

## 3. `frontend/components/ui/PageHeader.tsx`

```tsx
import React from 'react';

interface PageHeaderProps {
  title: string;
  description?: string;
  actions?: React.ReactNode;   // e.g. "+ New" button
  children?: React.ReactNode;  // e.g. AdminTabs
}

export function PageHeader({ title, description, actions, children }: PageHeaderProps) {
  return (
    <div className="mb-6">
      <div className="flex flex-wrap gap-3 justify-between items-center">
        <div>
          <h1 className="text-xl md:text-2xl font-bold text-slate-100">{title}</h1>
          {description && <p className="text-sm text-slate-400 mt-1">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children && <div className="mt-4">{children}</div>}
    </div>
  );
}
```

## 4. `frontend/components/ui/EmptyState.tsx`

```tsx
import React from 'react';

interface EmptyStateProps {
  message: string;
  action?: React.ReactNode;   // optional CTA (e.g. "+ New" when list is empty)
}

export function EmptyState({ message, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-12 gap-3 text-center">
      <svg className="w-10 h-10 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
          d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
      </svg>
      <p className="text-slate-500">{message}</p>
      {action}
    </div>
  );
}
```

## 5. Modal migration (mechanical, page by page)

Migration checklist — each keeps its fields/validation/submit logic, only the shell changes:

| File | Modal(s) | Notes |
|---|---|---|
| `TillManagement.tsx` | `TillModal` | reference example below |
| `UserManagement.tsx` | `UserModal` | |
| `CategoryManagement.tsx` | `CategoryModal` | has till-visibility checkboxes |
| `StockItemManagement.tsx` | `StockItemModal` | units/type/thresholds |
| `ProductManagement.tsx` | `ProductModal` | variants, theme color picker — use `maxWidth="lg"` |
| `TableManagement.tsx` | `RoomModal`, `TableModal` | |
| `InventoryManagement.tsx` | `AdjustmentModal` | |
| `CostManagementPanel.tsx` | `UpdateCostModal` | |
| `TaxRateManagement.tsx` | inline modal | |
| `CustomerManagement.tsx` | `CustomerForm` shell | form body stays, shell becomes FormModal |
| `ReceiptManagement.tsx` | detail modal | read-only variant: `hideSubmit` |
| `DailyClosingSummaryView.tsx` | `DailyClosingDetailsModal` | read-only variant: `hideSubmit` |

### Example — `TillModal` after migration (~30 lines saved, identical behavior)

```tsx
const TillModal: React.FC<TillModalProps> = ({ till, onClose, onSave }) => {
  const { t } = useTranslation('admin');
  const [name, setName] = useState(till?.name || '');
  const [errors, setErrors] = useState<Record<string, string>>({});

  // validateForm unchanged
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm()) return;
    await tillApi.saveTill({ id: till?.id, name });
    onSave();
  };

  return (
    <FormModal title={till ? t('tills.editTill') : t('tills.addTill')}
               onSubmit={handleSubmit} onClose={onClose}>
      <FormField label={t('tills.tillName')} htmlFor="till-name" error={errors.name}>
        <VKeyboardInput
          id="till-name" k-type="full" type="text" value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (errors.name) setErrors({});
          }}
          className={`w-full p-3 bg-slate-800 border rounded-md ${errors.name ? 'border-red-500' : 'border-slate-700'}`}
          autoFocus required
        />
      </FormField>
    </FormModal>
  );
};
```

## 6. PageHeader adoption

Every management page replaces its ad-hoc `<div className="flex justify-between ..."><h3>…</h3><button>+ New</button></div>` with:

```tsx
<PageHeader
  title={t('tills.manageAllTills')}
  description={t('tills.reassignHint')}
  actions={<button onClick={openCreate} className="btn btn-primary">{t('tills.addTill')}</button>}
/>
```

Applied to: Products, Categories, Users, Customers, Tills, Stock Items, Tables, Receipts, Transactions, Daily Closings, and the hub views (Analytics/Inventory show the tab bar via PageHeader `children`).

## 7. Verification

```bash
cd frontend && npx tsc --noEmit && npm run lint && npm run build && npm test
git grep -l "fixed inset-0 bg-black bg-opacity-70" frontend/components -- ':!frontend/components/ui/FormModal.tsx'
# → should return only non-form overlays (PaymentModal, ConfirmationModal etc. — intentionally not migrated)
```
Manual: open/close every CRUD modal, verify Esc + overlay-click close, verify submit still validates and saves.
