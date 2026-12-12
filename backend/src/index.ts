import express, { Request, Response } from 'express';
import cors, { CorsOptions } from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { Server } from 'http';
import { router } from './router';
import { initPrisma, checkDatabaseHealth, closePrisma } from './prisma';
import { validateJwtSecret } from './utils/jwtSecretValidation';
import { correlationIdMiddleware, requestLoggerMiddleware, logInfo, logError } from './utils/logger';
import { tenantMiddleware } from './middleware/tenant';
import { isCloudMode } from './services/tenantContext';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import i18n, { initI18n } from './i18n';
import { initializeScheduler, stopScheduler } from './services/businessDayScheduler';
import { startExpiryWarningSweeper, stopExpiryWarningSweeper } from './services/expiryNotifier';
import { initializeEmailWorker, stopEmailWorker } from './services/emailQueueWorker';
import { initializeGenerationWorker, stopGenerationWorker } from './services/generationQueueWorker';
import { closeBrowser } from './services/pdfService';
import { stopBackupJobReaper } from './handlers/backup';
import { stopErasureSweep } from './services/erasureSweep';
import dotenv from 'dotenv';
import path from 'path';

// Load environment variables from .env file
dotenv.config();

/**
 * Validates a CORS origin against security requirements.
 * 
 * Security checks:
 * 1. Must be a valid URL with http:// or https:// protocol
 * 2. Must not contain special characters that could be used for malicious purposes
 * 3. Must match the expected pattern for IP addresses or domain names
 * 
 * @param origin - The origin URL to validate
 * @returns true if the origin is valid and allowed
 */
function isValidOrigin(origin: string): boolean {
  // Trim whitespace
  const trimmedOrigin = origin.trim();
  
  // Check for empty string
  if (!trimmedOrigin) {
    return false;
  }
  
  // Must start with http:// or https://
  if (!/^https?:\/\//i.test(trimmedOrigin)) {
    return false;
  }
  
  // Extract the hostname portion (after protocol)
  const urlMatch = trimmedOrigin.match(/^https?:\/\/([^/:?#]+)/i);
  if (!urlMatch) {
    return false;
  }
  
  const hostname = urlMatch[1];
  
  // Reject if hostname contains potentially dangerous characters
  // Allow: alphanumeric, dots, hyphens, and square brackets (for IPv6)
  if (!/^[a-zA-Z0-9.[\]:]+$/.test(hostname)) {
    return false;
  }
  
  // Reject if hostname starts or ends with a dot (common in malicious patterns)
  if (hostname.startsWith('.') || hostname.endsWith('.')) {
    return false;
  }
  
  // Reject if there are consecutive dots (could be used for bypass attempts)
  if (hostname.includes('..')) {
    return false;
  }
  
  // Validate hostname format - must be either:
  // - A valid IPv4 address (digits separated by dots)
  // - A valid IPv6 address (in brackets)
  // - A valid domain name (alphanumeric with dots and hyphens)
  
  // Check for IPv4
  const ipv4Pattern = /^(\d{1,3}\.){3}\d{1,3}$/;
  if (ipv4Pattern.test(hostname)) {
    const parts = hostname.split('.').map(Number);
    // Validate each octet is 0-255
    if (parts.every(part => part >= 0 && part <= 255)) {
      return true;
    }
    return false;
  }
  
  // Check for IPv6
  const ipv6Pattern = /^\[?([a-fA-F0-9:]+)\]?$/;
  if (ipv6Pattern.test(hostname)) {
    return true;
  }
  
  // Check for valid domain name
  // Must start and end with alphanumeric, can contain dots and hyphens in between
  const domainPattern = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
  if (domainPattern.test(hostname)) {
    return true;
  }
  
  // If none of the above patterns match, reject
  return false;
}

/**
 * Parses and validates CORS origins from environment variable.
 * 
 * @returns Array of validated origin URLs
 */
function getValidatedOrigins(): string[] {
  const defaultOrigins = ['http://localhost:80'];
  
  if (!process.env.CORS_ORIGIN) {
    return defaultOrigins;
  }
  
  const rawOrigins = process.env.CORS_ORIGIN.split(',');
  const validatedOrigins: string[] = [];
  
  for (const origin of rawOrigins) {
    const trimmedOrigin = origin.trim();
    
    if (isValidOrigin(trimmedOrigin)) {
      validatedOrigins.push(trimmedOrigin);
    } else {
      console.warn(`CORS: Rejected invalid origin: ${trimmedOrigin}`);
    }
  }
  
  // If no valid origins found, fall back to defaults
  if (validatedOrigins.length === 0) {
    console.warn('CORS: No valid origins found in CORS_ORIGIN, using defaults');
    return defaultOrigins;
  }
  
  return validatedOrigins;
}

// CORS options based on environment variables with validation
const corsOptions: CorsOptions = {
  origin: getValidatedOrigins(),
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin', 'X-Tenant-Slug', 'X-Device-Id'],
  exposedHeaders: ['X-Correlation-ID'],  // Expose correlation ID header to clients
  optionsSuccessStatus: 204,
  preflightContinue: false,
};

// Rate limiting configuration for different endpoints
const generalRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 2000, // limit each IP to 2000 requests per windowMs (increased for multi-user POS environments)
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

// More restrictive rate limit for authentication endpoints is defined in
// middleware/rateLimiter.ts (authRateLimiter) and mounted on the login route

const app = express();
const PORT = parseInt(process.env.PORT || '3001', 10);
let server: Server | null = null;

// Single trusted proxy hop (nginx): makes req.ip the real client IP so
// express-rate-limit buckets are per-terminal, not one shared nginx bucket
app.set('trust proxy', 1);

// Add correlation ID middleware - MUST be first to track all requests
app.use(correlationIdMiddleware);

// Tenant resolution - early, before router: Host -> slug -> tenant, and wraps
// the rest of the chain in the AsyncLocalStorage tenant context that the
// fail-closed Prisma extension reads.
app.use(tenantMiddleware);

// Enable CORS with configured options - MUST be before rate limiting
// to ensure CORS headers are present even on rate-limited responses
app.use(cors(corsOptions));

// Security middleware. nginx emits CSP/XFO/nosniff/referrer/HSTS exactly once
// at the edge; helmet copies duplicated them behind the proxy (pentest F-02).
// Disable only the duplicated headers — every other helmet default
// (COOP/CORP/crossOriginResourcePolicy/etc.) stays active.
app.use(helmet({
  contentSecurityPolicy: false,
  xFrameOptions: false,
  xContentTypeOptions: false,
  referrerPolicy: false,
  hsts: false,
}));

// Apply general rate limiting
app.use(generalRateLimit);

// Add request logger middleware
app.use(requestLoggerMiddleware);

// Custom body parser middleware that skips multipart/form-data
// This allows multer to handle file uploads in specific routes
// ponytail: single parser instance hoisted to module scope — creating a new
// express.json() closure per request was per-request allocation churn (CPU prof: GC 5.5%)
const jsonParser = express.json({ limit: '10mb' });
app.use((req, res, next) => {
  const contentType = req.headers['content-type'];
  if (contentType && contentType.includes('multipart/form-data')) {
    // Skip body parsing for multipart requests - multer will handle these
    return next();
  }
  // For all other requests, parse as JSON
  jsonParser(req, res, next);
});

// i18n middleware - adds req.t function for translations
app.use((req, res, next) => {
  req.t = (key: string, options?: any) => {
    try {
      return i18n.t(key, options) as string;
    } catch (error) {
      console.warn('Translation error:', error);
      return key;
    }
  };
  next();
});

// API routes
app.use('/api', router);

// Static file serving for uploaded logos
const uploadsPath = path.join(__dirname, '../uploads');
app.use('/uploads', express.static(uploadsPath, {
  maxAge: '1d',
  setHeaders: (res: Response, filePath: string) => {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    // SVG uploads are user content served same-origin: without a CSP a scripted
    // SVG navigated directly executes in the app origin (stored XSS).
    res.setHeader('Content-Security-Policy', "default-src 'none' style-src 'unsafe-inline'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
}));

// Health check endpoint - comprehensive check including database connectivity
app.get('/health', async (req: Request, res: Response) => {
  const timestamp = new Date().toISOString();
  
  // Check database connectivity
  const dbHealth = await checkDatabaseHealth();
  
  // Check memory usage (percentage of available heap used)
  const memUsage = process.memoryUsage();
  const heapUsedPercent = Math.round((memUsage.heapUsed / memUsage.heapTotal) * 100);
  const memoryStatus = heapUsedPercent < 90 ? 'OK' : 'WARNING';
  
  const checks = {
    server: { status: 'OK' },
    database: { 
      status: dbHealth.status,
      ...(dbHealth.responseTimeMs !== undefined && { responseTimeMs: dbHealth.responseTimeMs }),
      ...(dbHealth.error && { error: dbHealth.error })
    },
    memory: {
      status: memoryStatus,
      heapUsedPercent
    }
  };
  
  // Determine overall status
  const isHealthy = dbHealth.status === 'OK';
  
  // Cloud mode: minimal body — the checks/memory/db-detail object discloses
  // infrastructure internals to anyone who can reach the host (pentest F-04).
  // Status codes stay 200/503 so probes keep working.
  if (isCloudMode()) {
    return res.status(isHealthy ? 200 : 503).json({ status: isHealthy ? 'ok' : 'degraded' });
  }
  
  res.status(isHealthy ? 200 : 503).json({
    status: isHealthy ? 'OK' : 'UNHEALTHY',
    timestamp,
    checks
  });
});

// 404 handler - MUST be before error handler
app.use('*', notFoundHandler);

// Error handling middleware - MUST be LAST in the middleware chain
app.use(errorHandler);

const startServer = async () => {
  try {
    // Validate JWT_SECRET before starting the server
    validateJwtSecret();
    
    // Initialize i18n for internationalization
    await initI18n();
    
    // Initialize Prisma client
    await initPrisma();
    
    // Initialize business day scheduler for automatic closing
    initializeScheduler();
    initializeEmailWorker();
    initializeGenerationWorker();
    // Expiry warning emails are a cloud-only concern (tenants with an
    // accessUntil window; single-tenant installs have none).
    if (process.env.CLOUD_MODE === '1') startExpiryWarningSweeper();
    
    const HOST = process.env.HOST || '0.0.0.0';

    server = app.listen(PORT, HOST, () => {
      console.log(`Server is running on ${HOST}:${PORT}`);
      console.log(`Health check: http://${HOST}:${PORT}/health`);
      console.log(`API base: http://${HOST}:${PORT}/api`);
      logInfo(`Server started successfully on ${HOST}:${PORT}`);
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Failed to start server');
    process.exit(1);
  }
};

// Graceful shutdown handling
const WORKER_DRAIN_TIMEOUT_MS = 10_000;
const SERVER_CLOSE_TIMEOUT_MS = 5_000;

const gracefulShutdown = async (): Promise<void> => {
  logInfo('Received shutdown signal, stopping services...');
  stopScheduler();
  stopExpiryWarningSweeper();
  stopEmailWorker();
  stopBackupJobReaper();
  stopErasureSweep();

  // Drain the in-flight generation batch (bounded) so no queue row is
  // stranded in 'processing'
  try {
    await Promise.race([
      stopGenerationWorker(),
      new Promise((resolve) => setTimeout(resolve, WORKER_DRAIN_TIMEOUT_MS)),
    ]);
  } catch (error) {
    logError(error instanceof Error ? error : 'Error draining generation worker on shutdown');
  }

  // Stop accepting new connections and wait for in-flight requests
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, SERVER_CLOSE_TIMEOUT_MS);
    if (server) {
      server.close(() => {
        clearTimeout(timer);
        resolve();
      });
    } else {
      clearTimeout(timer);
      resolve();
    }
  });

  try {
    await closeBrowser();
  } catch {
    // Browser may already be gone
  }

  try {
    await closePrisma();
  } catch {
    // Already disconnected
  }

  logInfo('Services stopped, exiting...');
  process.exit(0);
};

process.on('SIGTERM', () => { void gracefulShutdown(); });
process.on('SIGINT', () => { void gracefulShutdown(); });

if (require.main === module) {
  startServer();
}

export { app };