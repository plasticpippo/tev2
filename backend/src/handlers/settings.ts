import express, { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { db } from '../db';
import type { Settings } from '../types';
import { authenticateToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/authorization';
import { logError, logInfo, logAuditEvent } from '../utils/logger';
import { getSchedulerStatus, clearSettingsCache } from '../services/businessDayScheduler';
import { Settings as PrismaSettings, TaxRate as PrismaTaxRate } from '@prisma/client';
import { testSmtpConnection, getEmailConfig } from '../services/emailService';
import { upload } from '../middleware/upload';
import { getTenantId } from '../middleware/tenant';
import { processLogo, deleteLogo, getLogoUrl } from '../services/logoUploadService';
import { mapLegacyStaffLoginMode } from './users';

export const settingsRouter = express.Router();

// GET masks the SMTP password with this value; the frontend PUTs the whole
// settings object back, so the mask must never be persisted as a real password.
const SMTP_PASSWORD_MASK = '********';

const emailTestRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: (req: any) => ({ error: typeof req.t === 'function' ? req.t('errors:settings.tooManyEmailTestRequests') : 'Too many requests' }),
  keyGenerator: (req: any) => {
    return req.user?.id?.toString() || req.ip;
  },
});

// Type for settings with included defaultTaxRate relation
type SettingsWithTaxRate = PrismaSettings & {
  defaultTaxRate: PrismaTaxRate | null;
};

// Helper function to format tax rate for response
function formatTaxRate(taxRate: PrismaTaxRate | null) {
  if (!taxRate) return null;
  return {
    id: taxRate.id,
    name: taxRate.name,
    rate: Number(taxRate.rate),
    ratePercent: `${(Number(taxRate.rate) * 100).toFixed(2)}%`,
    description: taxRate.description,
    isDefault: taxRate.isDefault,
    isActive: taxRate.isActive,
    createdAt: taxRate.createdAt.toISOString(),
    updatedAt: taxRate.updatedAt.toISOString(),
  };
}

// GET /api/settings - Get current settings
settingsRouter.get('/', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    // Get the tenant's settings row with default tax rate
    const settings = await db.settings.findUnique({
      where: { tenantId: getTenantId(req) },
      include: {
        defaultTaxRate: true,
      },
    }) as SettingsWithTaxRate | null;

    if (!settings) {
      // If no settings exist, return default values
      res.json({
        tax: {
          mode: 'none',
          defaultTaxRateId: null,
          defaultTaxRate: null,
        },
        businessDay: {
          autoStartTime: '06:00',
          businessDayEndHour: '06:00',
          lastManualClose: null,
          autoCloseEnabled: false
        },
        business: {
          name: null,
          address: null,
          city: null,
          postalCode: null,
          country: null,
          phone: null,
          email: null,
          vatNumber: null,
          logoPath: null,
          legalText: null
        },
        receipt: {
          prefix: 'R',
          numberLength: 6,
          startNumber: 1,
          sequenceYear: false,
          currentYear: null,
          currentNumber: 0
        },
        invoice: {
          prefix: 'F',
          numberLength: 4,
          startNumber: 1,
          sequenceYear: true,
          currentYear: null,
          currentNumber: 0,
          paymentTermsDays: 30
        },
email: {
        smtpHost: null,
        smtpPort: 587,
        smtpUser: null,
        smtpPassword: null,
        fromAddress: null,
        fromName: null,
        smtpSecure: false,
        enabled: false,
        autoEmailReceipts: false
      },
      receiptFromPaymentModal: {
        allowReceiptFromPaymentModal: true,
        receiptIssueDefaultSelected: false,
        receiptIssueMode: 'immediate'
      },
      features: {
        tabs: true,
        tables: true,
        invoices: true,
        customers: true,
        inventory: true
      },
      login: {
        staffLoginMode: 'PASSWORD' as const,
        ownerTokenDays: 1
      },
      passwordPolicy: {
        passwordMinLength: 12,
        passwordRequireDigit: false,
        passwordRequireUppercase: false,
        passwordRequireSymbol: false
      }
      });
      return;
    }

    // Format the default tax rate if present
    const defaultTaxRate = formatTaxRate(settings.defaultTaxRate);

    // Convert the database format to the expected format
    const logoUrl = settings.businessLogoPath ? getLogoUrl(settings.businessLogoPath) : null;

    const result: Settings = {
      tax: {
        mode: settings.taxMode as 'inclusive' | 'exclusive' | 'none',
        defaultTaxRateId: settings.defaultTaxRateId,
        defaultTaxRate: defaultTaxRate,
      },
      businessDay: {
        autoStartTime: settings.autoStartTime,
        businessDayEndHour: settings.businessDayEndHour,
        lastManualClose: settings.lastManualClose?.toISOString() || null,
        autoCloseEnabled: settings.autoCloseEnabled ?? false
      },
      business: {
        name: settings.businessName,
        address: settings.businessAddress,
        city: settings.businessCity,
        postalCode: settings.businessPostalCode,
        country: settings.businessCountry,
        phone: settings.businessPhone,
        email: settings.businessEmail,
        vatNumber: settings.vatNumber,
        logoPath: logoUrl,
        legalText: settings.businessLegalText
      },
      receipt: {
        prefix: settings.receiptPrefix,
        numberLength: settings.receiptNumberLength,
        startNumber: settings.receiptStartNumber,
        sequenceYear: settings.receiptSequenceYear,
        currentYear: settings.receiptCurrentYear,
        currentNumber: settings.receiptCurrentNumber
      },
      invoice: {
        prefix: settings.invoicePrefix,
        numberLength: settings.invoiceNumberLength,
        startNumber: settings.invoiceStartNumber,
        sequenceYear: settings.invoiceSequenceYear,
        currentYear: settings.invoiceCurrentYear,
        currentNumber: settings.invoiceCurrentNumber,
        paymentTermsDays: settings.invoicePaymentTermsDays
      },
email: {
      smtpHost: settings.emailSmtpHost,
      smtpPort: settings.emailSmtpPort,
      smtpUser: settings.emailSmtpUser,
      smtpPassword: settings.emailSmtpPassword ? SMTP_PASSWORD_MASK : null,
      fromAddress: settings.emailFromAddress,
      fromName: settings.emailFromName,
      smtpSecure: settings.emailSmtpSecure,
      enabled: settings.emailEnabled,
      autoEmailReceipts: settings.autoEmailReceipts
    },
    receiptFromPaymentModal: {
      allowReceiptFromPaymentModal: settings.allowReceiptFromPaymentModal ?? true,
      receiptIssueDefaultSelected: settings.receiptIssueDefaultSelected ?? false,
      receiptIssueMode: (settings.receiptIssueMode ?? 'immediate') as 'immediate' | 'draft'
    },
    features: {
      tabs: settings.tabsEnabled ?? true,
      tables: settings.tablesEnabled ?? true,
      invoices: settings.invoicesEnabled ?? true,
      customers: settings.customersEnabled ?? true,
      inventory: settings.inventoryEnabled ?? true
    },
    login: {
      staffLoginMode: mapLegacyStaffLoginMode(settings.staffLoginMode),
      ownerTokenDays: settings.ownerTokenDays ?? 1
    },
    passwordPolicy: {
      passwordMinLength: settings.passwordMinLength ?? 12,
      passwordRequireDigit: settings.passwordRequireDigit ?? false,
      passwordRequireUppercase: settings.passwordRequireUppercase ?? false,
      passwordRequireSymbol: settings.passwordRequireSymbol ?? false
    }
  };

  res.json(result);
} catch (error) {
  logError(error instanceof Error ? error : 'Error fetching settings', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:settings.fetchFailed') });
  }
});

// POST /api/settings/logo - Upload business logo
settingsRouter.post('/logo', authenticateToken, requireAdmin, upload.single('logo') as any, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    if (!req.file) {
      res.status(400).json({ error: t('errors:settings.noFileUploaded') });
      return;
    }

    const file = req.file as Express.Multer.File;
    const uploadResult = await processLogo({
      fieldname: file.fieldname,
      originalname: file.originalname,
      encoding: file.encoding,
      mimetype: file.mimetype,
      buffer: file.buffer,
      size: file.size,
    }, getTenantId(req));

    if (!uploadResult.success) {
      res.status(400).json({ error: uploadResult.error });
      return;
    }

    const existingSettings = await db.settings.findUnique({ where: { tenantId: getTenantId(req) } });

    // Replace flow: unlink the old logo file, otherwise it orphans on disk
    // once the settings row points at the new path
    if (existingSettings?.businessLogoPath && existingSettings.businessLogoPath !== uploadResult.path) {
      await deleteLogo(existingSettings.businessLogoPath);
    }

    if (existingSettings) {
      await db.settings.update({
        where: { id: existingSettings.id },
        data: { businessLogoPath: uploadResult.path },
      });
    } else {
      await db.settings.create({
        data: {
          tenantId: getTenantId(req),
          taxMode: 'none',
          autoStartTime: '06:00',
          businessDayEndHour: '06:00',
          businessLogoPath: uploadResult.path,
        },
      });
    }

    clearSettingsCache();
    logInfo('Business logo uploaded', { correlationId: (req as any).correlationId });

    const logoUrl = uploadResult.path ? getLogoUrl(uploadResult.path) : '';
    res.json({
      success: true,
      path: uploadResult.path,
      url: logoUrl,
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error uploading logo', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:settings.failedToUploadLogo') });
  }
});

// DELETE /api/settings/logo - Delete business logo
settingsRouter.delete('/logo', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const existingSettings = await db.settings.findUnique({ where: { tenantId: getTenantId(req) } });

    if (!existingSettings || !existingSettings.businessLogoPath) {
      res.status(404).json({ error: t('errors:settings.noLogoFound') });
      return;
    }

    const oldLogoPath = existingSettings.businessLogoPath;
    await deleteLogo(oldLogoPath);

    await db.settings.update({
      where: { id: existingSettings.id },
      data: { businessLogoPath: null },
    });

    clearSettingsCache();
    logInfo('Business logo deleted', { correlationId: (req as any).correlationId });

    res.json({ success: true });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error deleting logo', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:settings.failedToDeleteLogo') });
  }
});

// PUT /api/settings - Update settings (requires admin role)
settingsRouter.put('/', authenticateToken, requireAdmin, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { tax, businessDay, business, receipt, invoice, email, receiptFromPaymentModal, features, login, passwordPolicy } = req.body as Settings;

    const validTaxModes = ['inclusive', 'exclusive', 'none'];
    if (tax?.mode !== undefined && !validTaxModes.includes(tax.mode)) {
      res.status(400).json({ error: t('errors:settings.invalidTaxMode') });
      return;
    }

    // Validate receiptIssueMode if provided
    if (receiptFromPaymentModal?.receiptIssueMode !== undefined) {
      if (receiptFromPaymentModal.receiptIssueMode !== 'immediate' && receiptFromPaymentModal.receiptIssueMode !== 'draft') {
        res.status(400).json({ error: t('errors:settings.invalidReceiptIssueMode') });
        return;
      }
    }

    // Validate login settings — the 4 modes are all valid (USER_LIST /
    // USER_LIST_PIN are manager-unlock-gated since 2026-11-26); unknown
    // values are rejected.
    if (login?.staffLoginMode !== undefined && !['PASSWORD', 'PIN', 'USER_LIST', 'USER_LIST_PIN'].includes(login.staffLoginMode)) {
      res.status(400).json({ error: t('errors:validation.invalidValue') });
      return;
    }
    if (login?.ownerTokenDays !== undefined && (login.ownerTokenDays < 1 || login.ownerTokenDays > 7 || !Number.isInteger(login.ownerTokenDays))) {
      res.status(400).json({ error: t('errors:validation.outOfRange') });
      return;
    }

    // Business name prints on receipts/invoices: cap it like the customer form.
    if (typeof business?.name === 'string' && business.name.length > 100) {
      res.status(400).json({ error: t('errors:settings.businessNameTooLong') });
      return;
    }

    // Password policy: min length clamped to 4-16 on write
    if (passwordPolicy?.passwordMinLength !== undefined) {
      if (passwordPolicy.passwordMinLength < 4 || passwordPolicy.passwordMinLength > 16 || !Number.isInteger(passwordPolicy.passwordMinLength)) {
        res.status(400).json({ error: t('errors:validation.outOfRange') });
        return;
      }
    }

    // Validate defaultTaxRateId if provided
    if (tax?.defaultTaxRateId !== undefined && tax.defaultTaxRateId !== null) {
      const taxRate = await db.taxRate.findFirst({
        where: { id: tax.defaultTaxRateId },
      });

      if (!taxRate) {
        res.status(400).json({ error: t('errors:settings.invalidDefaultTaxRate') });
        return;
      }

      if (!taxRate.isActive) {
        res.status(400).json({ error: t('errors:settings.cannotSetInactiveAsDefault') });
        return;
      }
    }

    // Validate email configuration if email is enabled
    if (email?.enabled) {
      if (!email.smtpHost || !email.smtpUser || !email.fromAddress) {
        res.status(400).json({ error: t('errors:settings.emailConfigIncomplete') });
        return;
      }
      if (email.smtpPort < 1 || email.smtpPort > 65535) {
        res.status(400).json({ error: t('errors:settings.invalidSmtpPort') });
        return;
      }
    }

    // Validate receipt configuration
    if (receipt) {
      // The prefix flows into PDF filenames and Content-Disposition headers,
      // so restrict it to a strictly filename-safe character set
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(receipt.prefix)) {
        res.status(400).json({ error: t('errors:settings.invalidReceiptPrefix') });
        return;
      }
      if (receipt.numberLength < 1 || receipt.numberLength > 20) {
        res.status(400).json({ error: t('errors:settings.invalidReceiptNumberLength') });
        return;
      }
      if (receipt.startNumber < 1) {
        res.status(400).json({ error: t('errors:settings.invalidReceiptStartNumber') });
        return;
      }
    }

    // Validate invoice configuration
    if (invoice) {
      if (!/^[A-Za-z0-9_-]{1,16}$/.test(invoice.prefix)) {
        res.status(400).json({ error: t('errors:settings.invalidInvoicePrefix') });
        return;
      }
      if (invoice.numberLength < 1 || invoice.numberLength > 20) {
        res.status(400).json({ error: t('errors:settings.invalidInvoiceNumberLength') });
        return;
      }
      if (invoice.startNumber < 1) {
        res.status(400).json({ error: t('errors:settings.invalidInvoiceStartNumber') });
        return;
      }
      if (invoice.paymentTermsDays < 0 || invoice.paymentTermsDays > 365) {
        res.status(400).json({ error: t('errors:settings.invalidInvoicePaymentTermsDays') });
        return;
      }
    }

    // Get the tenant's settings row or create it
    const tenantId = getTenantId(req);
    const existingSettings = await db.settings.findUnique({ where: { tenantId } });

    // Fiscal counter monotonicity: the receipt/invoice current numbers are
    // gap-integrity sequences — once issued, a number can never be rewound or
    // the next allocation would re-issue an already-printed fiscal number.
    // Reject any update that would move either counter DOWN (409).
    if (existingSettings) {
      if (
        receipt?.currentNumber !== undefined &&
        receipt.currentNumber < existingSettings.receiptCurrentNumber
      ) {
        res.status(409).json({ error: t('errors:settings.receiptCounterCannotDecrease', { current: existingSettings.receiptCurrentNumber, requested: receipt.currentNumber }) });
        return;
      }
      if (
        invoice?.currentNumber !== undefined &&
        invoice.currentNumber < existingSettings.invoiceCurrentNumber
      ) {
        res.status(409).json({ error: t('errors:settings.invoiceCounterCannotDecrease', { current: existingSettings.invoiceCurrentNumber, requested: invoice.currentNumber }) });
        return;
      }
    }

    let settings: SettingsWithTaxRate;

    if (existingSettings) {
      // Update existing settings
      settings = await db.settings.update({
        where: { id: existingSettings.id },
        data: {
          taxMode: tax?.mode,
          defaultTaxRateId: tax?.defaultTaxRateId !== undefined ? tax.defaultTaxRateId : existingSettings.defaultTaxRateId,
          autoStartTime: businessDay?.autoStartTime,
          businessDayEndHour: businessDay?.businessDayEndHour,
          autoCloseEnabled: businessDay?.autoCloseEnabled ?? false,
          lastManualClose: businessDay?.lastManualClose ? new Date(businessDay.lastManualClose) : null,
          businessName: business?.name !== undefined ? business.name : existingSettings.businessName,
          businessAddress: business?.address !== undefined ? business.address : existingSettings.businessAddress,
          businessCity: business?.city !== undefined ? business.city : existingSettings.businessCity,
          businessPostalCode: business?.postalCode !== undefined ? business.postalCode : existingSettings.businessPostalCode,
          businessCountry: business?.country !== undefined ? business.country : existingSettings.businessCountry,
          businessPhone: business?.phone !== undefined ? business.phone : existingSettings.businessPhone,
          businessEmail: business?.email !== undefined ? business.email : existingSettings.businessEmail,
          vatNumber: business?.vatNumber !== undefined ? business.vatNumber : existingSettings.vatNumber,
          businessLegalText: business?.legalText !== undefined ? business.legalText : existingSettings.businessLegalText,
          receiptPrefix: receipt?.prefix !== undefined ? receipt.prefix : existingSettings.receiptPrefix,
          receiptNumberLength: receipt?.numberLength !== undefined ? receipt.numberLength : existingSettings.receiptNumberLength,
          receiptStartNumber: receipt?.startNumber !== undefined ? receipt.startNumber : existingSettings.receiptStartNumber,
          receiptSequenceYear: receipt?.sequenceYear !== undefined ? receipt.sequenceYear : existingSettings.receiptSequenceYear,
          receiptCurrentYear: receipt?.currentYear !== undefined ? receipt.currentYear : existingSettings.receiptCurrentYear,
          receiptCurrentNumber: receipt?.currentNumber !== undefined ? receipt.currentNumber : existingSettings.receiptCurrentNumber,
          invoicePrefix: invoice?.prefix !== undefined ? invoice.prefix : existingSettings.invoicePrefix,
          invoiceNumberLength: invoice?.numberLength !== undefined ? invoice.numberLength : existingSettings.invoiceNumberLength,
          invoiceStartNumber: invoice?.startNumber !== undefined ? invoice.startNumber : existingSettings.invoiceStartNumber,
          invoiceSequenceYear: invoice?.sequenceYear !== undefined ? invoice.sequenceYear : existingSettings.invoiceSequenceYear,
          invoiceCurrentYear: invoice?.currentYear !== undefined ? invoice.currentYear : existingSettings.invoiceCurrentYear,
          invoiceCurrentNumber: invoice?.currentNumber !== undefined ? invoice.currentNumber : existingSettings.invoiceCurrentNumber,
          invoicePaymentTermsDays: invoice?.paymentTermsDays !== undefined ? invoice.paymentTermsDays : existingSettings.invoicePaymentTermsDays,
          emailSmtpHost: email?.smtpHost !== undefined ? email.smtpHost : existingSettings.emailSmtpHost,
          emailSmtpPort: email?.smtpPort !== undefined ? email.smtpPort : existingSettings.emailSmtpPort,
          emailSmtpUser: email?.smtpUser !== undefined ? email.smtpUser : existingSettings.emailSmtpUser,
          // Mask round-trip guard: the client PUTs back what GET showed. A
          // mask value means "keep the stored password", never overwrite it.
          emailSmtpPassword: email?.smtpPassword !== undefined && email.smtpPassword !== SMTP_PASSWORD_MASK
            ? email.smtpPassword
            : existingSettings.emailSmtpPassword,
          emailFromAddress: email?.fromAddress !== undefined ? email.fromAddress : existingSettings.emailFromAddress,
          emailFromName: email?.fromName !== undefined ? email.fromName : existingSettings.emailFromName,
emailSmtpSecure: email?.smtpSecure !== undefined ? email.smtpSecure : existingSettings.emailSmtpSecure,
      emailEnabled: email?.enabled !== undefined ? email.enabled : existingSettings.emailEnabled,
      autoEmailReceipts: email?.autoEmailReceipts !== undefined ? email.autoEmailReceipts : existingSettings.autoEmailReceipts,
      allowReceiptFromPaymentModal: receiptFromPaymentModal?.allowReceiptFromPaymentModal !== undefined ? receiptFromPaymentModal.allowReceiptFromPaymentModal : existingSettings.allowReceiptFromPaymentModal,
      receiptIssueDefaultSelected: receiptFromPaymentModal?.receiptIssueDefaultSelected !== undefined ? receiptFromPaymentModal.receiptIssueDefaultSelected : existingSettings.receiptIssueDefaultSelected,
      receiptIssueMode: receiptFromPaymentModal?.receiptIssueMode !== undefined ? receiptFromPaymentModal.receiptIssueMode : existingSettings.receiptIssueMode,
      tabsEnabled: features?.tabs !== undefined ? features.tabs : existingSettings.tabsEnabled,
      tablesEnabled: features?.tables !== undefined ? features.tables : existingSettings.tablesEnabled,
      invoicesEnabled: features?.invoices !== undefined ? features.invoices : existingSettings.invoicesEnabled,
      customersEnabled: features?.customers !== undefined ? features.customers : existingSettings.customersEnabled,
      inventoryEnabled: features?.inventory !== undefined ? features.inventory : existingSettings.inventoryEnabled,
      staffLoginMode: login?.staffLoginMode !== undefined ? login.staffLoginMode : existingSettings.staffLoginMode,
      ownerTokenDays: login?.ownerTokenDays !== undefined ? login.ownerTokenDays : existingSettings.ownerTokenDays,
      passwordMinLength: passwordPolicy?.passwordMinLength !== undefined ? passwordPolicy.passwordMinLength : existingSettings.passwordMinLength,
      passwordRequireDigit: passwordPolicy?.passwordRequireDigit !== undefined ? passwordPolicy.passwordRequireDigit : existingSettings.passwordRequireDigit,
      passwordRequireUppercase: passwordPolicy?.passwordRequireUppercase !== undefined ? passwordPolicy.passwordRequireUppercase : existingSettings.passwordRequireUppercase,
      passwordRequireSymbol: passwordPolicy?.passwordRequireSymbol !== undefined ? passwordPolicy.passwordRequireSymbol : existingSettings.passwordRequireSymbol,
      },
      include: {
        defaultTaxRate: true,
      },
    }) as SettingsWithTaxRate;
    } else {
      // Create new settings record
      settings = await db.settings.create({
        data: {
          tenantId,
          taxMode: tax?.mode ?? 'none',
          defaultTaxRateId: tax?.defaultTaxRateId ?? null,
          autoStartTime: businessDay?.autoStartTime ?? '06:00',
          businessDayEndHour: businessDay?.businessDayEndHour ?? '06:00',
          autoCloseEnabled: businessDay?.autoCloseEnabled ?? false,
          lastManualClose: businessDay?.lastManualClose ? new Date(businessDay.lastManualClose) : null,
          businessName: business?.name ?? null,
          businessAddress: business?.address ?? null,
          businessCity: business?.city ?? null,
          businessPostalCode: business?.postalCode ?? null,
          businessCountry: business?.country ?? null,
          businessPhone: business?.phone ?? null,
          businessEmail: business?.email ?? null,
          vatNumber: business?.vatNumber ?? null,
          businessLegalText: business?.legalText ?? null,
          receiptPrefix: receipt?.prefix ?? 'R',
          receiptNumberLength: receipt?.numberLength ?? 6,
          receiptStartNumber: receipt?.startNumber ?? 1,
          receiptSequenceYear: receipt?.sequenceYear ?? false,
          receiptCurrentYear: receipt?.currentYear ?? null,
          receiptCurrentNumber: receipt?.currentNumber ?? 0,
          invoicePrefix: invoice?.prefix ?? 'F',
          invoiceNumberLength: invoice?.numberLength ?? 4,
          invoiceStartNumber: invoice?.startNumber ?? 1,
          invoiceSequenceYear: invoice?.sequenceYear ?? true,
          invoiceCurrentYear: invoice?.currentYear ?? null,
          invoiceCurrentNumber: invoice?.currentNumber ?? 0,
          invoicePaymentTermsDays: invoice?.paymentTermsDays ?? 30,
          emailSmtpHost: email?.smtpHost ?? null,
          emailSmtpPort: email?.smtpPort ?? 587,
          emailSmtpUser: email?.smtpUser ?? null,
          emailSmtpPassword: email?.smtpPassword ?? null,
          emailFromAddress: email?.fromAddress ?? null,
          emailFromName: email?.fromName ?? null,
emailSmtpSecure: email?.smtpSecure ?? false,
      emailEnabled: email?.enabled ?? false,
      autoEmailReceipts: email?.autoEmailReceipts ?? false,
      allowReceiptFromPaymentModal: receiptFromPaymentModal?.allowReceiptFromPaymentModal ?? true,
      receiptIssueDefaultSelected: receiptFromPaymentModal?.receiptIssueDefaultSelected ?? false,
      receiptIssueMode: receiptFromPaymentModal?.receiptIssueMode ?? 'immediate',
      tabsEnabled: features?.tabs ?? true,
      tablesEnabled: features?.tables ?? true,
      invoicesEnabled: features?.invoices ?? true,
      customersEnabled: features?.customers ?? true,
      inventoryEnabled: features?.inventory ?? true,
      staffLoginMode: login?.staffLoginMode ?? 'PASSWORD',
      ownerTokenDays: login?.ownerTokenDays ?? 1,
      passwordMinLength: passwordPolicy?.passwordMinLength ?? 12,
      passwordRequireDigit: passwordPolicy?.passwordRequireDigit ?? false,
      passwordRequireUppercase: passwordPolicy?.passwordRequireUppercase ?? false,
      passwordRequireSymbol: passwordPolicy?.passwordRequireSymbol ?? false,
      },
      include: {
        defaultTaxRate: true,
      },
    }) as SettingsWithTaxRate;
    }

    // Clear the scheduler's settings cache so it picks up the new settings
    clearSettingsCache();
    logInfo('Settings updated, scheduler cache cleared');

    // Format the default tax rate if present
    const defaultTaxRate = formatTaxRate(settings.defaultTaxRate);

    // Convert the database format to the expected format
    const result: Settings = {
      tax: {
        mode: settings.taxMode as 'inclusive' | 'exclusive' | 'none',
        defaultTaxRateId: settings.defaultTaxRateId,
        defaultTaxRate: defaultTaxRate,
      },
      businessDay: {
        autoStartTime: settings.autoStartTime,
        businessDayEndHour: settings.businessDayEndHour,
        lastManualClose: settings.lastManualClose?.toISOString() || null,
        autoCloseEnabled: settings.autoCloseEnabled ?? false
      },
      business: {
        name: settings.businessName,
        address: settings.businessAddress,
        city: settings.businessCity,
        postalCode: settings.businessPostalCode,
        country: settings.businessCountry,
        phone: settings.businessPhone,
        email: settings.businessEmail,
        vatNumber: settings.vatNumber,
        logoPath: settings.businessLogoPath ? getLogoUrl(settings.businessLogoPath) : null,
        legalText: settings.businessLegalText
      },
      receipt: {
        prefix: settings.receiptPrefix,
        numberLength: settings.receiptNumberLength,
        startNumber: settings.receiptStartNumber,
        sequenceYear: settings.receiptSequenceYear,
        currentYear: settings.receiptCurrentYear,
        currentNumber: settings.receiptCurrentNumber
      },
      invoice: {
        prefix: settings.invoicePrefix,
        numberLength: settings.invoiceNumberLength,
        startNumber: settings.invoiceStartNumber,
        sequenceYear: settings.invoiceSequenceYear,
        currentYear: settings.invoiceCurrentYear,
        currentNumber: settings.invoiceCurrentNumber,
        paymentTermsDays: settings.invoicePaymentTermsDays
      },
email: {
      smtpHost: settings.emailSmtpHost,
      smtpPort: settings.emailSmtpPort,
      smtpUser: settings.emailSmtpUser,
      smtpPassword: settings.emailSmtpPassword ? SMTP_PASSWORD_MASK : null,
      fromAddress: settings.emailFromAddress,
      fromName: settings.emailFromName,
      smtpSecure: settings.emailSmtpSecure,
      enabled: settings.emailEnabled,
      autoEmailReceipts: settings.autoEmailReceipts
    },
    receiptFromPaymentModal: {
      allowReceiptFromPaymentModal: settings.allowReceiptFromPaymentModal ?? true,
      receiptIssueDefaultSelected: settings.receiptIssueDefaultSelected ?? false,
      receiptIssueMode: (settings.receiptIssueMode ?? 'immediate') as 'immediate' | 'draft'
    },
    features: {
      tabs: settings.tabsEnabled ?? true,
      tables: settings.tablesEnabled ?? true,
      invoices: settings.invoicesEnabled ?? true,
      customers: settings.customersEnabled ?? true,
      inventory: settings.inventoryEnabled ?? true
    },
    login: {
      staffLoginMode: mapLegacyStaffLoginMode(settings.staffLoginMode),
      ownerTokenDays: settings.ownerTokenDays ?? 1
    },
    passwordPolicy: {
      passwordMinLength: settings.passwordMinLength ?? 12,
      passwordRequireDigit: settings.passwordRequireDigit ?? false,
      passwordRequireUppercase: settings.passwordRequireUppercase ?? false,
      passwordRequireSymbol: settings.passwordRequireSymbol ?? false
    }
  };

  res.json(result);
} catch (error) {
  logError(error instanceof Error ? error : 'Error updating settings', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:settings.updateFailed') });
  }
});

// GET /api/settings/business-day-status - Get scheduler status
settingsRouter.get('/business-day-status', authenticateToken, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const status = getSchedulerStatus();
    // lastCloseTime is scheduler process memory (reset on every restart); the
    // latest dailyClosings row is the durable source of truth for the UI.
    const lastClosing = await db.dailyClosing.findFirst({
      orderBy: { closedAt: 'desc' },
      select: { closedAt: true },
    });
    const lastCloseTime = lastClosing?.closedAt ?? status.lastCloseTime;

    res.json({
      scheduler: {
        isRunning: status.isRunning,
        isClosingInProgress: status.isClosingInProgress,
        lastCloseTime: lastCloseTime?.toISOString() || null,
        nextScheduledClose: status.nextScheduledClose?.toISOString() || null
      },
      businessDay: {
        autoCloseEnabled: status.autoCloseEnabled,
        businessDayEndHour: status.businessDayEndHour
      }
    });
  } catch (error) {
    logError(error instanceof Error ? error : 'Error fetching business day status', {
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({ error: t('errors:settings.fetchFailed') });
  }
});

settingsRouter.post('/email/test', authenticateToken, requireAdmin, emailTestRateLimiter, async (req: Request, res: Response) => {
  const t = req.t.bind(req);
  try {
    const { recipient } = req.body;

    const config = await getEmailConfig();

    let testRecipient: string | undefined;
    if (recipient) {
      if (typeof recipient !== 'string') {
        res.status(400).json({ error: t('errors:settings.invalidRecipientEmailFormat') });
        return;
      }
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(recipient)) {
        res.status(400).json({ error: t('errors:settings.invalidRecipientEmailAddress') });
        return;
      }
      testRecipient = recipient;
    } else if (config.fromAddress) {
      testRecipient = config.fromAddress;
    }

    if (!config.enabled) {
      res.status(400).json({
        success: false,
        message: t('errors:settings.emailServiceDisabled'),
        error: t('errors:settings.emailDisabledCode'),
      });
      return;
    }

    logInfo('SMTP test requested', {
      userId: (req as any).user?.id,
      hasCustomRecipient: !!recipient,
      correlationId: (req as any).correlationId,
    });

    const result = await testSmtpConnection(testRecipient);

    logAuditEvent(
      'CONFIG_CHANGED',
      'SMTP configuration test',
      {
        success: result.success,
        host: config.host,
        port: config.port,
        responseTime: result.details?.responseTime,
      },
      result.success ? 'low' : 'medium',
      {
        userId: (req as any).user?.id,
        username: (req as any).user?.username,
        correlationId: (req as any).correlationId,
      }
    );

    if (result.success) {
      res.json({
        success: true,
        message: result.message,
        details: result.details,
      });
    } else {
      const statusCode = result.error === 'SMTP_AUTH_FAILED' ? 401 :
                         result.error === 'SMTP_CONNECTION_FAILED' ? 503 :
                         result.error === 'SMTP_TIMEOUT' ? 504 :
                         400;
      res.status(statusCode).json({
        success: false,
        message: result.message,
        error: result.error,
      });
    }
  } catch (error) {
    logError('SMTP test endpoint error', {
      error: error instanceof Error ? error.message : 'Unknown error',
      correlationId: (req as any).correlationId,
    });
    res.status(500).json({
      success: false,
      message: t('errors:settings.failedToTestSmtp'),
      error: t('errors:settings.internalErrorCode'),
    });
  }
});

export default settingsRouter;
