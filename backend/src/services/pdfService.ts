import puppeteer, { Browser, Page, PDFOptions as PuppeteerPDFOptions } from 'puppeteer';
import { loadTemplate } from './templateEngine';
import { loadInvoiceTemplate } from './templateEngine';
import {
  PDFOptions,
  PDFGenerationResult,
  PDFCacheEntry,
  ReceiptTemplateData as ReceiptData,
  InvoiceTemplateData,
  INVOICE_PDF_OPTIONS,
} from '../types/pdf';
import path from 'path';
import fs from 'fs/promises';
import crypto from 'crypto';
import { sanitizeFilename } from '../utils/sanitization';
import { getTenantContext } from './tenantContext';

// Legacy single-tenant roots (also the defaults when no tenant context is
// active, e.g. startup jobs). PDF_STORAGE_PATH stays the ROOT: per-tenant
// dirs are ./storage/<tenantId>/receipts|invoices underneath it.
const STORAGE_PATH = process.env.PDF_STORAGE_PATH || path.join(__dirname, '../../storage/receipts');
const INVOICE_STORAGE_PATH =
  process.env.PDF_INVOICE_STORAGE_PATH || path.join(path.dirname(STORAGE_PATH), 'invoices');

/**
 * Root for per-tenant storage: <root of legacy path>/<tenantId>/.
 * TENANT-MERGE: keep — the env override still acts as the root.
 */
function tenantStorageRoot(tenantId: number): string {
  // STORAGE_PATH ends in /receipts (or an override root); go one level up and
  // put <tenantId> beneath it so per-tenant dirs sit beside the legacy ones.
  return path.join(path.dirname(STORAGE_PATH), String(tenantId));
}

export function storagePathFor(kind: PDFStorageKind = 'receipt'): string {
  // Absent tenant context → default 1 → legacy paths used verbatim (existing
  // volumes stay valid; PDF_STORAGE_PATH keeps its old exact-dir meaning).
  const tenantId = getTenantContext();
  if (tenantId === 1) {
    return kind === 'invoice' ? INVOICE_STORAGE_PATH : STORAGE_PATH;
  }
  // TENANT-MERGE: per-tenant dir <root>/<tenantId>/receipts|invoices
  return path.join(tenantStorageRoot(tenantId), kind === 'invoice' ? 'invoices' : 'receipts');
}
const CACHE_ENABLED = process.env.PDF_CACHE_ENABLED !== 'false';
const CACHE_TTL = parseInt(process.env.PDF_CACHE_TTL || '3600', 10);

const pdfCache: Map<string, PDFCacheEntry> = new Map();
const MAX_CACHE_ENTRIES = parseInt(process.env.PDF_CACHE_MAX_ENTRIES || '20', 10);

// Launch-per-job, serialized: one Chromium at a time, always closed in
// finally. Costs ~200-300MB only while a PDF is actually rendering (all in
// the background queue worker) and zero resident between jobs — the stateless/
// low-RAM deployment profile. Launch latency (~1s) is invisible behind the
// 30s-generation queue poll.
let renderChain: Promise<unknown> = Promise.resolve();

// Warm singleton browser: launch once, reuse across renders. Still one page
// at a time (serialized below) so RAM stays flat; saves ~300-500ms
// launch-per-receipt.
let browserPromise: Promise<Browser> | null = null;

// Idle auto-close: the warm chromium holds ~300MB resident between renders,
// so an idle container keeps that RAM forever. After
// PDF_BROWSER_IDLE_MINUTES (default 10) without render activity, close it;
// the next render relaunches via getBrowser (browserPromise=null). 0 or
// negative disables the close (old behavior: warm browser kept forever).
const IDLE_CLOSE_MS =
  parseInt(process.env.PDF_BROWSER_IDLE_MINUTES || '10', 10) * 60 * 1000;
let idleTimer: NodeJS.Timeout | null = null;
let rendersInFlight = 0;

function armIdleClose(): void {
  // `> 0` also rejects NaN from a garbage env value
  if (!(IDLE_CLOSE_MS > 0)) return;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    idleTimer = null;
    // Never yank the browser out from under a render; its completion re-arms
    if (rendersInFlight > 0) return;
    await closeBrowser();
  }, IDLE_CLOSE_MS);
  idleTimer.unref?.();
}

function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = puppeteer.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-software-rasterizer',
        '--disable-extensions',
      ],
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    }).catch((err) => {
      browserPromise = null; // relaunch next time
      throw err;
    });
  }
  return browserPromise;
}

async function renderWithBrowser<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
  armIdleClose();
  rendersInFlight++;
  const run = renderChain.then(async () => {
    try {
      const browser = await getBrowser();
      return await fn(browser);
    } finally {
      rendersInFlight--;
      armIdleClose();
    }
  });
  // Keep the chain usable even if this link rejects
  renderChain = run.then(() => undefined, () => undefined);
  return run;
}

export async function closeBrowser(): Promise<void> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const p = browserPromise;
  browserPromise = null;
  if (p) await p.then((b) => b.close()).catch(() => { /* already gone */ });
}

function mapToPuppeteerOptions(options: PDFOptions): PuppeteerPDFOptions {
  const puppeteerOpts: PuppeteerPDFOptions = {
    printBackground: options.printBackground ?? true,
  };

  if (options.format === 'Receipt') {
    puppeteerOpts.width = options.width || '80mm';
  } else if (options.format) {
    puppeteerOpts.format = options.format;
  }

  if (options.margin) {
    puppeteerOpts.margin = {
      top: options.margin.top || '20mm',
      right: options.margin.right || '15mm',
      bottom: options.margin.bottom || '20mm',
      left: options.margin.left || '15mm',
    };
  }

  return puppeteerOpts;
}

export function getCacheKey(templateName: string, data: object): string {
  const dataHash = JSON.stringify(data);
  return `${templateName}:${dataHash}`;
}

function isCacheValid(entry: PDFCacheEntry): boolean {
  return new Date() < entry.expiresAt;
}

export function clearCache(): void {
  pdfCache.clear();
}

export function clearExpiredCache(): void {
  for (const [key, entry] of pdfCache.entries()) {
    if (!isCacheValid(entry)) {
      pdfCache.delete(key);
    }
  }
}

export async function generatePDF(
  htmlContent: string,
  options: PDFOptions = {}
): Promise<Buffer> {
  return renderWithBrowser(async (browser) => {
    let page: Page | null = null;

    try {
      page = await browser.newPage();

      await page.setContent(htmlContent, {
        waitUntil: 'load',
        timeout: 10000,
      });

      // Receipt templates are self-contained (no external requests) —
      // network-idle waiting only added latency.

      const puppeteerOpts = mapToPuppeteerOptions(options);
      const pdfArrayBuffer = await page.pdf(puppeteerOpts);
      const pdfBuffer = Buffer.from(pdfArrayBuffer);

      return pdfBuffer;
    } finally {
      if (page) {
        await page.close();
      }
    }
  });
}

export async function renderTemplate(
  templateName: string,
  data: object
): Promise<string> {
  const template = await loadTemplate(templateName);
  return template(data);
}

export async function generatePDFWithTemplate(
  templateName: string,
  data: object,
  options: PDFOptions = {},
  useCache: boolean = true
): Promise<Buffer> {
  const cacheKey = getCacheKey(templateName, data);

  if (useCache && CACHE_ENABLED) {
    const cached = pdfCache.get(cacheKey);
    if (cached && isCacheValid(cached)) {
      cached.hitCount++;
      return cached.buffer;
    }
  }

  const htmlContent = await renderTemplate(templateName, data);
  const pdfBuffer = await generatePDF(htmlContent, options);

  if (useCache && CACHE_ENABLED) {
    const entry: PDFCacheEntry = {
      buffer: pdfBuffer,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + CACHE_TTL * 1000),
      hitCount: 0,
    };
    // Bound the cache: evict oldest-inserted entries past the cap so the Map
    // can never grow unbounded on a long-lived process
    while (pdfCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = pdfCache.keys().next().value;
      if (oldestKey === undefined) break;
      pdfCache.delete(oldestKey);
    }
    pdfCache.set(cacheKey, entry);
  }

  return pdfBuffer;
}

export async function generateReceiptPDF(receipt: ReceiptData): Promise<PDFGenerationResult> {
  const pdfBuffer = await generatePDFWithTemplate(
    'receipt-standard',
    receipt as unknown as object,
    {
      format: 'Receipt',
      printBackground: true,
      width: '80mm',
      margin: {
        top: '5mm',
        right: '5mm',
        bottom: '5mm',
        left: '5mm',
      },
    },
    false
  );

  // Receipt numbers may contain characters that are unsafe in filenames
  // (e.g. a prefix with separators) - sanitize like the invoice path
  const safeNumber = sanitizeFilename(receipt.receipt.receiptNumber);
  const filename = `receipt-${safeNumber}-${crypto.randomUUID()}.pdf`;

  // Like renderReceiptPDF: persisting the file is the caller's job
  // (savePDFToStorage with kind 'receipt')
  return {
    buffer: pdfBuffer,
    filename,
    generatedAt: new Date(),
    sizeBytes: pdfBuffer.length,
  };
}

export async function generateInvoicePDF(invoice: InvoiceTemplateData): Promise<PDFGenerationResult> {
  const template = await loadInvoiceTemplate('invoice-main');
  const htmlContent = template(invoice as unknown as object);

  const pdfBuffer = await generatePDF(htmlContent, INVOICE_PDF_OPTIONS);

  // Invoice numbers may contain path separators (Italian "n/year" format) -
  // sanitize so the number can't escape the storage directory
  const safeNumber = sanitizeFilename(invoice.invoice.invoiceNumber);
  const filename = `invoice-${safeNumber}-${crypto.randomUUID()}.pdf`;

  // Like renderReceiptPDF: persisting the file is the caller's job
  // (savePDFToStorage with kind 'invoice')
  return {
    buffer: pdfBuffer,
    filename,
    generatedAt: new Date(),
    sizeBytes: pdfBuffer.length,
  };
}

export type PDFStorageKind = 'receipt' | 'invoice';

export async function savePDFToStorage(
  buffer: Buffer,
  filename: string,
  kind: PDFStorageKind = 'receipt'
): Promise<string> {
  const dir = storagePathFor(kind);
  await fs.mkdir(dir, { recursive: true });
  // Filenames are built from document numbers that may embed admin-controlled
  // prefixes - sanitize so the name can never escape the storage directory
  const filePath = path.join(dir, sanitizeFilename(filename));
  await fs.writeFile(filePath, buffer);
  return filePath;
}

export async function getPDFPath(filename: string, kind: PDFStorageKind = 'receipt'): Promise<string> {
  return path.join(storagePathFor(kind), sanitizeFilename(filename));
}

export async function deletePDFFromStorage(filename: string, kind: PDFStorageKind = 'receipt'): Promise<void> {
  const filePath = path.join(storagePathFor(kind), sanitizeFilename(filename));
  try {
    await fs.unlink(filePath);
  } catch {
    // File doesn't exist, ignore
  }
}

export { STORAGE_PATH, INVOICE_STORAGE_PATH };
