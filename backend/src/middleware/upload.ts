import multer from 'multer';
import os from 'os';
import path from 'path';

const storage = multer.memoryStorage();

const fileFilter = (_req: Express.Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedMimeTypes = ['image/png', 'image/jpeg', 'image/svg+xml'];
  if (allowedMimeTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid file type. Only PNG, JPEG, and SVG are allowed.'));
  }
};

export const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 2 * 1024 * 1024,
  },
});

const backupFileFilter = (_req: Express.Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const ext = path.extname(file.originalname?.toLowerCase() || '');
  const validExts = ['.sql', '.gz', '.tar.gz'];
  const isValid = validExts.some(e => file.originalname?.toLowerCase().endsWith(e))
                  || ext === '.sql';
  if (isValid) cb(null, true);
  else cb(new Error('Invalid file type. Only .sql, .sql.gz, and .tar.gz files are allowed.'));
};

// Backup restores stream from disk instead of a heap buffer: a 500MB
// memoryStorage upload in a 768MB-RAM container is an OOM. Hard cap at 200MB,
// aligned with nginx client_max_body_size (raised 10M → 200M).
const backupStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, os.tmpdir());
  },
  filename: (_req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `backup-upload-${unique}${path.extname(file.originalname || '.bak')}`);
  },
});

export const backupUpload = multer({
  storage: backupStorage,
  fileFilter: backupFileFilter,
  limits: { fileSize: 200 * 1024 * 1024 },
});
