import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '../../components/ui/PageHeader';
import { DataTable, type Column } from '../../components/ui/DataTable';
import { FormModal } from '../../components/ui/FormModal';
import { FormField } from '../../components/ui/FormField';
import ConfirmationModal from '../../components/ConfirmationModal';
import { useToast } from '../../contexts/ToastContext';
import {
  listTenants,
  listAudit,
  createTenant,
  setTenantStatus,
  setAccessUntil,
  resetAdminPassword,
  archiveTenant,
  reactivateTenant,
  listErasureLog,
  type Tenant,
  type AuditEntry,
  type ErasureEntry,
  type NewTenantInput,
} from './platformService';

const DAY_MS = 24 * 60 * 60 * 1000;
const SLUG_PATTERN = /^[a-z0-9-]+$/;

type TenantStatus = 'active' | 'suspended' | 'expired' | 'archived';

const statusOf = (tenant: Tenant, now: Date): TenantStatus => {
  if (tenant.status === 'ARCHIVED') return 'archived';
  if (tenant.status === 'DISABLED') return 'suspended';
  if (tenant.accessUntil && new Date(tenant.accessUntil) < now) return 'expired';
  return 'active';
};

const STATUS_BADGE: Record<TenantStatus, string> = {
  active: 'bg-green-900/50 text-green-300',
  suspended: 'bg-red-900/50 text-red-300',
  expired: 'bg-orange-900/50 text-orange-300',
  archived: 'bg-purple-900/50 text-purple-300',
};

export default function TenantConsole() {
  const { t, i18n } = useTranslation('platform');
  const { addToast } = useToast();

  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [erasure, setErasure] = useState<ErasureEntry[]>([]);
  const [erasureError, setErasureError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [expiringOnly, setExpiringOnly] = useState(false);

  // Modals: which one is open and for which tenant
  const [confirmTenant, setConfirmTenant] = useState<Tenant | null>(null);
  const [accessTenant, setAccessTenant] = useState<Tenant | null>(null);
  const [resetTenant, setResetTenant] = useState<Tenant | null>(null);
  const [archivingTenant, setArchivingTenant] = useState<Tenant | null>(null);
  const [showNewClient, setShowNewClient] = useState(false);

  // Access modal state
  const [accessDays, setAccessDays] = useState('');
  // Reset modal state
  const [resetAdminId, setResetAdminId] = useState<string>('');
  const [newPassword, setNewPassword] = useState('');
  // New client form state
  const emptyForm: NewTenantInput = { name: '', slug: '', timezone: 'Europe/Rome', adminUsername: '', adminPassword: '', adminEmail: '', accessDays: undefined };
  const [newForm, setNewForm] = useState<NewTenantInput>(emptyForm);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setTenants(await listTenants());
    } catch (_err) {
      setError(t('errors.load'));
    } finally {
      setLoading(false);
    }
    // Audit + erasure log are secondary: a failed fetch must not break the tenant list.
    try {
      setAudit(await listAudit());
      setAuditError(null);
    } catch (_err) {
      setAuditError(t('audit.error'));
    }
    try {
      setErasure(await listErasureLog());
      setErasureError(null);
    } catch (_err) {
      setErasureError(t('erasure.error'));
    }
  }, [t]);

  useEffect(() => {
    reload();
  }, [reload]);

  const run = async (action: () => Promise<any>, successMsg: string) => {
    setBusy(true);
    try {
      await action();
      addToast(successMsg, 'success');
      await reload();
      return true;
    } catch (_err) {
      addToast(t('errors.generic'), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  // The archive export is the operator's only copy before the retention sweep
  // anonymizes: download it (before run()'s reload re-renders the console).
  const downloadArchiveExport = (result: { export: Record<string, unknown>; filename: string } | null | undefined) => {
    if (!result) return;
    try {
      const blob = new Blob([JSON.stringify(result.export, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = result.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (_err) {
      addToast(t('errors.generic'), 'error');
    }
  };

  const fmtDate = (value: string | null) =>
    value ? new Date(value).toLocaleDateString(i18n.language || undefined) : '—';

  const now = new Date();

  const query = search.trim().toLowerCase();
  const expiringDays = 7 * DAY_MS;
  const isExpiring = (tenant: Tenant) =>
    tenant.accessUntil !== null &&
    new Date(tenant.accessUntil).getTime() - now.getTime() <= expiringDays;
  const expiringCount = tenants.filter(isExpiring).length;
  const filtered = tenants.filter(
    (tenant) =>
      (!expiringOnly || isExpiring(tenant)) &&
      (!query ||
        tenant.name.toLowerCase().includes(query) ||
        tenant.slug.toLowerCase().includes(query)),
  );

  const fmtDateTime = (value: string) =>
    new Date(value).toLocaleString(i18n.language || undefined);

  const columns: Column<Tenant>[] = [
    {
      key: 'name',
      header: t('columns.name'),
      mobileLabel: t('columns.name'),
      render: (tenant) => (
        <div>
          <div className="font-medium text-slate-100">{tenant.name}</div>
          <div className="text-xs text-slate-500">{tenant.slug}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: t('columns.status'),
      mobileLabel: t('columns.status'),
      render: (tenant) => {
        const status = statusOf(tenant, now);
        return (
          <span className={`px-2 py-1 rounded text-xs font-medium ${STATUS_BADGE[status]}`}>
            {t(`status.${status}`)}
          </span>
        );
      },
    },
    {
      key: 'staff',
      header: t('columns.staff'),
      mobileLabel: t('columns.staff'),
      hideOnMobile: true,
      render: (tenant) => tenant.staffCount,
    },
    {
      key: 'lastUsed',
      header: t('columns.lastUsed'),
      mobileLabel: t('columns.lastUsed'),
      hideOnMobile: true,
      render: (tenant) => fmtDate(tenant.lastUsedAt),
    },
    {
      key: 'accessUntil',
      header: t('columns.accessUntil'),
      mobileLabel: t('columns.accessUntil'),
      hideOnMobile: true,
      render: (tenant) => {
        if (!tenant.accessUntil) return '—';
        const daysLeft = (new Date(tenant.accessUntil).getTime() - now.getTime()) / DAY_MS;
        return (
          <span className={daysLeft < 7 ? 'text-red-400 font-medium' : undefined}>
            {fmtDate(tenant.accessUntil)}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: t('columns.actions'),
      render: (tenant) => {
        const suspended = tenant.status === 'DISABLED';
        const archived = tenant.status === 'ARCHIVED';
        return (
          <div className="flex flex-wrap gap-2">
            {archived ? (
              <button
                className="text-xs px-2 py-1 rounded bg-purple-800 hover:bg-purple-700 text-purple-100"
                disabled={busy}
                onClick={() => setConfirmTenant(tenant)}
              >
                {t('actions.reactivate')}
              </button>
            ) : (
              <>
                <button
                  className="text-xs px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-slate-100"
                  disabled={busy}
                  onClick={() => setConfirmTenant(tenant)}
                >
                  {suspended ? t('actions.reenable') : t('actions.suspend')}
                </button>
                <button
                  className="text-xs px-2 py-1 rounded bg-amber-800 hover:bg-amber-700 text-amber-100"
                  disabled={busy}
                  onClick={() => setArchivingTenant(tenant)}
                >
                  {t('actions.archive')}
                </button>
              </>
            )}
            <button
              className="text-xs px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-slate-100"
              disabled={busy}
              onClick={() => {
                setAccessDays('');
                setAccessTenant(tenant);
              }}
            >
              {t('actions.setAccess')}
            </button>
            <button
              className="text-xs px-2 py-1 rounded bg-slate-700 hover:bg-slate-600 text-slate-100"
              disabled={busy}
              onClick={() => {
                setResetAdminId(tenant.admins[0]?.id != null ? String(tenant.admins[0].id) : '');
                setNewPassword('');
                setResetTenant(tenant);
              }}
            >
              {t('actions.resetPassword')}
            </button>
          </div>
        );
      },
    },
  ];

  const validateNewClient = (): boolean => {
    const errors: Record<string, string> = {};
    if (!newForm.name.trim()) errors.name = t('newClient.required');
    if (!SLUG_PATTERN.test(newForm.slug)) errors.slug = t('newClient.slugInvalid');
    if (!newForm.adminUsername.trim()) errors.adminUsername = t('newClient.required');
    if (!newForm.adminPassword) errors.adminPassword = t('newClient.required');
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  return (
    <div className="min-h-screen bg-slate-900 p-4 md:p-6 text-slate-100">
      <PageHeader
        title={t('title')}
        actions={
          <button className="btn btn-primary" onClick={() => {
            setNewForm(emptyForm);
            setFormErrors({});
            setShowNewClient(true);
          }}>
            {t('newClient.button')}
          </button>
        }
      />

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('search.placeholder')}
          className="bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
        />
        <button
          type="button"
          onClick={() => setExpiringOnly(!expiringOnly)}
          className={`px-3 py-2 rounded text-sm font-medium ${
            expiringOnly ? 'bg-orange-900/50 text-orange-300' : 'bg-slate-800 border border-slate-600 text-slate-300'
          }`}
        >
          {expiringOnly
            ? t('search.expiringCount', { count: expiringCount })
            : t('search.expiring')}
        </button>
      </div>

      <DataTable
        columns={columns}
        rows={filtered}
        rowKey={(tenant) => tenant.id}
        loading={loading}
        error={error}
        onRetry={reload}
        emptyMessage={t('empty')}
      />

      <h2 className="text-lg font-semibold mt-8 mb-3 text-slate-100">{t('audit.sectionTitle')}</h2>
      {auditError ? (
        <p className="text-sm text-red-400">{auditError}</p>
      ) : audit.length === 0 ? (
        <p className="text-sm text-slate-500">{t('audit.empty')}</p>
      ) : (
        <ul className="space-y-1">
          {audit.map((entry) => (
            <li key={entry.id} className="text-sm text-slate-300">
              {fmtDateTime(entry.createdAt)} ·{' '}
              <span className="font-medium text-slate-100">
                {t(`audit.actions.${entry.action}`, entry.action)}
              </span>
              {entry.tenantName ? ` · ${entry.tenantName}` : ''}
              {entry.detail ? ` · ${entry.detail}` : ''}
            </li>
          ))}
        </ul>
      )}

      {/* Erasure tombstones: pseudonymous refs only (never names/emails). */}
      <h2 className="text-lg font-semibold mt-8 mb-3 text-slate-100">{t('erasure.sectionTitle')}</h2>
      {erasureError ? (
        <p className="text-sm text-red-400">{erasureError}</p>
      ) : erasure.length === 0 ? (
        <p className="text-sm text-slate-500">{t('erasure.empty')}</p>
      ) : (
        <ul className="space-y-1">
          {erasure.map((entry) => (
            <li key={entry.id} className="text-sm text-slate-300">
              {fmtDateTime(entry.erasedAt)} ·{' '}
              <span className="font-medium text-slate-100">{t(`erasure.scope.${entry.scope}`, entry.scope)}</span>
              {' · '}
              <code className="text-xs text-slate-400">{entry.pseudonymousRef}</code>
              {entry.performedBy ? ` · ${entry.performedBy}` : ''}
            </li>
          ))}
        </ul>
      )}

      {/* Suspend / re-enable / reactivate confirmation */}
      <ConfirmationModal
        show={!!confirmTenant}
        title={
          confirmTenant?.status === 'ARCHIVED' ? t('confirm.reactivateTitle')
          : confirmTenant?.status === 'DISABLED' ? t('confirm.enableTitle')
          : t('confirm.suspendTitle')
        }
        message={
          confirmTenant
            ? t(
                confirmTenant.status === 'ARCHIVED' ? 'confirm.reactivateMsg'
                : confirmTenant.status === 'DISABLED' ? 'confirm.enableMsg'
                : 'confirm.suspendMsg',
                { name: confirmTenant.name },
              )
            : ''
        }
        confirmButtonType={confirmTenant?.status === 'DISABLED' || confirmTenant?.status === 'ARCHIVED' ? 'primary' : 'danger'}
        disabled={busy}
        onCancel={() => setConfirmTenant(null)}
        onConfirm={async () => {
          if (!confirmTenant) return;
          const target = confirmTenant;
          const mode = target.status === 'ARCHIVED' ? 'reactivate' : target.status === 'DISABLED' ? 'enable' : 'suspend';
          setConfirmTenant(null);
          if (mode === 'reactivate') {
            await run(() => reactivateTenant(target.id), t('toasts.reactivated'));
          } else {
            await run(
              () => setTenantStatus(target.id, mode === 'enable' ? 'ACTIVE' : 'DISABLED'),
              t(mode === 'enable' ? 'toasts.reenabled' : 'toasts.suspended'),
            );
          }
        }}
      />

      {/* Archive confirmation — export-first + retention semantics */}
      <ConfirmationModal
        show={!!archivingTenant}
        title={t('archive.title', { name: archivingTenant?.name ?? '' })}
        message={t('archive.msg', { name: archivingTenant?.name ?? '' })}
        confirmButtonType="danger"
        disabled={busy}
        onCancel={() => setArchivingTenant(null)}
        onConfirm={async () => {
          if (!archivingTenant) return;
          const target = archivingTenant;
          setArchivingTenant(null);
          await run(async () => {
            const result = await archiveTenant(target.id);
            downloadArchiveExport(result);
          }, t('toasts.archived'));
        }}
      />

      {/* Set access expiry */}
      {accessTenant && (
        <FormModal
          title={t('access.title', { name: accessTenant.name })}
          onClose={() => setAccessTenant(null)}
          submitting={busy}
          submitLabel={t('access.save')}
          onSubmit={async (e) => {
            e.preventDefault();
            const days = parseInt(accessDays, 10);
            if (!Number.isFinite(days) || days < 1) {
              addToast(t('access.invalidDays'), 'error');
              return;
            }
            const until = new Date(Date.now() + days * DAY_MS).toISOString();
            setAccessTenant(null);
            await run(() => setAccessUntil(accessTenant.id, until), t('toasts.accessSet'));
          }}
        >
          <FormField label={t('access.days')} htmlFor="access-days">
            <input
              id="access-days"
              type="number"
              min={1}
              value={accessDays}
              onChange={(e) => setAccessDays(e.target.value)}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
            />
            <p className="text-xs text-slate-500 mt-1">{t('access.daysHint')}</p>
          </FormField>
          {accessTenant.accessUntil && (
            <button
              type="button"
              className="btn btn-secondary w-full mt-4"
              disabled={busy}
              onClick={async () => {
                setAccessTenant(null);
                await run(
                  () => setAccessUntil(accessTenant.id, null),
                  t('toasts.accessRemoved'),
                );
              }}
            >
              {t('access.remove')}
            </button>
          )}
        </FormModal>
      )}

      {/* Reset an admin password */}
      {resetTenant && (
        <FormModal
          title={t('reset.title', { name: resetTenant.name })}
          onClose={() => setResetTenant(null)}
          submitting={busy}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!resetAdminId || !newPassword) {
              addToast(t('reset.required'), 'error');
              return;
            }
            setResetTenant(null);
            await run(
              () => resetAdminPassword(resetTenant.id, resetAdminId, newPassword),
              t('toasts.passwordReset'),
            );
          }}
        >
          <FormField label={t('reset.admin')} htmlFor="reset-admin">
            <select
              id="reset-admin"
              value={resetAdminId}
              onChange={(e) => setResetAdminId(e.target.value)}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
            >
              {resetTenant.admins.length === 0 && <option value="">{t('reset.noAdmins')}</option>}
              {resetTenant.admins.map((admin) => (
                <option key={admin.id} value={String(admin.id)}>
                  {admin.name || admin.username} ({admin.email})
                </option>
              ))}
            </select>
          </FormField>
          <FormField label={t('reset.newPassword')} htmlFor="reset-password">
            <input
              id="reset-password"
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
              autoComplete="new-password"
            />
          </FormField>
        </FormModal>
      )}

      {/* New client */}
      {showNewClient && (
        <FormModal
          title={t('newClient.title')}
          onClose={() => setShowNewClient(false)}
          submitting={busy}
          maxWidth="lg"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!validateNewClient()) return;
            const payload: NewTenantInput = {
              ...newForm,
              accessDays: newForm.accessDays && newForm.accessDays > 0 ? newForm.accessDays : undefined,
            };
            setShowNewClient(false);
            const ok = await run(() => createTenant(payload), t('toasts.clientCreated'));
            if (!ok) setShowNewClient(true);
          }}
        >
          <FormField label={t('newClient.name')} htmlFor="nc-name" error={formErrors.name}>
            <input
              id="nc-name"
              value={newForm.name}
              onChange={(e) => setNewForm({ ...newForm, name: e.target.value })}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
            />
          </FormField>
          <FormField label={t('newClient.slug')} htmlFor="nc-slug" error={formErrors.slug}>
            <input
              id="nc-slug"
              value={newForm.slug}
              onChange={(e) => setNewForm({ ...newForm, slug: e.target.value })}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
            />
            <p className="text-xs text-slate-500 mt-1">{t('newClient.slugHint')}</p>
          </FormField>
          <FormField label={t('newClient.timezone')} htmlFor="nc-timezone">
            <input
              id="nc-timezone"
              value={newForm.timezone}
              onChange={(e) => setNewForm({ ...newForm, timezone: e.target.value })}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
            />
          </FormField>
          <FormField label={t('newClient.adminUsername')} htmlFor="nc-admin-username" error={formErrors.adminUsername}>
            <input
              id="nc-admin-username"
              value={newForm.adminUsername}
              onChange={(e) => setNewForm({ ...newForm, adminUsername: e.target.value })}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
            />
          </FormField>
          <FormField label={t('newClient.adminPassword')} htmlFor="nc-admin-password" error={formErrors.adminPassword}>
            <input
              id="nc-admin-password"
              type="password"
              value={newForm.adminPassword}
              onChange={(e) => setNewForm({ ...newForm, adminPassword: e.target.value })}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
              autoComplete="new-password"
            />
          </FormField>
          <FormField label={t('newClient.adminEmail')} htmlFor="nc-admin-email">
            <input
              id="nc-admin-email"
              type="email"
              value={newForm.adminEmail}
              onChange={(e) => setNewForm({ ...newForm, adminEmail: e.target.value })}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
            />
          </FormField>
          <FormField label={t('newClient.accessDays')} htmlFor="nc-access-days">
            <input
              id="nc-access-days"
              type="number"
              min={1}
              value={newForm.accessDays ?? ''}
              onChange={(e) => setNewForm({ ...newForm, accessDays: e.target.value ? parseInt(e.target.value, 10) : undefined })}
              className="w-full bg-slate-800 border border-slate-600 rounded px-3 py-2 text-slate-100"
            />
            <p className="text-xs text-slate-500 mt-1">{t('newClient.accessDaysHint')}</p>
          </FormField>
        </FormModal>
      )}
    </div>
  );
}
