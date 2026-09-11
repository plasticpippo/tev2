-- Multi-tenant core: Tenant model + tenantId on every model.
-- Hand-edited from prisma migrate diff output to be safe on existing data:
--   1. tenantId columns are added NULLABLE (no DEFAULT tricks)
--   2. explicit backfill to tenant 1 (the 'legacy' tenant)
--   3. ALTER to NOT NULL, then FKs + composite uniques + indexes
-- Tenant 1 ('legacy') and its Settings row are seeded here, idempotently.
-- NOTE: tenant_id backfill assumes single-tenant legacy data -> tenant 1.

-- CreateTable
CREATE TABLE `Tenant` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `slug` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `timezone` VARCHAR(191) NOT NULL DEFAULT 'Europe/Rome',
    `status` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Tenant_slug_key`(`slug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Seed tenant 1 ('legacy') + its Settings row, idempotent
INSERT INTO `Tenant` (`id`, `slug`, `name`, `timezone`, `status`)
SELECT 1, 'legacy', 'Legacy', 'Europe/Rome', 'ACTIVE'
WHERE NOT EXISTS (SELECT 1 FROM `Tenant` WHERE `id` = 1);

ALTER TABLE `settings` ADD COLUMN `tenantId` INTEGER NULL;

INSERT INTO `settings` (`id`, `tenantId`, `taxMode`, `autoStartTime`)
SELECT 1, 1, 'none', '06:00'
WHERE NOT EXISTS (SELECT 1 FROM `settings` WHERE `id` = 1);

-- UpdateTable: add tenantId NULLABLE first (backfill comes before NOT NULL)

ALTER TABLE `users` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `revoked_tokens` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `products` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `product_variants` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `stock_consumptions` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `stock_consumption_versions` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `stock_consumption_ledger` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `categories` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `transactions` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `transaction_items` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `rooms` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `tables` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `table_checks` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `tabs` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `tills` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `stock_items` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `stock_adjustments` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `order_activity_logs` ADD COLUMN `tenantId` INTEGER NULL;


ALTER TABLE `tax_rates` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `daily_closings` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `order_sessions` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `variant_layouts` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `shared_layouts` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `shared_layout_positions` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `customers` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `receipts` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `email_queue` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `receipt_audit_logs` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `receipt_generation_queue` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `invoices` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `invoice_generation_queue` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `cost_history` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `inventory_counts` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `inventory_count_items` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `variance_reports` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `variance_report_items` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `transaction_audit_logs` ADD COLUMN `tenantId` INTEGER NULL;

ALTER TABLE `backup_jobs` ADD COLUMN `tenantId` INTEGER NULL;


-- Backfill: legacy single-tenant data belongs to tenant 1 (explicit, idempotent-ish)

UPDATE `users` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `revoked_tokens` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `products` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `product_variants` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `stock_consumptions` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `stock_consumption_versions` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `stock_consumption_ledger` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `categories` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `transactions` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `transaction_items` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `rooms` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `tables` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `table_checks` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `tabs` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `tills` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `stock_items` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `stock_adjustments` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `order_activity_logs` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `settings` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `tax_rates` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `daily_closings` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `order_sessions` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `variant_layouts` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `shared_layouts` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `shared_layout_positions` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `customers` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `receipts` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `email_queue` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `receipt_audit_logs` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `receipt_generation_queue` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `invoices` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `invoice_generation_queue` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `cost_history` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `inventory_counts` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `inventory_count_items` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `variance_reports` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `variance_report_items` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `transaction_audit_logs` SET `tenantId` = 1 WHERE `tenantId` IS NULL;

UPDATE `backup_jobs` SET `tenantId` = 1 WHERE `tenantId` IS NULL;


-- Verify backfill completed: abort the migration if any row was missed
CREATE TABLE `_mt_backfill_check` (`t` VARCHAR(64) NOT NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'users' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `users` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'revoked_tokens' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `revoked_tokens` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'products' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `products` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'product_variants' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `product_variants` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'stock_consumptions' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `stock_consumptions` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'stock_consumption_versions' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `stock_consumption_versions` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'stock_consumption_ledger' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `stock_consumption_ledger` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'categories' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `categories` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'transactions' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `transactions` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'transaction_items' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `transaction_items` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'rooms' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `rooms` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'tables' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `tables` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'table_checks' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `table_checks` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'tabs' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `tabs` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'tills' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `tills` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'stock_items' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `stock_items` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'stock_adjustments' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `stock_adjustments` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'order_activity_logs' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `order_activity_logs` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'settings' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `settings` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'tax_rates' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `tax_rates` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'daily_closings' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `daily_closings` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'order_sessions' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `order_sessions` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'variant_layouts' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `variant_layouts` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'shared_layouts' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `shared_layouts` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'shared_layout_positions' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `shared_layout_positions` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'customers' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `customers` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'receipts' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `receipts` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'email_queue' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `email_queue` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'receipt_audit_logs' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `receipt_audit_logs` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'receipt_generation_queue' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `receipt_generation_queue` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'invoices' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `invoices` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'invoice_generation_queue' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `invoice_generation_queue` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'cost_history' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `cost_history` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'inventory_counts' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `inventory_counts` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'inventory_count_items' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `inventory_count_items` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'variance_reports' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `variance_reports` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'variance_report_items' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `variance_report_items` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'transaction_audit_logs' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `transaction_audit_logs` WHERE `tenantId` IS NULL);

INSERT INTO `_mt_backfill_check` (`t`) SELECT 'backup_jobs' FROM (SELECT 1) x WHERE EXISTS (SELECT 1 FROM `backup_jobs` WHERE `tenantId` IS NULL);


-- Tighten to NOT NULL

ALTER TABLE `users` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `revoked_tokens` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `products` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `product_variants` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `stock_consumptions` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `stock_consumption_versions` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `stock_consumption_ledger` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `categories` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `transactions` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `transaction_items` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `rooms` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `tables` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `table_checks` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `tabs` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `tills` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `stock_items` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `stock_adjustments` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `order_activity_logs` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `settings` MODIFY `tenantId` INTEGER NOT NULL;
-- Drop the singleton DEFAULT '1' on settings.id so each tenant's Settings row gets its own PK
ALTER TABLE `settings` MODIFY `id` INTEGER NOT NULL AUTO_INCREMENT;

ALTER TABLE `tax_rates` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `daily_closings` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `order_sessions` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `variant_layouts` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `shared_layouts` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `shared_layout_positions` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `customers` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `receipts` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `email_queue` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `receipt_audit_logs` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `receipt_generation_queue` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `invoices` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `invoice_generation_queue` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `cost_history` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `inventory_counts` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `inventory_count_items` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `variance_reports` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `variance_report_items` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `transaction_audit_logs` MODIFY `tenantId` INTEGER NOT NULL;

ALTER TABLE `backup_jobs` MODIFY `tenantId` INTEGER NOT NULL;


-- DropIndex (old tenant-global uniques, replaced by tenant-scoped composites)

-- DropIndex
DROP INDEX `users_username_key` ON `users`;


-- DropIndex
DROP INDEX `revoked_tokens_tokenDigest_key` ON `revoked_tokens`;


-- DropIndex (composite unique backs two FKs; drop/recreate FKs around it)
ALTER TABLE `stock_consumptions` DROP FOREIGN KEY `stock_consumptions_variantId_fkey`;
ALTER TABLE `stock_consumptions` DROP FOREIGN KEY `stock_consumptions_stockItemId_fkey`;
DROP INDEX `stock_consumptions_variantId_stockItemId_key` ON `stock_consumptions`;
ALTER TABLE `stock_consumptions` ADD CONSTRAINT `stock_consumptions_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `product_variants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `stock_consumptions` ADD CONSTRAINT `stock_consumptions_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `stock_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- DropIndex
DROP INDEX `transactions_idempotencyKey_key` ON `transactions`;


-- DropIndex
DROP INDEX `tables_roomId_name_key` ON `tables`;


-- DropIndex
DROP INDEX `tabs_name_key` ON `tabs`;


-- DropIndex
DROP INDEX `tax_rates_name_key` ON `tax_rates`;


-- DropIndex
DROP INDEX `variant_layouts_tillId_categoryId_variantId_key` ON `variant_layouts`;


-- DropIndex
DROP INDEX `shared_layout_positions_sharedLayoutId_variantId_key` ON `shared_layout_positions`;


-- DropIndex
DROP INDEX `receipts_receipt_number_key` ON `receipts`;


ALTER TABLE `receipts` DROP FOREIGN KEY `receipts_transaction_id_fkey`;
DROP INDEX `receipts_transaction_id_key` ON `receipts`;
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_transaction_id_fkey` FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `receipt_generation_queue` DROP FOREIGN KEY `receipt_generation_queue_receipt_id_fkey`;
DROP INDEX `receipt_generation_queue_receipt_id_key` ON `receipt_generation_queue`;
ALTER TABLE `receipt_generation_queue` ADD CONSTRAINT `receipt_generation_queue_receipt_id_fkey` FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- DropIndex
DROP INDEX `invoices_invoice_number_key` ON `invoices`;


ALTER TABLE `invoices` DROP FOREIGN KEY `invoices_transaction_id_fkey`;
DROP INDEX `invoices_transaction_id_key` ON `invoices`;
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_transaction_id_fkey` FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `invoice_generation_queue` DROP FOREIGN KEY `invoice_generation_queue_invoice_id_fkey`;
DROP INDEX `invoice_generation_queue_invoice_id_key` ON `invoice_generation_queue`;
ALTER TABLE `invoice_generation_queue` ADD CONSTRAINT `invoice_generation_queue_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;



-- CreateIndex (tenant-scoped uniques + tenantId indexes)

-- CreateIndex
CREATE UNIQUE INDEX `users_tenantId_username_key` ON `users`(`tenantId`, `username`);


-- CreateIndex
CREATE UNIQUE INDEX `revoked_tokens_tenantId_tokenDigest_key` ON `revoked_tokens`(`tenantId`, `tokenDigest`);


-- CreateIndex
CREATE UNIQUE INDEX `stock_consumptions_tenantId_variantId_stockItemId_key` ON `stock_consumptions`(`tenantId`, `variantId`, `stockItemId`);


-- CreateIndex
CREATE UNIQUE INDEX `transactions_tenantId_idempotencyKey_key` ON `transactions`(`tenantId`, `idempotencyKey`);


-- CreateIndex
CREATE UNIQUE INDEX `tables_tenantId_roomId_name_key` ON `tables`(`tenantId`, `roomId`, `name`);


-- CreateIndex
CREATE UNIQUE INDEX `tabs_tenantId_name_key` ON `tabs`(`tenantId`, `name`);


-- CreateIndex
CREATE UNIQUE INDEX `tax_rates_tenantId_name_key` ON `tax_rates`(`tenantId`, `name`);


-- CreateIndex
CREATE UNIQUE INDEX `variant_layouts_tenantId_tillId_categoryId_variantId_key` ON `variant_layouts`(`tenantId`, `tillId`, `categoryId`, `variantId`);


-- CreateIndex
CREATE UNIQUE INDEX `shared_layout_positions_tenantId_sharedLayoutId_variantId_key` ON `shared_layout_positions`(`tenantId`, `sharedLayoutId`, `variantId`);


-- CreateIndex
CREATE UNIQUE INDEX `receipts_tenantId_receipt_number_key` ON `receipts`(`tenantId`, `receipt_number`);


-- CreateIndex
CREATE UNIQUE INDEX `receipts_transaction_id_key` ON `receipts`(`transaction_id`);


-- CreateIndex
CREATE UNIQUE INDEX `receipt_generation_queue_receipt_id_key` ON `receipt_generation_queue`(`receipt_id`);


-- CreateIndex
CREATE UNIQUE INDEX `invoices_tenantId_invoice_number_key` ON `invoices`(`tenantId`, `invoice_number`);


-- CreateIndex
CREATE UNIQUE INDEX `invoices_transaction_id_key` ON `invoices`(`transaction_id`);


-- CreateIndex
CREATE UNIQUE INDEX `invoice_generation_queue_invoice_id_key` ON `invoice_generation_queue`(`invoice_id`);


-- CreateIndex
CREATE UNIQUE INDEX `settings_tenantId_key` ON `settings`(`tenantId`);


-- CreateIndex
CREATE INDEX `users_tenantId_idx` ON `users`(`tenantId`);


-- CreateIndex
CREATE INDEX `revoked_tokens_tenantId_idx` ON `revoked_tokens`(`tenantId`);


-- CreateIndex
CREATE INDEX `products_tenantId_idx` ON `products`(`tenantId`);


-- CreateIndex
CREATE INDEX `product_variants_tenantId_idx` ON `product_variants`(`tenantId`);


-- CreateIndex
CREATE INDEX `stock_consumptions_tenantId_idx` ON `stock_consumptions`(`tenantId`);


-- CreateIndex
CREATE INDEX `stock_consumption_versions_tenantId_idx` ON `stock_consumption_versions`(`tenantId`);


-- CreateIndex
CREATE INDEX `stock_consumption_ledger_tenantId_idx` ON `stock_consumption_ledger`(`tenantId`);


-- CreateIndex
CREATE INDEX `categories_tenantId_idx` ON `categories`(`tenantId`);


-- CreateIndex
CREATE INDEX `transactions_tenantId_idx` ON `transactions`(`tenantId`);


-- CreateIndex
CREATE INDEX `transaction_items_tenantId_idx` ON `transaction_items`(`tenantId`);


-- CreateIndex
CREATE INDEX `rooms_tenantId_idx` ON `rooms`(`tenantId`);


-- CreateIndex
CREATE INDEX `tables_tenantId_idx` ON `tables`(`tenantId`);


-- CreateIndex
CREATE INDEX `table_checks_tenantId_idx` ON `table_checks`(`tenantId`);


-- CreateIndex
CREATE INDEX `tabs_tenantId_idx` ON `tabs`(`tenantId`);


-- CreateIndex
CREATE INDEX `tills_tenantId_idx` ON `tills`(`tenantId`);


-- CreateIndex
CREATE INDEX `stock_items_tenantId_idx` ON `stock_items`(`tenantId`);


-- CreateIndex
CREATE INDEX `stock_adjustments_tenantId_idx` ON `stock_adjustments`(`tenantId`);


-- CreateIndex
CREATE INDEX `order_activity_logs_tenantId_idx` ON `order_activity_logs`(`tenantId`);


-- CreateIndex
CREATE INDEX `settings_tenantId_idx` ON `settings`(`tenantId`);


-- CreateIndex
CREATE INDEX `tax_rates_tenantId_idx` ON `tax_rates`(`tenantId`);


-- CreateIndex
CREATE INDEX `daily_closings_tenantId_idx` ON `daily_closings`(`tenantId`);


-- CreateIndex
CREATE INDEX `order_sessions_tenantId_idx` ON `order_sessions`(`tenantId`);


-- CreateIndex
CREATE INDEX `variant_layouts_tenantId_idx` ON `variant_layouts`(`tenantId`);


-- CreateIndex
CREATE INDEX `shared_layouts_tenantId_idx` ON `shared_layouts`(`tenantId`);


-- CreateIndex
CREATE INDEX `shared_layout_positions_tenantId_idx` ON `shared_layout_positions`(`tenantId`);


-- CreateIndex
CREATE INDEX `customers_tenantId_idx` ON `customers`(`tenantId`);


-- CreateIndex
CREATE INDEX `receipts_tenantId_idx` ON `receipts`(`tenantId`);


-- CreateIndex
CREATE INDEX `email_queue_tenantId_idx` ON `email_queue`(`tenantId`);


-- CreateIndex
CREATE INDEX `receipt_audit_logs_tenantId_idx` ON `receipt_audit_logs`(`tenantId`);


-- CreateIndex
CREATE INDEX `receipt_generation_queue_tenantId_idx` ON `receipt_generation_queue`(`tenantId`);


-- CreateIndex
CREATE INDEX `invoices_tenantId_idx` ON `invoices`(`tenantId`);


-- CreateIndex
CREATE INDEX `invoice_generation_queue_tenantId_idx` ON `invoice_generation_queue`(`tenantId`);


-- CreateIndex
CREATE INDEX `cost_history_tenantId_idx` ON `cost_history`(`tenantId`);


-- CreateIndex
CREATE INDEX `inventory_counts_tenantId_idx` ON `inventory_counts`(`tenantId`);


-- CreateIndex
CREATE INDEX `inventory_count_items_tenantId_idx` ON `inventory_count_items`(`tenantId`);


-- CreateIndex
CREATE INDEX `variance_reports_tenantId_idx` ON `variance_reports`(`tenantId`);


-- CreateIndex
CREATE INDEX `variance_report_items_tenantId_idx` ON `variance_report_items`(`tenantId`);


-- CreateIndex
CREATE INDEX `transaction_audit_logs_tenantId_idx` ON `transaction_audit_logs`(`tenantId`);


-- CreateIndex
CREATE INDEX `backup_jobs_tenantId_idx` ON `backup_jobs`(`tenantId`);



-- AddForeignKey (tenant relations; children stay within-tenant by construction)

ALTER TABLE `users` ADD CONSTRAINT `users_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `revoked_tokens` ADD CONSTRAINT `revoked_tokens_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `products` ADD CONSTRAINT `products_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `product_variants` ADD CONSTRAINT `product_variants_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `stock_consumptions` ADD CONSTRAINT `stock_consumptions_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `stock_consumption_versions` ADD CONSTRAINT `stock_consumption_versions_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `stock_consumption_ledger` ADD CONSTRAINT `stock_consumption_ledger_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `categories` ADD CONSTRAINT `categories_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `transactions` ADD CONSTRAINT `transactions_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `transaction_items` ADD CONSTRAINT `transaction_items_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `rooms` ADD CONSTRAINT `rooms_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `tables` ADD CONSTRAINT `tables_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `table_checks` ADD CONSTRAINT `table_checks_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `tabs` ADD CONSTRAINT `tabs_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `tills` ADD CONSTRAINT `tills_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `stock_items` ADD CONSTRAINT `stock_items_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `order_activity_logs` ADD CONSTRAINT `order_activity_logs_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `settings` ADD CONSTRAINT `settings_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `tax_rates` ADD CONSTRAINT `tax_rates_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `daily_closings` ADD CONSTRAINT `daily_closings_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `order_sessions` ADD CONSTRAINT `order_sessions_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `variant_layouts` ADD CONSTRAINT `variant_layouts_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `shared_layouts` ADD CONSTRAINT `shared_layouts_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `shared_layout_positions` ADD CONSTRAINT `shared_layout_positions_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `customers` ADD CONSTRAINT `customers_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `receipts` ADD CONSTRAINT `receipts_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `email_queue` ADD CONSTRAINT `email_queue_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `receipt_audit_logs` ADD CONSTRAINT `receipt_audit_logs_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `receipt_generation_queue` ADD CONSTRAINT `receipt_generation_queue_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `invoices` ADD CONSTRAINT `invoices_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `invoice_generation_queue` ADD CONSTRAINT `invoice_generation_queue_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `cost_history` ADD CONSTRAINT `cost_history_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `inventory_counts` ADD CONSTRAINT `inventory_counts_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `inventory_count_items` ADD CONSTRAINT `inventory_count_items_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `variance_reports` ADD CONSTRAINT `variance_reports_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `variance_report_items` ADD CONSTRAINT `variance_report_items_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `transaction_audit_logs` ADD CONSTRAINT `transaction_audit_logs_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE `backup_jobs` ADD CONSTRAINT `backup_jobs_tenantId_fkey` FOREIGN KEY (`tenantId`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


DROP TABLE `_mt_backfill_check`;
