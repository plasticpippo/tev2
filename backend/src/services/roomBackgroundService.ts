import path from 'path';
import fs from 'fs/promises';
import crypto from 'crypto';
import multer from 'multer';

// Same STORAGE root as logoUploadService: files land in the /app/uploads
// volume (uploads_data) and are served by the /uploads static mount.
const STORAGE_PATH = process.env.LOGO_STORAGE_PATH || path.join(__dirname, '../../uploads/logos');
const MAX_FILE_SIZE = 5 * 1024 * 1024;
// PNG/JPEG only — SVG is user content and would be stored XSS via direct navigation.
const ALLOWED_MIME_TYPES = ['image/png', 'image/jpeg'];
const ALLOWED_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
};

export interface RoomBackgroundResult {
  success: boolean;
  path?: string;
  error?: string;
}

export const roomBackgroundUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE },
});

export function validateBackground(file: { mimetype: string; size: number }): { valid: boolean; error?: string } {
  if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
    return { valid: false, error: 'INVALID_FILE_TYPE' };
  }
  if (file.size > MAX_FILE_SIZE) {
    return { valid: false, error: 'FILE_TOO_LARGE' };
  }
  return { valid: true };
}

export async function processBackground(
  file: { mimetype: string; buffer: Buffer; size: number },
  tenantId: number
): Promise<RoomBackgroundResult> {
  const validation = validateBackground(file);
  if (!validation.valid) {
    return { success: false, error: validation.error };
  }

  try {
    const dir = path.join(STORAGE_PATH, String(tenantId), 'room-backgrounds');
    await fs.mkdir(dir, { recursive: true });

    const filename = `${crypto.randomUUID()}.${ALLOWED_EXTENSIONS[file.mimetype]}`;
    await fs.writeFile(path.join(dir, filename), file.buffer);

    return { success: true, path: `/uploads/logos/${tenantId}/room-backgrounds/${filename}` };
  } catch (_error) {
    return { success: false, error: 'STORAGE_ERROR' };
  }
}

export async function deleteBackground(backgroundPath: string | null, tenantId: number): Promise<boolean> {
  if (!backgroundPath) {
    return false;
  }
  try {
    await fs.unlink(path.join(STORAGE_PATH, String(tenantId), 'room-backgrounds', path.basename(backgroundPath)));
    return true;
  } catch {
    // Missing/unreadable file is not an error for the caller — the DB row is the truth.
    return false;
  }
}
