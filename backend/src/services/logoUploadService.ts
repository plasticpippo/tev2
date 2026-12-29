import path from 'path';
import fs from 'fs/promises';
import crypto from 'crypto';

const STORAGE_PATH = process.env.LOGO_STORAGE_PATH || path.join(__dirname, '../../uploads/logos');
const MAX_FILE_SIZE = 2 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ['image/png', 'image/jpeg', 'image/svg+xml'];
const ALLOWED_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/svg+xml': 'svg',
};

export interface UploadedFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  buffer: Buffer;
  size: number;
}

export interface LogoUploadResult {
  success: boolean;
  path?: string;
  error?: string;
}

export interface LogoUploadService {
  processLogo(file: UploadedFile): Promise<LogoUploadResult>;
  deleteLogo(logoPath: string): Promise<boolean>;
  getLogoUrl(logoPath: string): string;
}

export const LOGO_ERROR_CODES = {
  INVALID_FILE_TYPE: 'INVALID_FILE_TYPE',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  STORAGE_ERROR: 'STORAGE_ERROR',
} as const;

export async function ensureUploadsDirectory(): Promise<void> {
  await fs.mkdir(STORAGE_PATH, { recursive: true });
}

export function validateLogo(file: UploadedFile): { valid: boolean; error?: string } {
  if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
    return {
      valid: false,
      error: LOGO_ERROR_CODES.INVALID_FILE_TYPE,
    };
  }

  if (file.size > MAX_FILE_SIZE) {
    return {
      valid: false,
      error: LOGO_ERROR_CODES.FILE_TOO_LARGE,
    };
  }

  return { valid: true };
}

export function generateLogoFilename(mimetype: string): string {
  const timestamp = Date.now();
  const random = crypto.randomBytes(8).toString('hex');
  const extension = ALLOWED_EXTENSIONS[mimetype] || 'bin';
  return `logo-${timestamp}-${random}.${extension}`;
}

export async function processLogo(file: UploadedFile, tenantId: number): Promise<LogoUploadResult> {
  const validation = validateLogo(file);
  if (!validation.valid) {
    return {
      success: false,
      error: validation.error,
    };
  }

  try {
    const tenantDir = path.join(STORAGE_PATH, String(tenantId));
    await fs.mkdir(tenantDir, { recursive: true });

    const filename = generateLogoFilename(file.mimetype);
    const filePath = path.join(tenantDir, filename);

    await fs.writeFile(filePath, file.buffer);

    const relativePath = `/uploads/logos/${tenantId}/${filename}`;

    return {
      success: true,
      path: relativePath,
    };
  } catch (_error) {
    return {
      success: false,
      error: LOGO_ERROR_CODES.STORAGE_ERROR,
    };
  }
}

export async function deleteLogo(logoPath: string): Promise<boolean> {
  if (!logoPath) {
    return false;
  }

  try {
    // Logos live under STORAGE_PATH/<tenantId>/ — resolve the stored web path
    // (/uploads/logos/<tenantId>/<file>) onto disk instead of its bare basename
    const relative = logoPath.startsWith('/uploads/logos/')
      ? logoPath.slice('/uploads/logos/'.length)
      : path.basename(logoPath);
    const filePath = path.join(STORAGE_PATH, relative);

    // Refuse anything that escapes the storage root (defense in depth)
    if (!path.resolve(filePath).startsWith(path.resolve(STORAGE_PATH) + path.sep)) {
      return false;
    }

    await fs.unlink(filePath);
    return true;
  } catch {
    return false;
  }
}

export function getLogoUrl(logoPath: string): string {
  if (!logoPath) {
    return '';
  }

  if (logoPath.startsWith('/uploads/')) {
    return logoPath;
  }

  return `/uploads/logos/${path.basename(logoPath)}`;
}

export { STORAGE_PATH };
