import { db } from '../db';
import { runAsTenant } from './tenantContext';
import { TENANT_MODELS } from '../tenancy/prismaTenantExtension';
import { getTenantById } from './tenantService';
import { logInfo } from '../utils/logger';

/**
 * Tenant-scoped export: one JSON document of a tenant's own rows. Single
 * source of truth for the model list is TENANT_MODELS (the tenant extension's
 * static list) — client property = model name with a lowercased first letter.
 * Reads go through the tenant-scoped `db` proxy inside runAsTenant, so each
 * findMany() is automatically scoped to the target tenant — never raw
 * prisma/$queryRaw here.
 */
export const TENANT_EXPORT_MODELS = (TENANT_MODELS as readonly string[]).map(
  (name) => name.charAt(0).toLowerCase() + name.slice(1)
);

export interface TenantExport {
  /** model → rows; `_skipped` lists models that failed (skipped, not fatal). */
  data: Record<string, unknown>;
  skipped: string[];
  /** Download filename; carries the tenant's PUBLIC id (Int id fallback). */
  filename: string;
}

/**
 * Build the export for one tenant by id. Runs under runAsTenant(tenantId), so
 * it works both from the tenant's own request context and from the platform
 * control plane (POST /api/platform/tenants/:id/export, /archive).
 */
export const buildTenantExport = async (tenantId: number, correlationId?: string): Promise<TenantExport> =>
  runAsTenant(tenantId, async () => {
    const data: Record<string, unknown> = {};
    const skipped: string[] = [];

    // Promise.all per chunk so every model is queried but the fan-out stays
    // bounded within one request. A failing model is skipped, not fatal.
    const CHUNK = 8;
    for (let i = 0; i < TENANT_EXPORT_MODELS.length; i += CHUNK) {
      await Promise.all(TENANT_EXPORT_MODELS.slice(i, i + CHUNK).map(async (model) => {
        try {
          data[model] = await (db as any)[model].findMany();
        } catch {
          skipped.push(model);
        }
      }));
    }
    if (skipped.length) data._skipped = skipped;

    logInfo('Tenant-scoped backup export created', {
      correlationId,
      tenantId,
      models: TENANT_EXPORT_MODELS.length - skipped.length,
      skipped: skipped.length,
    });

    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    // Filename carries the tenant's PUBLIC id; Int id only as a pre-merge fallback.
    const tenantPublicId = (await getTenantById(tenantId))?.publicId ?? String(tenantId);
    const filename = `assopos-${tenantPublicId}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;

    return { data, skipped, filename };
  });
