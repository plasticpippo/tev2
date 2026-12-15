/*
  Invoices (fatture): mirrors the receipts structure with dueDate and no
  email automation. Includes its own numbering settings and generation queue.

-- AlterTable
*/
ALTER TABLE "settings" ADD COLUMN "invoice_prefix" TEXT NOT NULL DEFAULT 'F',
ADD COLUMN "invoice_number_length" INTEGER NOT NULL DEFAULT 4,
ADD COLUMN "invoice_start_number" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "invoice_sequence_year" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "invoice_current_year" INTEGER,
ADD COLUMN "invoice_current_number" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "invoice_payment_terms_days" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "customers" ADD COLUMN "fiscal_code" TEXT;

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('draft', 'issuing', 'issued', 'voided');

-- CreateTable
CREATE TABLE "invoices" (
    "id" SERIAL NOT NULL,
    "invoice_number" TEXT NOT NULL,
    "transaction_id" INTEGER NOT NULL,
    "customer_id" INTEGER,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'draft',
    "business_snapshot" JSONB NOT NULL,
    "customer_snapshot" JSONB,
    "subtotal" DECIMAL(10,2) NOT NULL,
    "tax" DECIMAL(10,2) NOT NULL,
    "tax_breakdown" JSONB,
    "discount" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "discount_reason" TEXT,
    "tip" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(10,2) NOT NULL,
    "payment_method" TEXT NOT NULL,
    "items_snapshot" JSONB NOT NULL,
    "notes" TEXT,
    "internal_notes" TEXT,
    "due_date" TIMESTAMP(3),
    "pdf_path" TEXT,
    "pdf_generated_at" TIMESTAMP(3),
    "issued_at" TIMESTAMP(3),
    "issued_by" INTEGER NOT NULL,
    "voided_at" TIMESTAMP(3),
    "void_reason" TEXT,
    "voided_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "issued_from_payment_modal" BOOLEAN NOT NULL DEFAULT false,
    "generation_status" TEXT NOT NULL DEFAULT 'pending',
    "generation_attempts" INTEGER NOT NULL DEFAULT 0,
    "last_generation_attempt" TIMESTAMP(3),
    "generation_error" TEXT,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_generation_queue" (
    "id" SERIAL NOT NULL,
    "invoice_id" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "invoice_generation_queue_pkey" PRIMARY KEY ("id")
);

-- CreateIndexes
CREATE UNIQUE INDEX "invoices_invoice_number_key" ON "invoices"("invoice_number");
-- A sale carries a receipt OR an invoice: one invoice per transaction, enforced
-- at the DB level (the receipt-side check remains application-level)
CREATE UNIQUE INDEX "invoices_transaction_id_key" ON "invoices"("transaction_id");
CREATE INDEX "invoices_customer_id_idx" ON "invoices"("customer_id");
CREATE INDEX "invoices_status_idx" ON "invoices"("status");
CREATE INDEX "invoices_issued_at_idx" ON "invoices"("issued_at");
CREATE INDEX "invoices_created_at_idx" ON "invoices"("created_at");
CREATE UNIQUE INDEX "invoice_generation_queue_invoice_id_key" ON "invoice_generation_queue"("invoice_id");
CREATE INDEX "invoice_generation_queue_status_next_attempt_at_idx" ON "invoice_generation_queue"("status", "next_attempt_at");

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_issued_by_fkey" FOREIGN KEY ("issued_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_generation_queue" ADD CONSTRAINT "invoice_generation_queue_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
