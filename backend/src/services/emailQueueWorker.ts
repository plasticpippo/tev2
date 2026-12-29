import cron, { ScheduledTask } from 'node-cron';
import { db } from '../db';
import { runAsTenant } from './tenantContext';
import { sendEmail, closeTransporter } from './emailService';
import { storagePathFor } from './pdfService';
import { logInfo, logError } from '../utils/logger';
import { listActiveTenants } from './tenantList';
import fs from 'fs/promises';
import path from 'path';


const BACKOFF_DELAYS = [
  1 * 60 * 1000,
  5 * 60 * 1000,
  15 * 60 * 1000,
  60 * 60 * 1000,
  6 * 60 * 60 * 1000,
];

const BATCH_SIZE = 10;
const POLL_INTERVAL = '*/30 * * * * *';

// Jobs stuck in 'processing' longer than this are reaped back to 'pending'.
// 10 minutes comfortably exceeds the longest legitimate send (SMTP timeouts
// are tens of seconds; the whole batch loop is seconds) while keeping the
// requeue latency well under an operator's notice.
const STUCK_PROCESSING_MS = 10 * 60 * 1000;

let scheduledJob: ScheduledTask | null = null;
let isProcessing = false;

export function initializeEmailWorker(): void {
  logInfo('Initializing email queue worker...');

  scheduledJob = cron.schedule(POLL_INTERVAL, async () => {
    // Workers run outside any request; fail-closed extension requires a tenant
    // context. TENANT-MERGE: iterate tenants from the Tenant table and call
    // runAsTenant per tenant instead of hardcoded 1.
    await processQueue();
  });

  logInfo('Email queue worker initialized (polling every 30 seconds)');
}

export function stopEmailWorker(): void {
  if (scheduledJob) {
    scheduledJob.stop();
    scheduledJob = null;
    logInfo('Email queue worker stopped');
  }

  // Close the cached email transporter to prevent resource leaks
  closeTransporter();
}

async function processQueue(): Promise<void> {
  if (isProcessing) {
    return;
  }

  isProcessing = true;

  try {
    // TENANT-MERGE: switch to db + runAsTenant loop — once db.ts becomes the
    // tenant-scoped client, every query inside processQueueForTenant is
    // auto-scoped to the tenant set by runAsTenant. Fallback [1] keeps
    // single-tenant deployments running pre-migration.
    const tenants = await listActiveTenants();
    for (const tenant of tenants) {
      await runAsTenant(tenant.id, () => processQueueForTenant());
    }
  } catch (error) {
    logError(error instanceof Error ? error : 'Error processing email queue');
  } finally {
    isProcessing = false;
  }
}

async function processQueueForTenant(): Promise<void> {
  try {
    // Reaper: a worker that died mid-send (crash, OOM kill, container restart)
    // leaves jobs in 'processing' forever. processedAt holds the claim lease
    // time, so anything still 'processing' with a lease older than
    // STUCK_PROCESSING_MS is requeued to 'pending' for another attempt.
    const reaped = await db.emailQueue.updateMany({
      where: {
        status: 'processing',
        processedAt: { lt: new Date(Date.now() - STUCK_PROCESSING_MS) },
      },
      data: { status: 'pending', lastError: 'Reaped: stuck in processing' },
    });
    if (reaped.count > 0) {
      logInfo(`Email queue reaper requeued ${reaped.count} stuck job(s) back to pending`);
    }

    const jobs = await db.emailQueue.findMany({
      where: {
        status: 'pending',
        OR: [
          { nextAttemptAt: null },
          { nextAttemptAt: { lte: new Date() } },
        ],
      },
      orderBy: [
        { priority: 'desc' },
        { createdAt: 'asc' },
      ],
      take: BATCH_SIZE,
    });

    for (const job of jobs) {
      await processJob(job);
    }
  } catch (error) {
    logError(error instanceof Error ? error : 'Error processing email queue');
  }
}

async function processJob(
  job: Awaited<ReturnType<typeof db.emailQueue.findUnique>> & { id: string },
): Promise<void> {
  try {
    // Atomic claim: only flip pending→processing if still pending. A second
    // worker (or a re-triggered poll) that fetched the same row loses the
    // race here (count 0) and skips, so each email is sent at most once.
    // processedAt doubles as the claim lease timestamp for the reaper (it is
    // overwritten with the true completion time on sent/failed).
    const claimedAt = new Date();
    const claim = await db.emailQueue.updateMany({
      where: { id: job.id, status: 'pending' },
      data: { status: 'processing', processedAt: claimedAt },
    });
    if (claim.count === 0) {
      logInfo(`Email job ${job.id} already claimed by another worker, skipping`);
      return;
    }

    const options: Parameters<typeof sendEmail>[0] = {
      to: job.recipientEmail,
      subject: job.subject,
      html: job.htmlContent,
      text: job.textContent,
    };

    if (job.attachmentPath && job.attachmentFilename) {
      // attachmentPath stores the receipt's bare pdfPath — resolve it under the
      // tenant-aware storage root (legacy STORAGE_PATH join broke tenants > 1)
      const fullAttachmentPath = path.join(storagePathFor('receipt'), job.attachmentPath);

      try {
        await fs.access(fullAttachmentPath, fs.constants.R_OK);
      } catch {
        logError(`PDF attachment not found: ${fullAttachmentPath}`, {
          jobId: job.id,
          receiptId: job.receiptId,
        });

        await db.$transaction(async (tx) => {
          await tx.emailQueue.update({
            where: { id: job.id },
            data: {
              status: 'failed',
              lastError: `PDF file not found: ${fullAttachmentPath}`,
              processedAt: new Date(),
            },
          });

          await tx.receipt.update({
            where: { id: job.receiptId },
            data: {
              emailStatus: 'failed',
              emailErrorMessage: `PDF file not found`,
              emailAttempts: { increment: 1 },
            },
          });
        });

        return;
      }

      options.attachments = [
        {
          filename: job.attachmentFilename,
          path: fullAttachmentPath,
        },
      ];

      // ponytail: fixed 10MB ceiling, matches typical SMTP limits; make configurable if a provider needs more
      const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
      const attachmentStat = await fs.stat(fullAttachmentPath);
      if (attachmentStat.size > MAX_ATTACHMENT_BYTES) {
        logError(`PDF attachment ${attachmentStat.size} bytes exceeds ${MAX_ATTACHMENT_BYTES} - sending without attachment`, {
          jobId: job.id,
          receiptId: job.receiptId,
        });
        delete options.attachments;
      }
    }

    const result = await sendEmail(options);

    if (result.success) {
      await db.$transaction(async (tx) => {
        await tx.emailQueue.update({
          where: { id: job.id },
          data: {
            status: 'sent',
            processedAt: new Date(),
            sentAt: new Date(),
          },
        });

        await tx.receipt.update({
          where: { id: job.receiptId },
          data: {
            emailedAt: new Date(),
            emailRecipient: job.recipientEmail,
            emailStatus: 'sent',
            emailAttempts: { increment: 1 },
          },
        });
      });

      logInfo(`Email sent successfully for receipt ${job.receiptId} (job ${job.id})`);
    } else {
      await handleSendFailure(job, result.error ?? 'Unknown error');
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unexpected error';
    logError(`Unexpected error processing email job ${job.id}: ${errorMessage}`);

    // Unexpected throws take the SAME retry ladder as a send failure — the old
    // behavior failed the job outright at attempts=0 and bypassed backoff.
    try {
      await handleSendFailure(job, errorMessage);
    } catch (updateError) {
      logError(`Failed to update email job ${job.id} and receipt after unexpected error: ${updateError instanceof Error ? updateError.message : String(updateError)}`);
    }
  }
}

/**
 * Shared failure ladder: increment attempts, requeue pending with backoff, and
 * fail only at maxAttempts. Truly permanent errors (attachment missing after a
 * fresh existence check) hard-fail in the attachment path instead.
 */
async function handleSendFailure(
  job: Awaited<ReturnType<typeof db.emailQueue.findUnique>> & { id: string },
  errorMessage: string,
): Promise<void> {
  const newAttempts = job.attempts + 1;

  if (newAttempts >= job.maxAttempts) {
    await db.$transaction(async (tx) => {
      await tx.emailQueue.update({
        where: { id: job.id },
        data: {
          status: 'failed',
          attempts: newAttempts,
          lastError: errorMessage,
          processedAt: new Date(),
        },
      });

      await tx.receipt.update({
        where: { id: job.receiptId },
        data: {
          emailStatus: 'failed',
          emailErrorMessage: errorMessage,
          emailAttempts: { increment: 1 },
        },
      });
    });

    logError(`Email job ${job.id} failed permanently after ${newAttempts} attempts: ${errorMessage}`);
    return;
  }

  const backoffIndex = Math.min(newAttempts - 1, BACKOFF_DELAYS.length - 1);
  const nextAttemptAt = new Date(Date.now() + BACKOFF_DELAYS[backoffIndex]);

  await db.$transaction(async (tx) => {
    await tx.emailQueue.update({
      where: { id: job.id },
      data: {
        status: 'pending',
        attempts: newAttempts,
        nextAttemptAt,
        lastError: errorMessage,
      },
    });

    await tx.receipt.update({
      where: { id: job.receiptId },
      data: {
        emailAttempts: { increment: 1 },
        emailErrorMessage: errorMessage,
      },
    });
  });

  logInfo(`Email job ${job.id} failed (attempt ${newAttempts}/${job.maxAttempts}), retrying at ${nextAttemptAt.toISOString()}`);
}

export default { initializeEmailWorker, stopEmailWorker };
