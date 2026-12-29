import { Router, Request, Response } from 'express';
import { spawn, execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';
import { backupUpload } from '../middleware/upload';
import { logError, logInfo } from '../utils/logger';
import { db } from '../db';
import { getTenantContext, runAsTenant } from '../services/tenantContext';
import { buildTenantExport } from '../services/tenantExport';
import { listActiveTenants } from '../services/tenantList';
import '../types';

const execFileAsync = promisify(execFile);
export const backupRouter = Router();

// CLOUD_MODE=1 gates the entire backup surface: cloud mode tenants get their
// backups from ops (nightly pg_dump on the host), not from app endpoints.
// Applies to every route on this router, including /cloud/*.
//
// Read PER REQUEST (not captured at import) so tests can toggle CLOUD_MODE and
// so the tenant-scoped manual export below can be exempted: /local and
// /local/full dump the whole shared DB and would leak every tenant — those
// stay 501 in cloud mode. /local/tenant-export streams only the calling
// tenant's own rows and is the cloud-mode manual backup.
backupRouter.use((req, res, next) => {
  if (process.env.CLOUD_MODE === '1' && req.path !== '/local/tenant-export') {
    return res.status(501).json({ error: 'backup endpoints disabled in cloud mode' });
  }
  next();
});

// GET /api/backup/local/tenant-export — manual backup for cloud tenants:
// one JSON document of the calling tenant's own data. Allowed in CLOUD_MODE
// (exempted from the 501 gate above). The export body lives in
// services/tenantExport.ts (shared with the platform export/archive routes).
backupRouter.get('/local/tenant-export', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const tenantId = getTenantContext();
  const { data, filename } = await buildTenantExport(tenantId, (req as any).correlationId);
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename=${filename}`);
  res.json(data);
});

const SCRIPTS_DIR = path.join(process.cwd(), 'scripts');
const BACKUPS_DIR = path.join(process.cwd(), 'backups');

type JobStatus = 'pending' | 'running' | 'success' | 'failed';

const JOB_TTL_MS = 60 * 60 * 1000;

// Jobs live in the backup_jobs table (stateless backend: job state survives
// container restarts). Per-job DB writes are chained so appended output lines
// land in call order; callers keep the old fire-and-forget ergonomics.
const jobWriteChains = new Map<string, Promise<void>>();

const enqueueJobWrite = (jobId: string, write: () => Promise<unknown>): void => {
  const prev = jobWriteChains.get(jobId) ?? Promise.resolve();
  const next: Promise<void> = prev
    .then(write)
    .then(() => undefined)
    .catch((err) => {
      logError(`BackupJob DB write failed for ${jobId}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(() => {
      if (jobWriteChains.get(jobId) === next) jobWriteChains.delete(jobId);
    });
  jobWriteChains.set(jobId, next);
};

const generateJobId = (): string => {
  return `job_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
};

// In-process job metadata: lets updateJobStatus recreate the row when a
// mid-job restore DROPs backup_jobs (pg_dump --clean / tar.gz DROP DATABASE).
const jobMetaById = new Map<string, { type: 'backup' | 'restore'; tenantId: number }>();

const createJob = (type: 'backup' | 'restore'): { id: string } => {
  const job = { id: generateJobId(), tenantId: getTenantContext() };
  jobMetaById.set(job.id, { type, tenantId: job.tenantId });
  enqueueJobWrite(job.id, () =>
    db.backupJob.create({ data: { tenantId: job.tenantId, id: job.id, type, status: 'pending' } })
  );
  return job;
};

const updateJobStatus = (jobId: string, status: JobStatus, output?: string, error?: string) => {
  enqueueJobWrite(jobId, async () => {
    let existing = await db.backupJob.findUnique({ where: { id: jobId } });
    if (!existing) {
      // The row was dropped mid-job (restore wipes backup_jobs via --clean /
      // DROP DATABASE); recreate it so later status updates are not silently
      // lost and the job does not 404 forever.
      const meta = jobMetaById.get(jobId);
      if (!meta) return;
      existing = await db.backupJob.create({
        data: { id: jobId, type: meta.type, tenantId: meta.tenantId, status },
      });
    }
    await db.backupJob.update({
      where: { id: jobId },
      data: {
        status,
        ...(output !== undefined ? { output: (existing.output ?? '') + output + '\n' } : {}),
        ...(error !== undefined ? { error } : {}),
        ...((status === 'success' || status === 'failed') ? { completedAt: new Date() } : {}),
      },
    });
  });
};

// Reaper: in CLOUD_MODE the whole backup surface is 501-gated above, so a
// cleanup timer for a disabled feature would only crash (it deletes via the
// fail-closed proxy with no tenant context) — don't start it. Non-cloud mode
// has no ALS context either, so fan the delete out per active tenant
// (listActiveTenants falls back to [1] pre-merge / single-tenant).
const jobReaper: NodeJS.Timeout | null =
  process.env.CLOUD_MODE === '1'
    ? null
    : setInterval(() => {
        void (async () => {
          const cutoff = new Date(Date.now() - JOB_TTL_MS);
          const where = {
            status: { in: ['success', 'failed'] },
            completedAt: { lt: cutoff },
          };
          const tenants = await listActiveTenants();
          for (const t of tenants) {
            await runAsTenant(t.id, () => db.backupJob.deleteMany({ where })).catch(() => {
              /* ignore reaper failures */
            });
          }
        })();
      }, 5 * 60 * 1000);
// Don't let the reaper hold the event loop open (jest workers, scripts).
jobReaper?.unref();

export function stopBackupJobReaper(): void {
  if (jobReaper) clearInterval(jobReaper);
}

const getScheduleData = async () => {
  try {
    const { stdout } = await execFileAsync('crontab', ['-l']);
    const lines = stdout.trim().split('\n');
    const backupLine = lines.find(line => line.includes('AssoPOS-cloud-backup'));
    if (!backupLine) {
      return { enabled: false, hour: 4, compress: false };
    }
    const parts = backupLine.trim().split(/\s+/);
    const hour = parseInt(parts[1], 10);
    const compress = backupLine.includes('--compress');
    return { enabled: true, hour: isNaN(hour) ? 4 : hour, compress };
  } catch {
    return { enabled: false, hour: 4, compress: false };
  }
};

const updateSchedule = async (enabled: boolean, hour: number, compress: boolean) => {
  if (typeof enabled !== 'boolean') {
    throw new Error('enabled must be a boolean');
  }
  if (typeof hour !== 'number' || !Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error('hour must be an integer between 0 and 23');
  }
  if (typeof compress !== 'boolean') {
    throw new Error('compress must be a boolean');
  }

  const currentCrontab = await execFileAsync('crontab', ['-l']).then(({ stdout }) => stdout).catch(() => '');
  const lines = currentCrontab.trim().split('\n').filter(line => !line.includes('AssoPOS-cloud-backup'));

  if (enabled) {
    const compressFlag = compress ? '--compress' : '';
    const backupLine = `0 ${hour} * * * bash ${SCRIPTS_DIR}/backup.sh --cloud ${compressFlag} # AssoPOS-cloud-backup`;
    lines.push(backupLine);
  }

  const newCrontab = lines.join('\n');
  const tmpFile = path.join(os.tmpdir(), `crontab_${Date.now()}`);
  await fs.writeFile(tmpFile, newCrontab, { mode: 0o600 });
  await execFileAsync('crontab', [tmpFile]);
  await fs.unlink(tmpFile);
};

backupRouter.post('/local', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);

  let dumpPath: string | null = null;

  try {
    const databaseUrl = process.env.DATABASE_URL;

    if (!databaseUrl) {
      return res.status(500).json({ error: t('errors:settings.databaseConfigNotFound') });
    }

    const urlMatch = databaseUrl.match(/postgresql:\/\/([^:]+):([^@]+)@([^:]+):(\d+)\/([^?]+)/);

    if (!urlMatch) {
      return res.status(500).json({ error: t('errors:settings.invalidDatabaseConfig') });
    }

    const [, user, password, host, port, database] = urlMatch;

    const sanitizeParam = (param: string, _name: string): string | null => {
      if (!param || !/^[a-zA-Z0-9_.-]+$/.test(param)) {
        return null;
      }
      return param;
    };

    const safeUser = sanitizeParam(user, 'username');
    const safeHost = sanitizeParam(host, 'host');
    const safePort = sanitizeParam(port, 'port');
    const safeDatabase = sanitizeParam(database, 'database');

    if (!safeUser || !safeHost || !safePort || !safeDatabase) {
      return res.status(500).json({ error: t('errors:settings.invalidDatabaseConfig') });
    }

    const env = { ...process.env, PGPASSWORD: password };

    const pgDumpArgs = [
      '-h', safeHost,
      '-p', safePort,
      '-U', safeUser,
      '-d', safeDatabase,
      '--format=p',
      '--clean',
      '--if-exists',
      '--no-owner',
      '--no-privileges'
    ];

    // Stream the dump through a temp file instead of one JS string: buffering
    // the whole pg_dump output in the heap OOMs under the 256MB limit.
    dumpPath = path.join(os.tmpdir(), `db_backup_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.sql`);

    const { stderr, exitCode } = await new Promise<{ stderr: string; exitCode: number }>((resolve, reject) => {
      const dump = spawn('pg_dump', pgDumpArgs, { env });
      const dumpStream = require('fs').createWriteStream(dumpPath!);
      let stderr = '';

      dump.stdout.pipe(dumpStream);
      dump.stderr.on('data', (data) => {
        stderr += data.toString();
      });
      dump.on('close', (code) => {
        resolve({ stderr, exitCode: code ?? 1 });
      });
      dump.on('error', (err) => {
        reject(err);
      });
      dumpStream.on('error', (err: Error) => {
        reject(err);
      });
    });

    if (exitCode !== 0) {
      logError(`pg_dump failed with exit code ${exitCode}: ${stderr}`, { correlationId: (req as any).correlationId });
      return res.status(500).json({ error: t('errors:settings.backupFailed') });
    }

    logInfo('Database backup created successfully', { correlationId: (req as any).correlationId });

    const stats = await fs.stat(dumpPath);
    res.setHeader('Content-Type', 'application/sql');
    res.setHeader('Content-Disposition', 'attachment; filename=database_backup.sql');
    res.setHeader('Content-Length', stats.size);

    const fileStream = require('fs').createReadStream(dumpPath);
    fileStream.pipe(res);
    // Drain the response before the finally below unlinks the temp file.
    await new Promise<void>((resolve, reject) => {
      res.on('finish', resolve);
      res.on('close', resolve);
      fileStream.on('error', reject);
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logError(errorMessage, {
      correlationId: (req as any).correlationId,
    });
    if (!res.headersSent) {
      res.status(500).json({ error: t('errors:settings.backupFailed') });
    }
  } finally {
    try {
      if (dumpPath) await fs.unlink(dumpPath);
    } catch { /* ignore */ }
  }
});

backupRouter.post('/local/full', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);

  let stagingDir: string | null = null;
  let dumpPath: string | null = null;
  let archivePath: string | null = null;

  try {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      return res.status(500).json({ error: t('errors:settings.databaseConfigNotFound') });
    }

    const dbConfig = parseDatabaseUrl(databaseUrl);
    if (!dbConfig) {
      return res.status(500).json({ error: t('errors:settings.invalidDatabaseConfig') });
    }

    const { user, password, host, port, database } = dbConfig;

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const timestamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}_${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
    const archiveName = `assopos_full_${timestamp}.tar.gz`;
    const backupDir = BACKUPS_DIR;
    await fs.mkdir(backupDir, { recursive: true });

    dumpPath = path.join(backupDir, `db_backup_${timestamp}.sql`);
    stagingDir = path.join(backupDir, `_full_staging_${timestamp}`);

    const env = { ...process.env, PGPASSWORD: password };
    const pgDumpArgs = [
      '-h', host, '-p', port, '-U', user, '-d', database,
      '--format=p', '--clean', '--if-exists', '--no-owner', '--no-privileges',
    ];

    const dumpResult = await new Promise<{ exitCode: number; stderr: string }>((resolve, reject) => {
      const dump = spawn('pg_dump', pgDumpArgs, { env });
      const dumpStream = require('fs').createWriteStream(dumpPath!);
      let stderr = '';
      dump.stdout.pipe(dumpStream);
      dump.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
      dump.on('close', (code: number | null) => resolve({ exitCode: code ?? 1, stderr }));
      dump.on('error', reject);
      dumpStream.on('error', reject);
    });

    if (dumpResult.exitCode !== 0) {
      logError(`pg_dump failed with exit code ${dumpResult.exitCode}: ${dumpResult.stderr}`, { correlationId: (req as any).correlationId });
      return res.status(500).json({ error: t('errors:settings.backupFailed') });
    }

    await fs.rm(stagingDir, { recursive: true, force: true });
    await fs.mkdir(path.join(stagingDir, 'database'), { recursive: true });
    await fs.mkdir(path.join(stagingDir, 'volumes'), { recursive: true });
    await fs.mkdir(path.join(stagingDir, 'config'), { recursive: true });

    await fs.copyFile(dumpPath, path.join(stagingDir, 'database', path.basename(dumpPath)));
    await fs.unlink(dumpPath);
    dumpPath = null;

    try { await execFileAsync('tar', ['czf', path.join(stagingDir, 'volumes', 'storage_data.tar.gz'), '-C', '/app/storage', '.']); } catch { /* empty volume */ }
    try { await execFileAsync('tar', ['czf', path.join(stagingDir, 'volumes', 'uploads_data.tar.gz'), '-C', '/app/uploads', '.']); } catch { /* empty volume */ }

    try { await fs.copyFile('/app/.env', path.join(stagingDir, 'config', '.env')); } catch { /* no .env */ }
    try { await fs.copyFile('/app/VERSION', path.join(stagingDir, 'config', 'VERSION')); } catch { /* no VERSION */ }

    const manifest = [
      'AssoPOS Full Backup Archive',
      `Created: ${new Date().toISOString()}`,
      `Database: ${database}`,
      'Contents:',
      '  database/   - PostgreSQL dump file',
      '  volumes/    - Docker volume exports (storage_data, uploads_data)',
      '  config/     - .env and VERSION files',
    ].join('\n');
    await fs.writeFile(path.join(stagingDir, 'MANIFEST.txt'), manifest);

    archivePath = path.join(backupDir, archiveName);
    await execFileAsync('tar', ['czf', archivePath, '-C', stagingDir, '.']);

    const stats = await fs.stat(archivePath);
    const fileStream = require('fs').createReadStream(archivePath);
    
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename=${archiveName}`);
    res.setHeader('Content-Length', stats.size);

    fileStream.pipe(res);
    // Drain the response before the finally below unlinks the archive.
    await new Promise<void>((resolve, reject) => {
      res.on('finish', resolve);
      res.on('close', resolve);
      fileStream.on('error', reject);
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logError('Full backup failed', {
      correlationId: (req as any).correlationId,
      error: errorMessage,
    });
    if (!res.headersSent) {
      res.status(500).json({ error: t('errors:settings.backupFailed') });
    }
  } finally {
    try {
      if (dumpPath) await fs.unlink(dumpPath);
    } catch { /* ignore */ }
    try {
      if (stagingDir) await fs.rm(stagingDir, { recursive: true, force: true });
    } catch { /* ignore */ }
    try {
      if (archivePath) await fs.unlink(archivePath);
    } catch { /* ignore */ }
  }
});

const DEFAULT_RETENTION = 30;

const getRetention = async (): Promise<number> => {
  try {
    const settings = await db.settings.findFirst();
    return settings?.cloudBackupRetention || DEFAULT_RETENTION;
  } catch {
    return DEFAULT_RETENTION;
  }
};

const parseDatabaseUrl = (databaseUrl: string): { user: string; password: string; host: string; port: string; database: string } | null => {
  const urlMatch = databaseUrl.match(/postgresql:\/\/([^:]+):([^@]+)@([^:]+):(\d+)\/([^?]+)/);
  if (!urlMatch) return null;

  const [, user, password, host, port, database] = urlMatch;

  const sanitizeParam = (param: string): string | null => {
    if (!param || !/^[a-zA-Z0-9_.-]+$/.test(param)) {
      return null;
    }
    return param;
  };

  const safeUser = sanitizeParam(user);
  const safeHost = sanitizeParam(host);
  const safePort = sanitizeParam(port);
  const safeDatabase = sanitizeParam(database);

  if (!safeUser || !safeHost || !safePort || !safeDatabase) {
    return null;
  }

  return { user: safeUser, password, host: safeHost, port: safePort, database: safeDatabase };
};

backupRouter.get('/cloud/jobs/:id', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const { id } = req.params;
  const job = await db.backupJob.findUnique({ where: { id } });

  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }

  res.json({
    id: job.id,
    type: job.type,
    status: job.status,
    output: job.output ? job.output.split('\n').filter(Boolean) : [],
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    error: job.error,
  });
});

backupRouter.post('/restore/upload', authenticateToken, requireAdmin, backupUpload.single('backup'), async (req: Request, res: Response) => {
  const t = req.t.bind(req);

  if (!req.file) {
    return res.status(400).json({ error: t('errors:backup.noFileUploaded') });
  }

  const filename = req.file.originalname?.toLowerCase() || '';
  const isSql = filename.endsWith('.sql');
  const isSqlGz = filename.endsWith('.sql.gz');
  const isTarGz = filename.endsWith('.tar.gz');

  if (!isSql && !isSqlGz && !isTarGz) {
    return res.status(400).json({ error: t('errors:backup.invalidFileType') });
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    return res.status(500).json({ error: t('errors:settings.databaseConfigNotFound') });
  }

  const dbConfig = parseDatabaseUrl(databaseUrl);
  if (!dbConfig) {
    return res.status(500).json({ error: t('errors:settings.invalidDatabaseConfig') });
  }

  const job = createJob('restore');
  const env = { ...process.env, PGPASSWORD: dbConfig.password };

  (async () => {
    try {
      if (!req.file) {
        updateJobStatus(job.id, 'failed', undefined, 'No file provided');
        return;
      }
      // backupUpload uses diskStorage: the file already lives at
      // req.file.path in the OS tmp dir — restore streams from there
      // instead of a heap buffer. Unlink it when the job finishes.
      const uploadedPath = (req.file as Express.Multer.File & { path: string }).path;
      const cleanup = async () => {
        try { await fs.unlink(uploadedPath); } catch { /* already gone */ }
      };
      if (isSql) {
        await restoreFromSql(uploadedPath, job.id, dbConfig, env);
      } else if (isSqlGz) {
        await restoreFromSqlGz(uploadedPath, job.id, dbConfig, env);
      } else if (isTarGz) {
        await restoreFromTarGz(uploadedPath, job.id, dbConfig, env);
      }
      await cleanup();
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : 'Unknown error';
      updateJobStatus(job.id, 'failed', undefined, errMsg);
      const uploadedPath = (req.file as (Express.Multer.File & { path: string }) | undefined)?.path;
      if (uploadedPath) {
        try { await fs.unlink(uploadedPath); } catch { /* already gone */ }
      }
    }
  })();

  res.json({ jobId: job.id });
});

const applyMigrations = async (jobId: string): Promise<void> => {
  updateJobStatus(jobId, 'running', 'Applying database migrations...');

  const maxIterations = 60;
  let iteration = 0;
  let skipped = 0;

  while (iteration < maxIterations) {
    iteration++;

    const result = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
      const child = spawn('npx', ['prisma', 'migrate', 'deploy'], {
        env: { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (data) => { stdout += data.toString(); });
      child.stderr.on('data', (data) => { stderr += data.toString(); });
      child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
      child.on('error', (err) => resolve({ exitCode: 1, stdout, stderr: err.message }));
    });

    const output = result.stdout + result.stderr;
    updateJobStatus(jobId, 'running', `Migration iteration ${iteration}: ${output.slice(-200)}`);

    if (output.includes('No pending migrations to apply')) {
      updateJobStatus(jobId, 'running', `All migrations applied (${skipped} resolved as already in schema)`);
      return;
    }

    if (/migrations?.*applied/.test(output) && !output.includes('Error')) {
      updateJobStatus(jobId, 'running', `All migrations applied (${skipped} resolved as already in schema)`);
      return;
    }

    const alreadyExistsMatch = output.match(/already exists|42701|42P07|42710|42P04|42723/);
    if (alreadyExistsMatch) {
      let failedName = output.match(/Migration name:\s+(\S+)/)?.[1];
      if (!failedName) {
        const dbUrl = process.env.DATABASE_URL;
        if (dbUrl) {
          const cfg = parseDatabaseUrl(dbUrl);
          if (cfg) {
            try {
              const { stdout: nameOut } = await execFileAsync(
                'psql',
                ['-h', cfg.host, '-p', cfg.port, '-U', cfg.user, '-d', cfg.database, '-t', '-A', '-c', 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL ORDER BY started_at DESC LIMIT 1;'],
                { env: { ...process.env, PGPASSWORD: cfg.password } }
              );
              failedName = nameOut.trim();
            } catch { /* ignore */ }
          }
        }
      }
      if (failedName) {
        updateJobStatus(jobId, 'running', `Migration '${failedName}' -- already in schema, marking as applied`);
        await new Promise<{ exitCode: number }>((resolve) => {
          const resolveChild = spawn('npx', ['prisma', 'migrate', 'resolve', '--applied', failedName!], {
            env: { ...process.env },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          resolveChild.on('close', (code) => resolve({ exitCode: code ?? 1 }));
          resolveChild.on('error', () => resolve({ exitCode: 1 }));
        });
        skipped++;
        continue;
      }
    }

    if (output.includes('P3018')) {
      let blockedName: string | undefined;
      const dbUrl = process.env.DATABASE_URL;
      if (dbUrl) {
        const cfg = parseDatabaseUrl(dbUrl);
        if (cfg) {
          try {
            const { stdout: nameOut } = await execFileAsync(
              'psql',
              ['-h', cfg.host, '-p', cfg.port, '-U', cfg.user, '-d', cfg.database, '-t', '-A', '-c', 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL ORDER BY started_at DESC LIMIT 1;'],
              { env: { ...process.env, PGPASSWORD: cfg.password } }
            );
            blockedName = nameOut.trim();
          } catch { /* ignore */ }
        }
      }
      if (blockedName) {
        updateJobStatus(jobId, 'running', `Resolving blocked migration '${blockedName}'...`);
        await new Promise<{ exitCode: number }>((resolve) => {
          const resolveChild = spawn('npx', ['prisma', 'migrate', 'resolve', '--applied', blockedName!], {
            env: { ...process.env },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          resolveChild.on('close', (code) => resolve({ exitCode: code ?? 1 }));
          resolveChild.on('error', () => resolve({ exitCode: 1 }));
        });
        skipped++;
        continue;
      }
    }

    if (output.includes('Error')) {
      throw new Error(`Migration failed: ${output.slice(-500)}`);
    }

    return;
  }

  throw new Error('Migration apply: too many retry iterations');
};

// sourcePath is the multer diskStorage upload in the OS tmp dir; the caller
// (the route handler) unlinks it when the job finishes.
const restoreFromSql = async (sourcePath: string, jobId: string, dbConfig: ReturnType<typeof parseDatabaseUrl>, env: NodeJS.ProcessEnv): Promise<void> => {
  const sqlPath = sourcePath;

  try {
  updateJobStatus(jobId, 'running', 'Restoring database from SQL file...');

  const psqlArgs = [
    '-v', 'ON_ERROR_STOP=1',
    '-h', dbConfig!.host,
    '-p', dbConfig!.port,
    '-U', dbConfig!.user,
    '-d', dbConfig!.database,
    '-f', sqlPath,
  ];

  const result = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve, reject) => {
    const client = spawn('psql', psqlArgs, { env });

    let stdout = '';
    let stderr = '';

    client.stdout.on('data', (data) => {
      const text = data.toString();
      stdout += text;
      updateJobStatus(jobId, 'running', text);
    });

    client.stderr.on('data', (data) => {
      const text = data.toString();
      stderr += text;
      updateJobStatus(jobId, 'running', text);
    });

    client.on('close', (code) => {
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });

    client.on('error', reject);
  });

  if (result.exitCode !== 0) {
    throw new Error(`psql failed with exit code ${result.exitCode}: ${result.stderr}`);
  }

    await applyMigrations(jobId);

    updateJobStatus(jobId, 'success', 'Database restored successfully');
  } finally {
    try { await fs.unlink(sqlPath); } catch { /* ignore */ }
  }
};

const restoreFromSqlGz = async (sourcePath: string, jobId: string, dbConfig: ReturnType<typeof parseDatabaseUrl>, env: NodeJS.ProcessEnv): Promise<void> => {
  const gzPath = sourcePath;

  try {
    updateJobStatus(jobId, 'running', 'Restoring database from compressed SQL file...');

    const gunzip = spawn('gunzip', ['-c', gzPath], { env });
    const psqlArgs = [
      '-v', 'ON_ERROR_STOP=1',
      '-h', dbConfig!.host,
      '-p', dbConfig!.port,
      '-U', dbConfig!.user,
      '-d', dbConfig!.database,
    ];
    const client = spawn('psql', psqlArgs, { env });

    (gunzip.stdout as any).pipe(client.stdin);

    // gunzip's exit code must be checked too: a truncated/corrupt archive makes
    // gunzip exit nonzero while psql exits 0 on the truncated stream it received.
    const gunzipExit = new Promise<number>((resolve) => {
      gunzip.on('close', (code) => resolve(code ?? 1));
      gunzip.on('error', () => resolve(1));
    });

    let stderr = '';

    client.stdout.on('data', (data) => {
      const text = data.toString();
      updateJobStatus(jobId, 'running', text);
    });

    client.stderr.on('data', (data) => {
      const text = data.toString();
      stderr += text;
      updateJobStatus(jobId, 'running', text);
    });

    await new Promise<void>((resolve, reject) => {
      client.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`psql failed with exit code ${code}: ${stderr}`));
        }
      });

      gunzip.on('error', reject);
      client.on('error', reject);
    });

    const gunzipCode = await gunzipExit;
    if (gunzipCode !== 0) {
      throw new Error(`gunzip failed with exit code ${gunzipCode}: ${stderr}`);
    }

    await applyMigrations(jobId);

    updateJobStatus(jobId, 'success', 'Database restored successfully');
  } finally {
    try { await fs.unlink(gzPath); } catch { /* ignore */ }
  }
};

// Clear a directory's contents before restoring a volume into it: fs.rm does
// not glob ('/app/storage/*' is a no-op), so entries are removed individually.
// Skips gracefully when the dir is missing (creates it for the tar below).
const emptyDir = async (dir: string): Promise<void> => {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    await fs.mkdir(dir, { recursive: true });
    return;
  }
  for (const entry of entries) {
    await fs.rm(path.join(dir, entry), { recursive: true, force: true });
  }
};

const restoreFromTarGz = async (sourcePath: string, jobId: string, dbConfig: ReturnType<typeof parseDatabaseUrl>, env: NodeJS.ProcessEnv): Promise<void> => {
  const tarPath = sourcePath;
  const extractDir = path.join(os.tmpdir(), `restore_${jobId}`);

  try {
    updateJobStatus(jobId, 'running', 'Extracting archive...');
    await fs.mkdir(extractDir, { recursive: true });

    await new Promise<void>((resolve, reject) => {
      const tar = spawn('tar', ['xzf', tarPath, '-C', extractDir], { env });
      let stderr = '';

      tar.stderr.on('data', (data) => {
        stderr += data.toString();
        updateJobStatus(jobId, 'running', data.toString());
      });

      tar.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`tar extraction failed with exit code ${code}: ${stderr}`));
      });

      tar.on('error', reject);
    });

    const findSqlFile = async (dir: string): Promise<{ sqlGz: string | null; sql: string | null }> => {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          const result = await findSqlFile(fullPath);
          if (result.sql || result.sqlGz) return result;
        } else if (entry.name.endsWith('.sql.gz')) {
          return { sqlGz: fullPath, sql: null };
        } else if (entry.name.endsWith('.sql')) {
          return { sql: fullPath, sqlGz: null };
        }
      }
      return { sql: null, sqlGz: null };
    };

    const { sql: sqlFile, sqlGz: sqlGzFile } = await findSqlFile(extractDir);

    let sqlFilePath: string | null = null;

    if (sqlGzFile) {
      updateJobStatus(jobId, 'running', 'Decompressing SQL file...');
      sqlFilePath = path.join(extractDir, 'database.sql');
      await new Promise<void>((resolve, reject) => {
        const gunzip = spawn('gunzip', ['-c', sqlGzFile], { env });
        const writeStream = require('fs').createWriteStream(sqlFilePath!);

        (gunzip.stdout as any).pipe(writeStream);

        writeStream.on('close', resolve);
        writeStream.on('error', reject);
        gunzip.on('error', reject);
      });
    } else if (sqlFile) {
      sqlFilePath = sqlFile;
    } else {
      throw new Error('No SQL file found in archive');
    }

    updateJobStatus(jobId, 'running', 'Cleaning SQL file...');
    let sqlContent = await fs.readFile(sqlFilePath, 'utf-8');
    sqlContent = sqlContent.replace(/\\(restrict|unrestrict)\b/g, '');
    await fs.writeFile(sqlFilePath, sqlContent);

    updateJobStatus(jobId, 'running', 'Dropping existing database connections...');
    // Terminate backend sessions first so the DROP does not block on
    // long-lived pool connections.
    await new Promise<void>((resolve, reject) => {
      const psql = spawn('psql', ['-h', dbConfig!.host, '-p', dbConfig!.port, '-U', dbConfig!.user, '-d', 'postgres', '-c', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbConfig!.database}' AND pid <> pg_backend_pid();`], { env });
      psql.on('close', (code) => code === 0 ? resolve() : reject(new Error('Failed to drop connections')));
      psql.on('error', reject);
    });

    updateJobStatus(jobId, 'running', 'Dropping existing database...');
    await new Promise<void>((resolve, reject) => {
      const psql = spawn('psql', ['-h', dbConfig!.host, '-p', dbConfig!.port, '-U', dbConfig!.user, '-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${dbConfig!.database};`], { env });
      psql.on('close', (code) => code === 0 ? resolve() : reject(new Error('Failed to drop database')));
      psql.on('error', reject);
    });

    updateJobStatus(jobId, 'running', 'Creating database...');
    await new Promise<void>((resolve, reject) => {
      const psql = spawn('psql', ['-h', dbConfig!.host, '-p', dbConfig!.port, '-U', dbConfig!.user, '-d', 'postgres', '-c', `CREATE DATABASE ${dbConfig!.database} TEMPLATE template0;`], { env });
      psql.on('close', (code) => code === 0 ? resolve() : reject(new Error('Failed to create database')));
      psql.on('error', reject);
    });

    updateJobStatus(jobId, 'running', 'Restoring database...');
    const sqlResult = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve, reject) => {
      const client = spawn('psql', ['-v', 'ON_ERROR_STOP=1', '-h', dbConfig!.host, '-p', dbConfig!.port, '-U', dbConfig!.user, '-d', dbConfig!.database, '-f', sqlFilePath!], { env });

      let stdout = '';
      let stderr = '';

      client.stdout.on('data', (data) => {
        stdout += data.toString();
        updateJobStatus(jobId, 'running', data.toString());
      });

      client.stderr.on('data', (data) => {
        stderr += data.toString();
        updateJobStatus(jobId, 'running', data.toString());
      });

      client.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
      client.on('error', reject);
    });

    if (sqlResult.exitCode !== 0) {
      throw new Error(`psql failed with exit code ${sqlResult.exitCode}: ${sqlResult.stderr}`);
    }

    const volumesDir = path.join(extractDir, 'volumes');

    try {
      const storageTar = path.join(volumesDir, 'storage_data.tar.gz');
      await fs.access(storageTar);
      updateJobStatus(jobId, 'running', 'Restoring storage volume...');
      await emptyDir('/app/storage');
      await new Promise<void>((resolve, reject) => {
        const tar = spawn('tar', ['xzf', storageTar, '-C', '/app/storage'], { env });
        let stderr = '';

        tar.stderr.on('data', (data) => {
          stderr += data.toString();
          updateJobStatus(jobId, 'running', data.toString());
        });

        tar.on('close', (code) => code === 0 ? resolve() : reject(new Error(`Failed to restore storage: ${stderr}`)));
        tar.on('error', reject);
      });
    } catch {
      updateJobStatus(jobId, 'running', 'No storage volume in archive, skipping...');
    }

    try {
      const uploadsTar = path.join(volumesDir, 'uploads_data.tar.gz');
      await fs.access(uploadsTar);
      updateJobStatus(jobId, 'running', 'Restoring uploads volume...');
      await emptyDir('/app/uploads');
      await new Promise<void>((resolve, reject) => {
        const tar = spawn('tar', ['xzf', uploadsTar, '-C', '/app/uploads'], { env });
        let stderr = '';

        tar.stderr.on('data', (data) => {
          stderr += data.toString();
          updateJobStatus(jobId, 'running', data.toString());
        });

        tar.on('close', (code) => code === 0 ? resolve() : reject(new Error(`Failed to restore uploads: ${stderr}`)));
        tar.on('error', reject);
      });
    } catch {
      updateJobStatus(jobId, 'running', 'No uploads volume in archive, skipping...');
    }

    updateJobStatus(jobId, 'running', 'Running ANALYZE...');
    await new Promise<void>((resolve, reject) => {
      const client = spawn('psql', ['-h', dbConfig!.host, '-p', dbConfig!.port, '-U', dbConfig!.user, '-d', dbConfig!.database, '-c', 'ANALYZE;'], { env });
      client.on('close', (code) => code === 0 ? resolve() : reject(new Error('ANALYZE failed')));
      client.on('error', reject);
    });

    await applyMigrations(jobId);

    updateJobStatus(jobId, 'success', 'Restore completed successfully');
  } finally {
    try { await fs.unlink(tarPath); } catch { /* ignore */ }
    try { await fs.rm(extractDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
};

backupRouter.get('/schedule', authenticateToken, requireAdmin, async (_req: Request, res: Response) => {
  try {
    const data = await getScheduleData();
    res.json(data);
  } catch {
    res.json({ enabled: false, hour: 4, compress: false });
  }
});

backupRouter.put('/schedule', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  const { enabled, hour = 4, compress = false } = req.body;

  try {
    await updateSchedule(enabled, hour, compress);
    res.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message.includes('must be')) {
      return res.status(400).json({ error: message });
    }
    logError('Failed to update backup schedule', {
      correlationId: (req as any).correlationId,
      error: message,
    });
    res.status(500).json({ error: t('errors:backup.scheduleUpdateFailed') });
  }
});

backupRouter.get('/settings', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const [scheduleStatus, retention] = await Promise.all([
      getScheduleData(),
      getRetention(),
    ]);

    res.json({
      schedule: {
        enabled: scheduleStatus.enabled,
        hour: scheduleStatus.hour,
        compress: scheduleStatus.compress,
      },
      retention,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    logError('Failed to get backup settings', {
      correlationId: (req as any).correlationId,
      error: errorMessage,
    });
    res.status(500).json({ error: t('errors:backup.getSettingsFailed') });
  }
});

backupRouter.put('/settings', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  const { schedule, retention } = req.body;

  if (!schedule && retention === undefined) {
    return res.status(400).json({ error: t('errors:backup.scheduleRequired') });
  }

  try {
    if (schedule) {
      const { enabled, hour = 4, compress = false } = schedule;
      await updateSchedule(enabled, hour, compress);
    }

    if (retention !== undefined) {
      const retentionNum = parseInt(String(retention), 10);
      if (isNaN(retentionNum) || retentionNum < 1 || retentionNum > 365) {
        return res.status(400).json({ error: 'Retention must be between 1 and 365 days' });
      }
      const existing = await db.settings.findFirst();
      if (existing) {
        await db.settings.update({
          where: { id: existing.id },
          data: { cloudBackupRetention: retentionNum },
        });
      }
    }

    res.json({ success: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message.includes('must be')) {
      return res.status(400).json({ error: message });
    }
    logError('Failed to save backup settings', {
      correlationId: (req as any).correlationId,
      error: message,
    });
    res.status(500).json({ error: t('errors:backup.saveSettingsFailed') });
  }
});
