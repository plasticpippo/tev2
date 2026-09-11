import { prisma } from '../prisma';
import { Settings } from '@prisma/client';

type TransactionClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Formats an invoice number. When year sequencing is enabled the number
 * carries the year segment, per Italian convention (e.g. "F12/2026").
 */
function formatInvoiceNumber(
  prefix: string,
  number: number,
  length: number,
  includeYear: boolean,
  year: number
): string {
  const paddedNumber = number.toString().padStart(length, '0');
  return includeYear ? `${prefix}${paddedNumber}/${year}` : `${prefix}${paddedNumber}`;
}

function getCurrentYear(): number {
  // Europe/Rome explicitly - the fiscal year segment must match the business
  // timezone even if the container TZ env ever changes
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', year: 'numeric' }).format(new Date()));
}

async function generateNextInvoiceNumberInternal(tx: TransactionClient, tenantId: number): Promise<string> {
  // MySQL has no transaction-scoped advisory locks. Lock the settings row
  // itself: InnoDB holds the row lock until commit, serializing concurrent
  // callers (within the same tenant) exactly like the old pg advisory lock did.
  await tx.$queryRaw`SELECT id FROM settings WHERE tenantId = ${tenantId} FOR UPDATE`;

  const settings = await tx.settings.findUnique({ where: { tenantId } });

  if (!settings) {
    throw new Error('Settings not found');
  }

  const currentYear = getCurrentYear();
  let nextNumber: number;
  let updateData: Partial<Settings>;
  const yearReset = settings.invoiceCurrentYear !== currentYear;

  if (settings.invoiceSequenceYear) {
    if (yearReset) {
      nextNumber = settings.invoiceStartNumber;
      updateData = {
        invoiceCurrentYear: currentYear,
        invoiceCurrentNumber: nextNumber,
      };
    } else {
      nextNumber = settings.invoiceCurrentNumber + 1;
      updateData = {
        invoiceCurrentNumber: nextNumber,
      };
    }
  } else {
    nextNumber = settings.invoiceCurrentNumber + 1;
    updateData = {
      invoiceCurrentNumber: nextNumber,
    };

    if (yearReset) {
      updateData.invoiceCurrentYear = currentYear;
    }
  }

  await tx.settings.update({
    where: { id: settings.id },
    data: updateData,
  });

  return formatInvoiceNumber(
    settings.invoicePrefix,
    nextNumber,
    settings.invoiceNumberLength,
    settings.invoiceSequenceYear,
    currentYear
  );
}

export async function generateNextInvoiceNumber(tenantId: number): Promise<string> {
  return await prisma.$transaction(async (tx) => {
    return generateNextInvoiceNumberInternal(tx, tenantId);
  });
}

export async function generateNextInvoiceNumberWithTx(tx: TransactionClient, tenantId: number): Promise<string> {
  return await generateNextInvoiceNumberInternal(tx, tenantId);
}
