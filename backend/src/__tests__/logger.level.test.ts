/**
 * Tests for per-request access log level control (LOG_LEVEL).
 *
 * Under load, per-request console logging (logRequest/logResponse) accounted
 * for ~19% of backend CPU (winston printf + 50-field redaction on every
 * request). Access lines moved from 'info' to winston's 'http' level so
 * LOG_LEVEL=warn silences them without touching warn/error/audit/security.
 */
import winston from 'winston';
import Transport from 'winston-transport';

// Spy transport with no explicit level inherits the logger level (models the
// console transport's filtering); pass { level: 'info' } to model the
// logs/audit.log transport.
class SpyTransport extends Transport {
  public entries: any[] = [];
  log(info: any, callback: () => void): void {
    this.entries.push(info);
    callback();
  }
}

function addSpy(logger: winston.Logger, spy: SpyTransport): void {
  logger.add(spy as unknown as winston.transports.StreamTransportInstance);
}
function removeSpy(logger: winston.Logger, spy: SpyTransport): void {
  logger.remove(spy as unknown as winston.transports.StreamTransportInstance);
}

function loadLogger(env: Record<string, string | undefined>) {
  const prevLog = process.env.LOG_LEVEL;
  const prevNodeEnv = process.env.NODE_ENV;
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete (process.env as any)[k];
    else process.env[k] = v;
  }
  let mod: (typeof import('../utils/logger'))['default'];
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    mod = require('../utils/logger').default;
  });
  const restore = () => {
    process.env.LOG_LEVEL = prevLog;
    process.env.NODE_ENV = prevNodeEnv;
  };
  return { mod: mod!, restore };
}

describe('per-request access log level control', () => {
  test('LOG_LEVEL=warn suppresses request/response lines, keeps warn/error', () => {
    const { mod, restore } = loadLogger({ LOG_LEVEL: 'warn', NODE_ENV: 'test' });
    const spy = new SpyTransport();
    addSpy(mod.logger, spy);
    try {
      mod.logRequest('GET', '/api/tabs', { correlationId: 'c1' });
      mod.logResponse('GET', '/api/tabs', 200, 12, { correlationId: 'c1' });
      expect(spy.entries).toHaveLength(0);

      mod.logWarn('slow query', { ms: 900 });
      mod.logError(new Error('boom'));
      const levels = spy.entries.map((e) => e.level).sort();
      expect(levels).toEqual(['error', 'warn']);
    } finally {
      removeSpy(mod.logger, spy);
      restore();
    }
  });

  test('LOG_LEVEL=warn still logs error responses (>=500) at error and >=400 at warn', () => {
    const { mod, restore } = loadLogger({ LOG_LEVEL: 'warn', NODE_ENV: 'test' });
    const spy = new SpyTransport();
    addSpy(mod.logger, spy);
    try {
      mod.logResponse('POST', '/api/orders', 500, 40, {});
      mod.logResponse('GET', '/api/tabs/9', 404, 5, {});
      expect(spy.entries.map((e) => e.level).sort()).toEqual(['error', 'warn']);
      expect(spy.entries.map((e) => e.message)).toContain('POST /api/orders 500 40ms');
    } finally {
      removeSpy(mod.logger, spy);
      restore();
    }
  });

  test('audit events still reach an info-level transport with LOG_LEVEL=warn', () => {
    const { mod, restore } = loadLogger({ LOG_LEVEL: 'warn', NODE_ENV: 'test' });
    // Explicit 'info' level models logs/audit.log transport (level: 'info')
    const spy = new SpyTransport({ level: 'info' });
    addSpy(mod.logger, spy);
    try {
      mod.logAuditEvent('DATA_EXPORT' as any, 'exported tabs', { rows: 5 });
      const audit = spy.entries.find((e) => e.message === 'AUDIT_EVENT');
      expect(audit).toBeDefined();
      expect(audit.level).toBe('info');
      expect(audit.action).toBe('exported tabs');
    } finally {
      removeSpy(mod.logger, spy);
      restore();
    }
  });

  test('default level (LOG_LEVEL unset, production) still emits request lines', () => {
    const { mod, restore } = loadLogger({ LOG_LEVEL: undefined, NODE_ENV: 'production' });
    const spy = new SpyTransport();
    addSpy(mod.logger, spy);
    try {
      mod.logRequest('GET', '/api/tabs', {});
      mod.logResponse('GET', '/api/tabs', 200, 7, {});
      expect(spy.entries.map((e) => e.level).sort()).toEqual(['http', 'http']);
      expect(spy.entries.map((e) => e.message)).toContain('GET /api/tabs 200 7ms');
    } finally {
      removeSpy(mod.logger, spy);
      restore();
    }
  });

  test('LOG_LEVEL=http is a valid explicit level', () => {
    const { mod, restore } = loadLogger({ LOG_LEVEL: 'http', NODE_ENV: 'test' });
    const spy = new SpyTransport();
    addSpy(mod.logger, spy);
    try {
      mod.logRequest('GET', '/health', {});
      expect(spy.entries).toHaveLength(1);
      expect(spy.entries[0].level).toBe('http');
    } finally {
      removeSpy(mod.logger, spy);
      restore();
    }
  });
});
