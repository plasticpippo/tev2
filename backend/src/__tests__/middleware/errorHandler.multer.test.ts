import request from 'supertest';
import express, { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { errorHandler } from '../../middleware/errorHandler';
import { logSecurityAlert } from '../../utils/logger';

// MulterError routing through the shared errorHandler: over-limit uploads must
// come back as 413 (client error, operational) — never a 500 SECURITY_ALERT.
jest.mock('../../utils/logger', () => ({
  logError: jest.fn(),
  logSecurityAlert: jest.fn(),
}));

const app = express();
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as any).t = (key: string) => key;
  next();
});
// Small limit so the test doesn't ship megabytes; the code path is identical
// (LIMIT_FILE_SIZE fires the same way as the 2MB logo limit in production).
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 } });
app.post('/upload', upload.single('file'), (_req, res) => { res.json({ ok: true }); });
const wrongField = multer({ storage: multer.memoryStorage() });
app.post('/wrong-field', wrongField.single('expected'), (_req, res) => { res.json({ ok: true }); });
app.use(errorHandler);

describe('errorHandler — MulterError mapping', () => {
  it('maps LIMIT_FILE_SIZE to 413 without a security alert', async () => {
    const res = await request(app)
      .post('/upload')
      .attach('file', Buffer.alloc(101), 'big.png');

    expect(res.status).toBe(413);
    expect(res.body.statusCode).toBe(413);
    expect(logSecurityAlert).not.toHaveBeenCalled();
  });

  it('maps LIMIT_UNEXPECTED_FILE to 400', async () => {
    const res = await request(app)
      .post('/wrong-field')
      .attach('other', Buffer.alloc(10), 'x.png');

    expect(res.status).toBe(400);
    expect(res.body.statusCode).toBe(400);
    expect(logSecurityAlert).not.toHaveBeenCalled();
  });
});
