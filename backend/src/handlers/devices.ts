import express, { Request, Response } from 'express';
import { db } from '../db';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';
import { logError, logAuditEvent } from '../utils/logger';
import { isPublicId } from '../services/userLookup';

export const devicesRouter = express.Router();

// Masked 404: identical body for "unknown publicId" and "another tenant's
// device" (the tenant extension scopes findFirst) — no existence leak, same
// shape as the app-wide notFoundHandler.
const maskedNotFound = (res: Response) =>
  res.status(404).json({ error: 'The requested resource was not found.', statusCode: 404 });

const toDeviceDTO = (
  d: {
    publicId: string; name: string; status: string;
    lastSeenAt: Date | null; lastIp: string | null;
    lastUser?: { name: string } | null; till?: { name: string } | null;
    clientDeviceId?: string;
  },
  currentClientDeviceId?: string | null,
) => ({
  publicId: d.publicId,
  name: d.name,
  status: d.status,
  lastSeenAt: d.lastSeenAt,
  lastUserName: d.lastUser?.name ?? null,
  lastIp: d.lastIp,
  tillName: d.till?.name ?? null,
  // The caller's own terminal (X-Device-Id): the UI marks it and never offers Ban.
  isCurrent: !!currentClientDeviceId && d.clientDeviceId === currentClientDeviceId,
});

const INCLUDE = {
  lastUser: { select: { name: true } },
  till: { select: { name: true } },
} as const;

// GET /api/devices — admin device inventory (registry metadata only).
// NOTE: no raw Int ids on the wire — publicId is the wire id.
devicesRouter.get('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const devices = await db.device.findMany({
      include: INCLUDE,
      orderBy: [{ lastSeenAt: 'desc' }, { createdAt: 'desc' }],
    });
    const currentClientDeviceId = req.headers['x-device-id'];
    res.json(devices.map((d) => toDeviceDTO(d, typeof currentClientDeviceId === 'string' ? currentClientDeviceId : null)));
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:devices.log.fetchError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:devices.fetchFailed') });
  }
});

// PATCH /api/devices/:publicId — {name?} rename | {status: 'ACTIVE'|'BANNED'}.
// Banning does NOT revoke live tokens: it blocks the device's next request
// (mid-session, the in-flight request completes). For a hard kill combine
// with a user password reset / tokensRevokedAt — the device id is not a
// credential, a hostile client can always omit the header.
devicesRouter.patch('/:publicId', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { publicId } = req.params;
    const { name, status } = req.body as { name?: unknown; status?: unknown };

    if (name === undefined && status === undefined) {
      return res.status(400).json({ error: t('errors:devices.nothingToUpdate') });
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return res.status(400).json({ error: t('errors:devices.invalidName') });
    }
    if (status !== undefined && status !== 'ACTIVE' && status !== 'BANNED') {
      return res.status(400).json({ error: t('errors:devices.invalidStatus') });
    }

    // Scoped findFirst: a cross-tenant publicId is invisible here → same
    // masked 404 as an unknown one.
    const device = await db.device.findFirst({ where: { publicId: String(publicId) } });
    if (!device || !isPublicId(publicId)) return maskedNotFound(res);

    const data: { name?: string; status?: string } = {};
    if (name !== undefined) data.name = (name as string).trim();
    if (status !== undefined) data.status = status as string;

    const updated = await db.device.update({
      where: { id: device.id },
      data,
      include: INCLUDE,
    });

    if (data.status === 'BANNED') {
      logAuditEvent('DEVICE_BANNED', 'Device banned via admin', {
        devicePublicId: updated.publicId,
        correlationId: (req as any).correlationId,
      }, 'medium', { username: req.user?.username });
    } else if (data.status === 'ACTIVE') {
      logAuditEvent('DEVICE_RESTORED', 'Device restored via admin', {
        devicePublicId: updated.publicId,
        correlationId: (req as any).correlationId,
      }, 'low', { username: req.user?.username });
    }
    if (data.name !== undefined) {
      logAuditEvent('DEVICE_RENAMED', 'Device renamed via admin', {
        devicePublicId: updated.publicId,
        newName: data.name,
        correlationId: (req as any).correlationId,
      }, 'low', { username: req.user?.username });
    }

    res.json(toDeviceDTO(updated));
  } catch (error) {
    logError(error instanceof Error ? error : t('errors:devices.log.updateError'), {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:devices.updateFailed') });
  }
});
