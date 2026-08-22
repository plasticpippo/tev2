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
