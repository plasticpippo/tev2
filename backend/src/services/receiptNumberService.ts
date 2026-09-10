import { prisma } from '../prisma';
import { Settings } from '@prisma/client';

type TransactionClient = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

function formatReceiptNumber(prefix: string, number: number, length: number): string {
  const paddedNumber = number.toString().padStart(length, '0');
  return `${prefix}${paddedNumber}`;
}

function getCurrentYear(): number {
  // Europe/Rome explicitly - the fiscal year segment must match the business
  // timezone even if the container TZ env ever changes
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', year: 'numeric' }).format(new Date()));
}

async function generateNextReceiptNumberInternal(tx: TransactionClient): Promise<string> {
  // MySQL has no transaction-scoped advisory locks. Lock the settings row
  // itself: InnoDB holds the row lock until commit, so concurrent callers
  // serialize here exactly as the old pg advisory lock did, and the
  // read-compute-update below becomes race-free.
  await tx.$queryRaw`SELECT id FROM settings WHERE id = 1 FOR UPDATE`;

  const settings = await tx.settings.findUnique({ where: { id: 1 } });

  if (!settings) {
    throw new Error('Settings not found');
  }

  const currentYear = getCurrentYear();
  let nextNumber: number;
  let updateData: Partial<Settings>;

  if (settings.receiptSequenceYear) {
    if (settings.receiptCurrentYear !== currentYear) {
      nextNumber = settings.receiptStartNumber;
      updateData = {
        receiptCurrentYear: currentYear,
        receiptCurrentNumber: nextNumber,
      };
    } else {
      nextNumber = settings.receiptCurrentNumber + 1;
      updateData = {
        receiptCurrentNumber: nextNumber,
      };
    }
  } else {
    nextNumber = settings.receiptCurrentNumber + 1;
    updateData = {
      receiptCurrentNumber: nextNumber,
    };

    if (settings.receiptCurrentYear !== currentYear) {
      updateData.receiptCurrentYear = currentYear;
    }
  }

  await tx.settings.update({
    where: { id: settings.id },
    data: updateData,
  });

  return formatReceiptNumber(settings.receiptPrefix, nextNumber, settings.receiptNumberLength);
}

export async function generateNextReceiptNumber(): Promise<string> {
  return await prisma.$transaction(async (tx) => {
    return generateNextReceiptNumberInternal(tx);
  });
}

export async function generateNextReceiptNumberWithTx(tx: TransactionClient): Promise<string> {
  return await generateNextReceiptNumberInternal(tx);
}

