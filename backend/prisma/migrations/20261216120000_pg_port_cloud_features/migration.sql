-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('ACTIVE', 'DISABLED', 'ARCHIVED');

-- DropForeignKey
ALTER TABLE "cost_history" DROP CONSTRAINT "cost_history_stockItemId_fkey";

-- DropForeignKey
ALTER TABLE "inventory_count_items" DROP CONSTRAINT "inventory_count_items_stockItemId_fkey";

-- DropForeignKey
ALTER TABLE "stock_adjustments" DROP CONSTRAINT "stock_adjustments_stockItemId_fkey";

-- DropForeignKey
ALTER TABLE "stock_consumption_ledger" DROP CONSTRAINT "stock_consumption_ledger_stockItemId_fkey";

-- DropForeignKey
ALTER TABLE "stock_consumptions" DROP CONSTRAINT "stock_consumptions_stockItemId_fkey";

-- DropForeignKey
ALTER TABLE "table_checks" DROP CONSTRAINT "table_checks_tableId_fkey";

-- DropForeignKey
ALTER TABLE "tables" DROP CONSTRAINT "tables_roomId_fkey";

-- DropForeignKey
ALTER TABLE "variance_report_items" DROP CONSTRAINT "variance_report_items_stockItemId_fkey";

-- DropIndex
DROP INDEX "invoices_invoice_number_idx";

-- DropIndex
DROP INDEX "invoices_invoice_number_key";

-- DropIndex
DROP INDEX "invoices_transaction_id_idx";

-- DropIndex
DROP INDEX "receipts_customer_id_idx";

-- DropIndex
DROP INDEX "receipts_receipt_number_key";

-- DropIndex
DROP INDEX "revoked_tokens_tokenDigest_key";

-- DropIndex
DROP INDEX "shared_layout_positions_sharedLayoutId_variantId_key";

-- DropIndex
DROP INDEX "stock_consumptions_variant_id_stock_item_id_key";

-- DropIndex
DROP INDEX "tables_room_id_name_key";

-- DropIndex
DROP INDEX "tabs_name_key";

-- DropIndex
DROP INDEX "tax_rates_name_key";

-- DropIndex
DROP INDEX "transactions_idempotencyKey_key";

-- DropIndex
DROP INDEX "users_username_key";

-- DropIndex
DROP INDEX "variant_layouts_tillId_categoryId_variantId_key";

-- AlterTable
ALTER TABLE "categories" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "cost_history" ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "stockItemId" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "daily_closings" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "email_queue" DROP CONSTRAINT "email_queue_pkey",
ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "id" SET DATA TYPE TEXT,
ADD CONSTRAINT "email_queue_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "inventory_count_items" ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "stockItemId" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "inventory_counts" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "invoice_generation_queue" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "order_activity_logs" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "order_sessions" DROP CONSTRAINT "order_sessions_pkey",
ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "id" SET DATA TYPE TEXT,
ADD CONSTRAINT "order_sessions_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "product_variants" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "receipt_audit_logs" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "receipt_generation_queue" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "receipts" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "revoked_tokens" DROP CONSTRAINT "revoked_tokens_pkey",
ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "id" SET DATA TYPE TEXT,
ADD CONSTRAINT "revoked_tokens_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "rooms" DROP CONSTRAINT "rooms_pkey",
ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "id" SET DATA TYPE TEXT,
ADD CONSTRAINT "rooms_pkey" PRIMARY KEY ("id");

-- AlterTable
CREATE SEQUENCE settings_id_seq;
ALTER TABLE "settings" ADD COLUMN     "customers_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "inventory_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "invoices_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "owner_token_days" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "password_min_length" INTEGER NOT NULL DEFAULT 12,
ADD COLUMN     "password_require_digit" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "password_require_symbol" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "password_require_uppercase" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "staff_login_mode" TEXT NOT NULL DEFAULT 'PASSWORD',
ADD COLUMN     "tables_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "tabs_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "id" SET DEFAULT nextval('settings_id_seq');
ALTER SEQUENCE settings_id_seq OWNED BY "settings"."id";

-- AlterTable
ALTER TABLE "shared_layout_positions" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "shared_layouts" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "stock_adjustments" ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "stockItemId" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "stock_consumption_ledger" ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "stockItemId" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "stock_consumption_versions" ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "stockItemId" SET DATA TYPE TEXT,
ALTER COLUMN "versionGroupId" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "stock_consumptions" ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "stockItemId" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "stock_items" DROP CONSTRAINT "stock_items_pkey",
ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "id" SET DATA TYPE TEXT,
ADD CONSTRAINT "stock_items_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "table_checks" DROP CONSTRAINT "table_checks_pkey",
ADD COLUMN     "payments" JSONB,
ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "id" SET DATA TYPE TEXT,
ALTER COLUMN "tableId" SET DATA TYPE TEXT,
ADD CONSTRAINT "table_checks_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "tables" DROP CONSTRAINT "tables_pkey",
ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "id" SET DATA TYPE TEXT,
ALTER COLUMN "roomId" SET DATA TYPE TEXT,
ADD CONSTRAINT "tables_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "tabs" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "tax_rates" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "tills" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "transaction_audit_logs" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "transaction_items" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "email" TEXT,
ADD COLUMN     "pin" TEXT,
ADD COLUMN     "public_id" TEXT,
ADD COLUMN     "tenantId" INTEGER,
ADD COLUMN     "totp_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "totp_secret" VARCHAR(255);

-- AlterTable
ALTER TABLE "variance_report_items" ADD COLUMN     "tenantId" INTEGER,
ALTER COLUMN "stockItemId" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "variance_reports" ADD COLUMN     "tenantId" INTEGER;

-- AlterTable
ALTER TABLE "variant_layouts" ADD COLUMN     "tenantId" INTEGER;

-- CreateTable
CREATE TABLE "Tenant" (
    "id" SERIAL NOT NULL,
    "public_id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Europe/Rome',
    "status" "TenantStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "access_until" TIMESTAMP(3),
    "archived_at" TIMESTAMP(3),

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" SERIAL NOT NULL,
    "public_id" TEXT NOT NULL,
    "client_device_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "last_user_id" INTEGER,
    "last_seen_at" TIMESTAMP(3),
    "last_ip" TEXT,
    "user_agent" TEXT,
    "till_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tenant_id" INTEGER NOT NULL,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "backup_jobs" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "output" TEXT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "tenantId" INTEGER NOT NULL,

    CONSTRAINT "backup_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tenant_id" INTEGER NOT NULL,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_audit_logs" (
    "id" SERIAL NOT NULL,
    "action" TEXT NOT NULL,
    "tenantId" INTEGER,
    "tenantName" TEXT,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "erasure_logs" (
    "id" SERIAL NOT NULL,
    "scope" TEXT NOT NULL,
    "tenantId" INTEGER,
    "pseudonymousRef" TEXT NOT NULL,
    "erased_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "performedBy" TEXT NOT NULL,
    "details" TEXT,

    CONSTRAINT "erasure_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_public_id_key" ON "Tenant"("public_id");

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_slug_key" ON "Tenant"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "devices_public_id_key" ON "devices"("public_id");

-- CreateIndex
CREATE INDEX "devices_tenant_id_idx" ON "devices"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "devices_tenant_id_client_device_id_key" ON "devices"("tenant_id", "client_device_id");

-- CreateIndex
CREATE INDEX "backup_jobs_tenantId_idx" ON "backup_jobs"("tenantId");

-- CreateIndex
CREATE INDEX "backup_jobs_status_startedAt_idx" ON "backup_jobs"("status", "startedAt");

-- CreateIndex
CREATE INDEX "password_reset_tokens_tenant_id_idx" ON "password_reset_tokens"("tenant_id");

-- CreateIndex
CREATE INDEX "password_reset_tokens_token_hash_idx" ON "password_reset_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_reset_tokens_user_id_idx" ON "password_reset_tokens"("user_id");

-- CreateIndex
CREATE INDEX "categories_tenantId_idx" ON "categories"("tenantId");

-- CreateIndex
CREATE INDEX "cost_history_tenantId_idx" ON "cost_history"("tenantId");

-- CreateIndex
CREATE INDEX "customers_tenantId_idx" ON "customers"("tenantId");

-- CreateIndex
CREATE INDEX "daily_closings_tenantId_idx" ON "daily_closings"("tenantId");

-- CreateIndex
CREATE INDEX "email_queue_tenantId_idx" ON "email_queue"("tenantId");

-- CreateIndex
CREATE INDEX "inventory_count_items_tenantId_idx" ON "inventory_count_items"("tenantId");

-- CreateIndex
CREATE INDEX "inventory_counts_tenantId_idx" ON "inventory_counts"("tenantId");

-- CreateIndex
CREATE INDEX "invoice_generation_queue_tenantId_idx" ON "invoice_generation_queue"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_transaction_id_key" ON "invoices"("transaction_id");

-- CreateIndex
CREATE INDEX "invoices_tenantId_idx" ON "invoices"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_tenantId_invoice_number_key" ON "invoices"("tenantId", "invoice_number");

-- CreateIndex
CREATE INDEX "order_activity_logs_tenantId_idx" ON "order_activity_logs"("tenantId");

-- CreateIndex
CREATE INDEX "order_sessions_tenantId_idx" ON "order_sessions"("tenantId");

-- CreateIndex
CREATE INDEX "product_variants_tenantId_idx" ON "product_variants"("tenantId");

-- CreateIndex
CREATE INDEX "products_tenantId_idx" ON "products"("tenantId");

-- CreateIndex
CREATE INDEX "receipt_audit_logs_tenantId_idx" ON "receipt_audit_logs"("tenantId");

-- CreateIndex
CREATE INDEX "receipt_generation_queue_tenantId_idx" ON "receipt_generation_queue"("tenantId");

-- CreateIndex
CREATE INDEX "receipts_tenantId_idx" ON "receipts"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "receipts_tenantId_receipt_number_key" ON "receipts"("tenantId", "receipt_number");

-- CreateIndex
CREATE INDEX "revoked_tokens_tenantId_idx" ON "revoked_tokens"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "revoked_tokens_tenantId_tokenDigest_key" ON "revoked_tokens"("tenantId", "tokenDigest");

-- CreateIndex
CREATE INDEX "rooms_tenantId_idx" ON "rooms"("tenantId");

-- CreateIndex
CREATE INDEX "settings_tenantId_idx" ON "settings"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "settings_tenantId_key" ON "settings"("tenantId");

-- CreateIndex
CREATE INDEX "shared_layout_positions_tenantId_idx" ON "shared_layout_positions"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "shared_layout_positions_tenantId_sharedLayoutId_variantId_key" ON "shared_layout_positions"("tenantId", "sharedLayoutId", "variantId");

-- CreateIndex
CREATE INDEX "shared_layouts_tenantId_idx" ON "shared_layouts"("tenantId");

-- CreateIndex
CREATE INDEX "stock_adjustments_tenantId_idx" ON "stock_adjustments"("tenantId");

-- CreateIndex
CREATE INDEX "stock_consumption_ledger_tenantId_idx" ON "stock_consumption_ledger"("tenantId");

-- CreateIndex
CREATE INDEX "stock_consumption_versions_tenantId_idx" ON "stock_consumption_versions"("tenantId");

-- CreateIndex
CREATE INDEX "stock_consumptions_tenantId_idx" ON "stock_consumptions"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_consumptions_tenantId_variantId_stockItemId_key" ON "stock_consumptions"("tenantId", "variantId", "stockItemId");

-- CreateIndex
CREATE INDEX "stock_items_tenantId_idx" ON "stock_items"("tenantId");

-- CreateIndex
CREATE INDEX "table_checks_tenantId_idx" ON "table_checks"("tenantId");

-- CreateIndex
CREATE INDEX "tables_tenantId_idx" ON "tables"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "tables_tenantId_roomId_name_key" ON "tables"("tenantId", "roomId", "name");

-- CreateIndex
CREATE INDEX "tabs_tenantId_idx" ON "tabs"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "tabs_tenantId_name_key" ON "tabs"("tenantId", "name");

-- CreateIndex
CREATE INDEX "tax_rates_tenantId_idx" ON "tax_rates"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "tax_rates_tenantId_name_key" ON "tax_rates"("tenantId", "name");

-- CreateIndex
CREATE INDEX "tills_tenantId_idx" ON "tills"("tenantId");

-- CreateIndex
CREATE INDEX "transaction_audit_logs_tenantId_idx" ON "transaction_audit_logs"("tenantId");

-- CreateIndex
CREATE INDEX "transaction_items_tenantId_idx" ON "transaction_items"("tenantId");

-- CreateIndex
CREATE INDEX "transactions_tenantId_idx" ON "transactions"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_tenantId_idempotencyKey_key" ON "transactions"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "users_public_id_key" ON "users"("public_id");

-- CreateIndex
CREATE INDEX "users_tenantId_idx" ON "users"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "users_tenantId_username_key" ON "users"("tenantId", "username");

-- CreateIndex
CREATE UNIQUE INDEX "users_tenantId_email_key" ON "users"("tenantId", "email");

-- CreateIndex
CREATE INDEX "variance_report_items_tenantId_idx" ON "variance_report_items"("tenantId");

-- CreateIndex
CREATE INDEX "variance_reports_tenantId_idx" ON "variance_reports"("tenantId");

-- CreateIndex
CREATE INDEX "variant_layouts_tenantId_idx" ON "variant_layouts"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "variant_layouts_tenantId_tillId_categoryId_variantId_key" ON "variant_layouts"("tenantId", "tillId", "categoryId", "variantId");

-- Tenancy backfill (PG port of multi_tenant_core pattern: tenantId added
-- NULLABLE above -> seed Tenant 1 ('legacy') -> backfill to 1 -> NOT NULL,
-- so the FKs below validate). users.public_id backfilled with v4 UUIDs
-- (schema @default(uuid())) before SET NOT NULL (4 pre-existing users).

INSERT INTO "Tenant" ("id", "public_id", "slug", "name", "timezone", "status")
SELECT 1, gen_random_uuid()::text, 'legacy', 'Legacy', 'Europe/Rome', 'ACTIVE'
WHERE NOT EXISTS (SELECT 1 FROM "Tenant" WHERE "id" = 1);
SELECT setval(pg_get_serial_sequence('"Tenant"', 'id'), 1, true);

UPDATE "users" SET "public_id" = gen_random_uuid()::text WHERE "public_id" IS NULL;
ALTER TABLE "users" ALTER COLUMN "public_id" SET NOT NULL;

-- Backfill legacy single-tenant rows -> tenant 1
UPDATE "categories" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "cost_history" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "customers" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "daily_closings" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "email_queue" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "inventory_count_items" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "inventory_counts" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "invoice_generation_queue" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "invoices" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "order_activity_logs" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "order_sessions" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "product_variants" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "products" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "receipt_audit_logs" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "receipt_generation_queue" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "receipts" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "revoked_tokens" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "rooms" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "settings" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "shared_layout_positions" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "shared_layouts" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "stock_adjustments" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "stock_consumption_ledger" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "stock_consumption_versions" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "stock_consumptions" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "stock_items" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "table_checks" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "tables" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "tabs" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "tax_rates" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "tills" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "transaction_audit_logs" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "transaction_items" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "transactions" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "users" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "variance_report_items" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "variance_reports" SET "tenantId" = 1 WHERE "tenantId" IS NULL;
UPDATE "variant_layouts" SET "tenantId" = 1 WHERE "tenantId" IS NULL;

-- Tighten to NOT NULL
ALTER TABLE "categories" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "cost_history" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "customers" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "daily_closings" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "email_queue" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "inventory_count_items" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "inventory_counts" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "invoice_generation_queue" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "invoices" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "order_activity_logs" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "order_sessions" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "product_variants" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "products" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "receipt_audit_logs" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "receipt_generation_queue" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "receipts" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "revoked_tokens" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "rooms" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "settings" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "shared_layout_positions" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "shared_layouts" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "stock_adjustments" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "stock_consumption_ledger" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "stock_consumption_versions" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "stock_consumptions" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "stock_items" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "table_checks" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "tables" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "tabs" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "tax_rates" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "tills" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "transaction_audit_logs" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "transaction_items" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "transactions" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "users" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "variance_report_items" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "variance_reports" ALTER COLUMN "tenantId" SET NOT NULL;
ALTER TABLE "variant_layouts" ALTER COLUMN "tenantId" SET NOT NULL;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revoked_tokens" ADD CONSTRAINT "revoked_tokens_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_consumptions" ADD CONSTRAINT "stock_consumptions_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_consumptions" ADD CONSTRAINT "stock_consumptions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_consumption_versions" ADD CONSTRAINT "stock_consumption_versions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_consumption_ledger" ADD CONSTRAINT "stock_consumption_ledger_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_consumption_ledger" ADD CONSTRAINT "stock_consumption_ledger_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_items" ADD CONSTRAINT "transaction_items_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tables" ADD CONSTRAINT "tables_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tables" ADD CONSTRAINT "tables_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_checks" ADD CONSTRAINT "table_checks_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "tables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_checks" ADD CONSTRAINT "table_checks_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tabs" ADD CONSTRAINT "tabs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_last_user_id_fkey" FOREIGN KEY ("last_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_till_id_fkey" FOREIGN KEY ("till_id") REFERENCES "tills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tills" ADD CONSTRAINT "tills_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_activity_logs" ADD CONSTRAINT "order_activity_logs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settings" ADD CONSTRAINT "settings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tax_rates" ADD CONSTRAINT "tax_rates_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_closings" ADD CONSTRAINT "daily_closings_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_sessions" ADD CONSTRAINT "order_sessions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variant_layouts" ADD CONSTRAINT "variant_layouts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shared_layouts" ADD CONSTRAINT "shared_layouts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shared_layout_positions" ADD CONSTRAINT "shared_layout_positions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_queue" ADD CONSTRAINT "email_queue_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_audit_logs" ADD CONSTRAINT "receipt_audit_logs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "receipt_generation_queue" ADD CONSTRAINT "receipt_generation_queue_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_generation_queue" ADD CONSTRAINT "invoice_generation_queue_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_history" ADD CONSTRAINT "cost_history_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_history" ADD CONSTRAINT "cost_history_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_counts" ADD CONSTRAINT "inventory_counts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_count_items" ADD CONSTRAINT "inventory_count_items_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_count_items" ADD CONSTRAINT "inventory_count_items_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance_reports" ADD CONSTRAINT "variance_reports_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance_report_items" ADD CONSTRAINT "variance_report_items_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "stock_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance_report_items" ADD CONSTRAINT "variance_report_items_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transaction_audit_logs" ADD CONSTRAINT "transaction_audit_logs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backup_jobs" ADD CONSTRAINT "backup_jobs_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "stock_consumption_versions_version_group_id_idx" RENAME TO "stock_consumption_versions_versionGroupId_idx";

