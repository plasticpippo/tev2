import puppeteer from 'puppeteer';

jest.mock('puppeteer', () => ({
  __esModule: true,
  default: { launch: jest.fn() },
}));

import { generatePDF, closeBrowser } from '../services/pdfService';

const mockedLaunch = puppeteer.launch as unknown as jest.Mock;

function makeFakeBrowser() {
  return {
    isConnected: () => true,
    newPage: jest.fn().mockResolvedValue({
      setContent: jest.fn().mockResolvedValue(undefined),
      waitForNetworkIdle: jest.fn().mockResolvedValue(undefined),
      pdf: jest.fn().mockResolvedValue(new ArrayBuffer(8)),
      close: jest.fn().mockResolvedValue(undefined),
    }),
    close: jest.fn().mockResolvedValue(undefined),
  };
}

describe('pdfService browser lifecycle', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockedLaunch.mockReset();
    await closeBrowser();
  });

  it('should relaunch the browser after a failed launch instead of caching the rejection forever', async () => {
    // Regression (2.3): a rejected puppeteer.launch() promise was never
    // cleared, so every later PDF generation failed with the original error
    const browser = makeFakeBrowser();
    mockedLaunch
      .mockRejectedValueOnce(new Error('launch failed'))
      .mockResolvedValueOnce(browser as any);

    await expect(generatePDF('<html></html>')).rejects.toThrow('launch failed');

    // The cached promise must be gone: this call has to launch again
    const buffer = await generatePDF('<html></html>');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(mockedLaunch).toHaveBeenCalledTimes(2);
    expect(browser.newPage).toHaveBeenCalledTimes(1);
  });

  it('should clear a rejected launch promise on closeBrowser', async () => {
    const browser = makeFakeBrowser();
    mockedLaunch
      .mockRejectedValueOnce(new Error('launch failed'))
      .mockResolvedValueOnce(browser as any);

    await expect(generatePDF('<html></html>')).rejects.toThrow('launch failed');

    await closeBrowser();

    const buffer = await generatePDF('<html></html>');

    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(mockedLaunch).toHaveBeenCalledTimes(2);
  });
});

describe('pdfService idle auto-close (PDF_BROWSER_IDLE_MINUTES)', () => {
  const IDLE_MS = 60_000; // 1 minute, the value every test below loads with
  const origIdleEnv = process.env.PDF_BROWSER_IDLE_MINUTES;
  // Re-required per test so the module re-reads the env var at load
  let svc: typeof import('../services/pdfService');
  let launch: jest.Mock;

  function loadService(idleMinutes: string): void {
    process.env.PDF_BROWSER_IDLE_MINUTES = idleMinutes;
    jest.resetModules();
    svc = require('../services/pdfService');
    launch = (require('puppeteer').default.launch as unknown) as jest.Mock;
  }

  // Flush the microtasks of the async timer callback (closeBrowser) after
  // advancing fake timers
  async function flush(): Promise<void> {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });

  afterEach(async () => {
    if (svc) await svc.closeBrowser().catch(() => {});
    if (origIdleEnv === undefined) delete process.env.PDF_BROWSER_IDLE_MINUTES;
    else process.env.PDF_BROWSER_IDLE_MINUTES = origIdleEnv;
    jest.useRealTimers();
  });

  it('closes the warm browser after the idle timeout and relaunches on next render', async () => {
    loadService('1');
    const browser = makeFakeBrowser();
    launch.mockResolvedValue(browser);

    await svc.generatePDF('<html></html>');
    expect(launch).toHaveBeenCalledTimes(1);
    expect(browser.close).not.toHaveBeenCalled();

    jest.advanceTimersByTime(IDLE_MS);
    await flush();

    expect(browser.close).toHaveBeenCalledTimes(1);

    // Next render relaunches (browserPromise cleared by the idle close)
    await svc.generatePDF('<html></html>');
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('keeps the browser alive and re-arms the timer on a render within the window', async () => {
    loadService('1');
    const browser = makeFakeBrowser();
    launch.mockResolvedValue(browser);

    await svc.generatePDF('<html></html>');
    jest.advanceTimersByTime(IDLE_MS - 1000);
    await svc.generatePDF('<html></html>'); // re-arms, still warm

    jest.advanceTimersByTime(IDLE_MS - 1000); // only 59s idle since last render
    await flush();
    expect(browser.close).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1000); // full idle window elapsed
    await flush();
    expect(browser.close).toHaveBeenCalledTimes(1);
  });

  it('keeps the browser forever when PDF_BROWSER_IDLE_MINUTES=0', async () => {
    loadService('0');
    const browser = makeFakeBrowser();
    launch.mockResolvedValue(browser);

    await svc.generatePDF('<html></html>');
    jest.advanceTimersByTime(24 * 60 * 60 * 1000);
    await flush();

    expect(browser.close).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('does not close the browser while a render is in flight', async () => {
    loadService('1');
    let resolvePdf!: (v: ArrayBuffer) => void;
    const page = {
      setContent: jest.fn().mockResolvedValue(undefined),
      pdf: jest.fn(
        () => new Promise<ArrayBuffer>((res) => { resolvePdf = res; })
      ),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const browser = {
      isConnected: () => true,
      newPage: jest.fn().mockResolvedValue(page),
      close: jest.fn().mockResolvedValue(undefined),
    };
    launch.mockResolvedValue(browser as any);

    const pending = svc.generatePDF('<html></html>');
    jest.advanceTimersByTime(IDLE_MS); // fires mid-render
    await flush();

    expect(browser.close).not.toHaveBeenCalled();

    resolvePdf(new ArrayBuffer(8));
    const buffer = await pending; // render completes untouched
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(page.close).toHaveBeenCalledTimes(1);

    // Completion re-armed the timer: idle window now closes it
    jest.advanceTimersByTime(IDLE_MS);
    await flush();
    expect(browser.close).toHaveBeenCalledTimes(1);
  });
});
