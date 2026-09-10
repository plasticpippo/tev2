-- CreateTable
CREATE TABLE `users` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `username` VARCHAR(191) NOT NULL,
    `password` VARCHAR(191) NOT NULL,
    `role` VARCHAR(191) NOT NULL,
    `tokensRevokedAt` DATETIME(3) NULL,
    `receiptFromPaymentDefault` BOOLEAN NULL,

    UNIQUE INDEX `users_username_key`(`username`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `revoked_tokens` (
    `id` VARCHAR(191) NOT NULL,
    `tokenDigest` VARCHAR(191) NOT NULL,
    `userId` INTEGER NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `revokedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `revoked_tokens_tokenDigest_key`(`tokenDigest`),
    INDEX `revoked_tokens_tokenDigest_idx`(`tokenDigest`),
    INDEX `revoked_tokens_userId_idx`(`userId`),
    INDEX `revoked_tokens_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `products` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `categoryId` INTEGER NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `product_variants` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `productId` INTEGER NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `price` DECIMAL(10, 2) NOT NULL,
    `isFavourite` BOOLEAN NULL DEFAULT false,
    `themeColor` VARCHAR(191) NOT NULL DEFAULT 'slate',
    `taxRateId` INTEGER NULL,
    `theoreticalCost` DECIMAL(12, 6) NULL,
    `currentMargin` DECIMAL(5, 2) NULL,
    `lastCostCalc` DATETIME(3) NULL,
    `costStatus` VARCHAR(191) NULL DEFAULT 'pending',

    INDEX `product_variants_taxRateId_idx`(`taxRateId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stock_consumptions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `variantId` INTEGER NOT NULL,
    `quantity` INTEGER NOT NULL,
    `stockItemId` VARCHAR(191) NOT NULL,

    UNIQUE INDEX `stock_consumptions_variantId_stockItemId_key`(`variantId`, `stockItemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stock_consumption_versions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `variantId` INTEGER NOT NULL,
    `variantName` VARCHAR(191) NOT NULL,
    `productId` INTEGER NOT NULL,
    `productName` VARCHAR(191) NOT NULL,
    `stockItemId` VARCHAR(191) NOT NULL,
    `stockItemName` VARCHAR(191) NOT NULL,
    `quantity` INTEGER NOT NULL,
    `replacedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `changeReason` VARCHAR(191) NULL,
    `changedBy` INTEGER NULL,
    `versionGroupId` VARCHAR(191) NULL,

    INDEX `stock_consumption_versions_variantId_idx`(`variantId`),
    INDEX `stock_consumption_versions_productId_idx`(`productId`),
    INDEX `stock_consumption_versions_replacedAt_idx`(`replacedAt`),
    INDEX `stock_consumption_versions_versionGroupId_idx`(`versionGroupId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stock_consumption_ledger` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `transactionId` INTEGER NOT NULL,
    `stockItemId` VARCHAR(191) NOT NULL,
    `variantId` INTEGER NOT NULL,
    `productId` INTEGER NOT NULL,
    `quantity` INTEGER NOT NULL,
    `productName` VARCHAR(191) NOT NULL,
    `variantName` VARCHAR(191) NOT NULL,
    `stockItemName` VARCHAR(191) NOT NULL,
    `categoryId` INTEGER NOT NULL,
    `categoryName` VARCHAR(191) NOT NULL,
    `estimated` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `stock_consumption_ledger_transactionId_idx`(`transactionId`),
    INDEX `stock_consumption_ledger_stockItemId_idx`(`stockItemId`),
    INDEX `stock_consumption_ledger_createdAt_idx`(`createdAt`),
    INDEX `stock_consumption_ledger_stockItemId_createdAt_idx`(`stockItemId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `categories` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `visibleTillIds` JSON NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `transactions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `items` JSON NOT NULL,
    `subtotal` DECIMAL(10, 2) NOT NULL,
    `tax` DECIMAL(10, 2) NOT NULL,
    `tip` DECIMAL(10, 2) NOT NULL,
    `total` DECIMAL(10, 2) NOT NULL,
    `discount` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `discountReason` VARCHAR(191) NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'completed',
    `paymentMethod` VARCHAR(191) NOT NULL,
    `userId` INTEGER NOT NULL,
    `userName` VARCHAR(191) NOT NULL,
    `tillId` INTEGER NOT NULL,
    `tillName` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `version` INTEGER NOT NULL DEFAULT 0,
    `idempotencyKey` VARCHAR(191) NULL,
    `idempotencyCreatedAt` DATETIME(3) NULL,
    `totalCost` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `costCalculatedAt` DATETIME(3) NULL,
    `grossMargin` DECIMAL(10, 2) NULL,
    `marginPercent` DECIMAL(5, 2) NULL,
    `voidedAt` DATETIME(3) NULL,
    `voidReason` VARCHAR(191) NULL,
    `voidedBy` INTEGER NULL,

    UNIQUE INDEX `transactions_idempotencyKey_key`(`idempotencyKey`),
    INDEX `transactions_status_idx`(`status`),
    INDEX `transactions_userId_createdAt_idx`(`userId`, `createdAt`),
    INDEX `transactions_createdAt_status_idx`(`createdAt`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `transaction_items` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `transactionId` INTEGER NOT NULL,
    `productId` INTEGER NOT NULL,
    `variantId` INTEGER NOT NULL,
    `productName` VARCHAR(191) NOT NULL,
    `variantName` VARCHAR(191) NOT NULL,
    `price` DECIMAL(10, 2) NOT NULL,
    `quantity` INTEGER NOT NULL,
    `effectiveTaxRate` DECIMAL(10, 4) NULL,
    `unitCost` DECIMAL(12, 6) NULL,
    `totalCost` DECIMAL(12, 6) NULL,

    INDEX `transaction_items_transactionId_idx`(`transactionId`),
    INDEX `transaction_items_variantId_idx`(`variantId`),
    INDEX `transaction_items_productId_idx`(`productId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rooms` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tables` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `x` DOUBLE NOT NULL DEFAULT 0,
    `y` DOUBLE NOT NULL DEFAULT 0,
    `width` DOUBLE NOT NULL DEFAULT 100,
    `height` DOUBLE NOT NULL DEFAULT 100,
    `status` VARCHAR(191) NOT NULL DEFAULT 'available',
    `roomId` VARCHAR(191) NOT NULL,
    `capacity` INTEGER NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `tables_roomId_idx`(`roomId`),
    UNIQUE INDEX `tables_roomId_name_key`(`roomId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `table_checks` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `items` JSON NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'open',
    `tableId` VARCHAR(191) NOT NULL,
    `tillId` INTEGER NULL,
    `tillName` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,

    INDEX `table_checks_tableId_idx`(`tableId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tabs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `items` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `tillId` INTEGER NOT NULL,
    `tillName` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,

    UNIQUE INDEX `tabs_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tills` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stock_items` (
    `name` VARCHAR(191) NOT NULL,
    `quantity` INTEGER NOT NULL,
    `type` VARCHAR(191) NOT NULL,
    `baseUnit` VARCHAR(191) NOT NULL,
    `purchasingUnits` JSON NULL,
    `id` VARCHAR(191) NOT NULL,
    `standardCost` DECIMAL(12, 6) NOT NULL DEFAULT 0,
    `costPerUnit` DECIMAL(12, 6) NOT NULL DEFAULT 0,
    `lastCostUpdate` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `costUpdateReason` VARCHAR(191) NULL,

    INDEX `stock_items_type_idx`(`type`),
    INDEX `stock_items_lastCostUpdate_idx`(`lastCostUpdate`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stock_adjustments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `itemName` VARCHAR(191) NOT NULL,
    `quantity` INTEGER NOT NULL,
    `reason` VARCHAR(191) NOT NULL,
    `userId` INTEGER NOT NULL,
    `userName` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `stockItemId` VARCHAR(191) NOT NULL,

    INDEX `stock_adjustments_stockItemId_idx`(`stockItemId`),
    INDEX `stock_adjustments_createdAt_idx`(`createdAt`),
    INDEX `stock_adjustments_userId_createdAt_idx`(`userId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `order_activity_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `action` VARCHAR(191) NOT NULL,
    `details` JSON NOT NULL,
    `userId` INTEGER NOT NULL,
    `userName` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `settings` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `taxMode` VARCHAR(191) NOT NULL,
    `autoStartTime` VARCHAR(191) NOT NULL,
    `businessDayEndHour` VARCHAR(191) NOT NULL DEFAULT '06:00',
    `autoCloseEnabled` BOOLEAN NOT NULL DEFAULT false,
    `lastManualClose` DATETIME(3) NULL,
    `defaultTaxRateId` INTEGER NULL,
    `business_name` VARCHAR(191) NULL,
    `business_address` VARCHAR(191) NULL,
    `business_city` VARCHAR(191) NULL,
    `business_postal_code` VARCHAR(191) NULL,
    `business_country` VARCHAR(191) NULL,
    `business_phone` VARCHAR(191) NULL,
    `business_email` VARCHAR(191) NULL,
    `vat_number` VARCHAR(191) NULL,
    `receipt_prefix` VARCHAR(191) NOT NULL DEFAULT 'R',
    `receipt_number_length` INTEGER NOT NULL DEFAULT 6,
    `receipt_start_number` INTEGER NOT NULL DEFAULT 1,
    `receipt_sequence_year` BOOLEAN NOT NULL DEFAULT false,
    `receipt_current_year` INTEGER NULL,
    `receipt_current_number` INTEGER NOT NULL DEFAULT 0,
    `invoice_prefix` VARCHAR(191) NOT NULL DEFAULT 'F',
    `invoice_number_length` INTEGER NOT NULL DEFAULT 4,
    `invoice_start_number` INTEGER NOT NULL DEFAULT 1,
    `invoice_sequence_year` BOOLEAN NOT NULL DEFAULT true,
    `invoice_current_year` INTEGER NULL,
    `invoice_current_number` INTEGER NOT NULL DEFAULT 0,
    `invoice_payment_terms_days` INTEGER NOT NULL DEFAULT 30,
    `email_smtp_host` VARCHAR(191) NULL,
    `email_smtp_port` INTEGER NOT NULL DEFAULT 587,
    `email_smtp_user` VARCHAR(191) NULL,
    `email_smtp_password` VARCHAR(191) NULL,
    `email_from_address` VARCHAR(191) NULL,
    `email_from_name` VARCHAR(191) NULL,
    `email_smtp_secure` BOOLEAN NOT NULL DEFAULT false,
    `email_smtp_reject_unauthorized` BOOLEAN NOT NULL DEFAULT true,
    `email_enabled` BOOLEAN NOT NULL DEFAULT false,
    `allow_receipt_from_payment_modal` BOOLEAN NOT NULL DEFAULT true,
    `receipt_issue_default_selected` BOOLEAN NOT NULL DEFAULT false,
    `receipt_issue_mode` VARCHAR(191) NOT NULL DEFAULT 'immediate',
    `auto_email_receipts` BOOLEAN NOT NULL DEFAULT false,
    `businessLogoPath` VARCHAR(191) NULL,
    `businessLegalText` VARCHAR(191) NULL,
    `cloud_backup_retention` INTEGER NOT NULL DEFAULT 30,

    INDEX `settings_defaultTaxRateId_idx`(`defaultTaxRateId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tax_rates` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `rate` DECIMAL(5, 4) NOT NULL,
    `description` VARCHAR(191) NULL,
    `isDefault` BOOLEAN NOT NULL DEFAULT false,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tax_rates_name_key`(`name`),
    INDEX `tax_rates_isDefault_isActive_idx`(`isDefault`, `isActive`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `daily_closings` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `closedAt` DATETIME(3) NOT NULL,
    `summary` JSON NOT NULL,
    `userId` INTEGER NOT NULL,

    INDEX `daily_closings_closedAt_idx`(`closedAt`),
    INDEX `daily_closings_userId_closedAt_idx`(`userId`, `closedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `order_sessions` (
    `id` VARCHAR(191) NOT NULL,
    `userId` INTEGER NOT NULL,
    `items` JSON NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `logoutTime` DATETIME(3) NULL,
    `version` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `variant_layouts` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tillId` INTEGER NOT NULL,
    `categoryId` INTEGER NOT NULL,
    `variantId` INTEGER NOT NULL,
    `gridColumn` INTEGER NOT NULL,
    `gridRow` INTEGER NOT NULL,
    `owner_id` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `variant_layouts_tillId_categoryId_idx`(`tillId`, `categoryId`),
    INDEX `variant_layouts_owner_id_idx`(`owner_id`),
    UNIQUE INDEX `variant_layouts_tillId_categoryId_variantId_key`(`tillId`, `categoryId`, `variantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `shared_layouts` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `categoryId` INTEGER NOT NULL,
    `owner_id` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `shared_layouts_owner_id_idx`(`owner_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `shared_layout_positions` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `sharedLayoutId` INTEGER NOT NULL,
    `variantId` INTEGER NOT NULL,
    `gridColumn` INTEGER NOT NULL,
    `gridRow` INTEGER NOT NULL,

    INDEX `shared_layout_positions_sharedLayoutId_idx`(`sharedLayoutId`),
    UNIQUE INDEX `shared_layout_positions_sharedLayoutId_variantId_key`(`sharedLayoutId`, `variantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `customers` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `email` VARCHAR(191) NULL,
    `phone` VARCHAR(191) NULL,
    `vat_number` VARCHAR(191) NULL,
    `fiscal_code` VARCHAR(191) NULL,
    `address` VARCHAR(191) NULL,
    `city` VARCHAR(191) NULL,
    `postal_code` VARCHAR(191) NULL,
    `country` VARCHAR(191) NULL,
    `notes` VARCHAR(191) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `deleted_at` DATETIME(3) NULL,
    `created_by` INTEGER NOT NULL,

    INDEX `customers_name_idx`(`name`),
    INDEX `customers_phone_idx`(`phone`),
    INDEX `customers_vat_number_idx`(`vat_number`),
    INDEX `customers_is_active_idx`(`is_active`),
    INDEX `customers_created_at_idx`(`created_at`),
    INDEX `customers_email_idx`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `receipts` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `receipt_number` VARCHAR(191) NOT NULL,
    `transaction_id` INTEGER NOT NULL,
    `customer_id` INTEGER NULL,
    `status` ENUM('draft', 'issuing', 'issued', 'voided', 'emailed') NOT NULL DEFAULT 'draft',
    `business_snapshot` JSON NOT NULL,
    `customer_snapshot` JSON NULL,
    `subtotal` DECIMAL(10, 2) NOT NULL,
    `tax` DECIMAL(10, 2) NOT NULL,
    `tax_breakdown` JSON NULL,
    `discount` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `discount_reason` VARCHAR(191) NULL,
    `tip` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `total` DECIMAL(10, 2) NOT NULL,
    `payment_method` VARCHAR(191) NOT NULL,
    `items_snapshot` JSON NOT NULL,
    `notes` VARCHAR(191) NULL,
    `internal_notes` VARCHAR(191) NULL,
    `pdf_path` VARCHAR(191) NULL,
    `pdf_generated_at` DATETIME(3) NULL,
    `issued_at` DATETIME(3) NULL,
    `issued_by` INTEGER NOT NULL,
    `emailed_at` DATETIME(3) NULL,
    `email_recipient` VARCHAR(191) NULL,
    `email_status` ENUM('pending', 'sent', 'failed', 'bounced') NULL,
    `email_error_message` VARCHAR(191) NULL,
    `email_attempts` INTEGER NOT NULL DEFAULT 0,
    `voided_at` DATETIME(3) NULL,
    `void_reason` VARCHAR(191) NULL,
    `voided_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `issued_from_payment_modal` BOOLEAN NOT NULL DEFAULT false,
    `generation_status` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `generation_attempts` INTEGER NOT NULL DEFAULT 0,
    `last_generation_attempt` DATETIME(3) NULL,
    `generation_error` VARCHAR(191) NULL,

    UNIQUE INDEX `receipts_receipt_number_key`(`receipt_number`),
    UNIQUE INDEX `receipts_transaction_id_key`(`transaction_id`),
    INDEX `receipts_status_idx`(`status`),
    INDEX `receipts_issued_at_idx`(`issued_at`),
    INDEX `receipts_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `email_queue` (
    `id` VARCHAR(191) NOT NULL,
    `receipt_id` INTEGER NOT NULL,
    `recipient_email` VARCHAR(191) NOT NULL,
    `subject` VARCHAR(191) NOT NULL,
    `html_content` TEXT NOT NULL,
    `text_content` TEXT NOT NULL,
    `attachment_path` VARCHAR(191) NULL,
    `attachment_filename` VARCHAR(191) NULL,
    `status` ENUM('pending', 'processing', 'sent', 'failed', 'cancelled') NOT NULL DEFAULT 'pending',
    `priority` INTEGER NOT NULL DEFAULT 0,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `max_attempts` INTEGER NOT NULL DEFAULT 5,
    `next_attempt_at` DATETIME(3) NULL,
    `last_error` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `processed_at` DATETIME(3) NULL,
    `sent_at` DATETIME(3) NULL,

    INDEX `email_queue_status_priority_idx`(`status`, `priority`),
    INDEX `email_queue_next_attempt_at_idx`(`next_attempt_at`),
    INDEX `email_queue_receipt_id_idx`(`receipt_id`),
    INDEX `email_queue_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `receipt_audit_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `receipt_id` INTEGER NOT NULL,
    `action` ENUM('create', 'issue', 'email', 'email_retry', 'void', 'regenerate_pdf', 'update', 'retry') NOT NULL,
    `old_values` JSON NULL,
    `new_values` JSON NULL,
    `user_id` INTEGER NOT NULL,
    `user_name` TEXT NOT NULL,
    `ip_address` TEXT NULL,
    `user_agent` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `receipt_audit_logs_receipt_id_idx`(`receipt_id`),
    INDEX `receipt_audit_logs_action_idx`(`action`),
    INDEX `receipt_audit_logs_user_id_idx`(`user_id`),
    INDEX `receipt_audit_logs_created_at_idx`(`created_at`),
    INDEX `receipt_audit_logs_receipt_id_created_at_idx`(`receipt_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `receipt_generation_queue` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `receipt_id` INTEGER NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `max_attempts` INTEGER NOT NULL DEFAULT 5,
    `next_attempt_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_error` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `receipt_generation_queue_receipt_id_key`(`receipt_id`),
    INDEX `receipt_generation_queue_status_next_attempt_at_idx`(`status`, `next_attempt_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoices` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `invoice_number` VARCHAR(191) NOT NULL,
    `transaction_id` INTEGER NOT NULL,
    `customer_id` INTEGER NULL,
    `status` ENUM('draft', 'issuing', 'issued', 'voided') NOT NULL DEFAULT 'draft',
    `business_snapshot` JSON NOT NULL,
    `customer_snapshot` JSON NULL,
    `subtotal` DECIMAL(10, 2) NOT NULL,
    `tax` DECIMAL(10, 2) NOT NULL,
    `tax_breakdown` JSON NULL,
    `discount` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `discount_reason` VARCHAR(191) NULL,
    `tip` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `total` DECIMAL(10, 2) NOT NULL,
    `payment_method` VARCHAR(191) NOT NULL,
    `items_snapshot` JSON NOT NULL,
    `notes` VARCHAR(191) NULL,
    `internal_notes` VARCHAR(191) NULL,
    `due_date` DATETIME(3) NULL,
    `pdf_path` VARCHAR(191) NULL,
    `pdf_generated_at` DATETIME(3) NULL,
    `issued_at` DATETIME(3) NULL,
    `issued_by` INTEGER NOT NULL,
    `voided_at` DATETIME(3) NULL,
    `void_reason` VARCHAR(191) NULL,
    `voided_by` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `issued_from_payment_modal` BOOLEAN NOT NULL DEFAULT false,
    `generation_status` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `generation_attempts` INTEGER NOT NULL DEFAULT 0,
    `last_generation_attempt` DATETIME(3) NULL,
    `generation_error` VARCHAR(191) NULL,

    UNIQUE INDEX `invoices_invoice_number_key`(`invoice_number`),
    UNIQUE INDEX `invoices_transaction_id_key`(`transaction_id`),
    INDEX `invoices_customer_id_idx`(`customer_id`),
    INDEX `invoices_status_idx`(`status`),
    INDEX `invoices_issued_at_idx`(`issued_at`),
    INDEX `invoices_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoice_generation_queue` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `invoice_id` INTEGER NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `max_attempts` INTEGER NOT NULL DEFAULT 5,
    `next_attempt_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_error` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `invoice_generation_queue_invoice_id_key`(`invoice_id`),
    INDEX `invoice_generation_queue_status_next_attempt_at_idx`(`status`, `next_attempt_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cost_history` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `stockItemId` VARCHAR(191) NOT NULL,
    `previousCost` DECIMAL(12, 6) NOT NULL,
    `newCost` DECIMAL(12, 6) NOT NULL,
    `changePercent` DECIMAL(10, 2) NOT NULL,
    `reason` VARCHAR(191) NOT NULL,
    `effectiveFrom` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `notes` VARCHAR(191) NULL,
    `createdBy` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `cost_history_stockItemId_effectiveFrom_idx`(`stockItemId`, `effectiveFrom`),
    INDEX `cost_history_effectiveFrom_idx`(`effectiveFrom`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `inventory_counts` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `countDate` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `countType` VARCHAR(191) NOT NULL DEFAULT 'full',
    `status` VARCHAR(191) NOT NULL DEFAULT 'draft',
    `submittedAt` DATETIME(3) NULL,
    `approvedAt` DATETIME(3) NULL,
    `approvedBy` INTEGER NULL,
    `notes` VARCHAR(191) NULL,
    `createdBy` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `inventory_counts_countDate_idx`(`countDate`),
    INDEX `inventory_counts_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `inventory_count_items` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `inventoryCountId` INTEGER NOT NULL,
    `stockItemId` VARCHAR(191) NOT NULL,
    `quantity` DECIMAL(10, 2) NOT NULL,
    `unitCost` DECIMAL(12, 6) NOT NULL,
    `extendedValue` DECIMAL(14, 6) NOT NULL,
    `notes` VARCHAR(191) NULL,

    INDEX `inventory_count_items_inventoryCountId_idx`(`inventoryCountId`),
    INDEX `inventory_count_items_stockItemId_idx`(`stockItemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `variance_reports` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `periodStart` DATETIME(3) NOT NULL,
    `periodEnd` DATETIME(3) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'draft',
    `theoreticalCost` DECIMAL(14, 6) NOT NULL,
    `actualCost` DECIMAL(14, 6) NOT NULL,
    `varianceValue` DECIMAL(14, 6) NOT NULL,
    `variancePercent` DECIMAL(6, 2) NOT NULL,
    `beginningCountId` INTEGER NULL,
    `endingCountId` INTEGER NULL,
    `createdBy` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reviewedAt` DATETIME(3) NULL,
    `reviewedBy` INTEGER NULL,

    INDEX `variance_reports_periodStart_periodEnd_idx`(`periodStart`, `periodEnd`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `variance_report_items` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `varianceReportId` INTEGER NOT NULL,
    `stockItemId` VARCHAR(191) NOT NULL,
    `theoreticalQty` DECIMAL(10, 2) NOT NULL,
    `actualQty` DECIMAL(10, 2) NOT NULL,
    `varianceQty` DECIMAL(10, 2) NOT NULL,
    `unitCost` DECIMAL(12, 6) NOT NULL,
    `varianceValue` DECIMAL(14, 6) NOT NULL,
    `variancePercent` DECIMAL(6, 2) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ok',
    `notes` VARCHAR(191) NULL,

    INDEX `variance_report_items_varianceReportId_idx`(`varianceReportId`),
    INDEX `variance_report_items_stockItemId_idx`(`stockItemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `transaction_audit_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `transactionId` INTEGER NOT NULL,
    `action` VARCHAR(191) NOT NULL,
    `oldValues` JSON NULL,
    `newValues` JSON NULL,
    `userId` INTEGER NOT NULL,
    `userName` VARCHAR(191) NOT NULL,
    `ipAddress` VARCHAR(191) NULL,
    `userAgent` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `transaction_audit_logs_transactionId_idx`(`transactionId`),
    INDEX `transaction_audit_logs_userId_idx`(`userId`),
    INDEX `transaction_audit_logs_createdAt_idx`(`createdAt`),
    INDEX `transaction_audit_logs_action_idx`(`action`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `backup_jobs` (
    `id` VARCHAR(191) NOT NULL,
    `type` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `output` TEXT NULL,
    `error` TEXT NULL,
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `completedAt` DATETIME(3) NULL,

    INDEX `backup_jobs_status_startedAt_idx`(`status`, `startedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `revoked_tokens` ADD CONSTRAINT `revoked_tokens_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `products` ADD CONSTRAINT `products_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `categories`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `product_variants` ADD CONSTRAINT `product_variants_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `products`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `product_variants` ADD CONSTRAINT `product_variants_taxRateId_fkey` FOREIGN KEY (`taxRateId`) REFERENCES `tax_rates`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_consumptions` ADD CONSTRAINT `stock_consumptions_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `stock_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_consumptions` ADD CONSTRAINT `stock_consumptions_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `product_variants`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_consumption_ledger` ADD CONSTRAINT `stock_consumption_ledger_transactionId_fkey` FOREIGN KEY (`transactionId`) REFERENCES `transactions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_consumption_ledger` ADD CONSTRAINT `stock_consumption_ledger_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `stock_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transactions` ADD CONSTRAINT `transactions_voidedBy_fkey` FOREIGN KEY (`voidedBy`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transactions` ADD CONSTRAINT `transactions_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transaction_items` ADD CONSTRAINT `transaction_items_transactionId_fkey` FOREIGN KEY (`transactionId`) REFERENCES `transactions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tables` ADD CONSTRAINT `tables_roomId_fkey` FOREIGN KEY (`roomId`) REFERENCES `rooms`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `table_checks` ADD CONSTRAINT `table_checks_tableId_fkey` FOREIGN KEY (`tableId`) REFERENCES `tables`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `stock_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `order_activity_logs` ADD CONSTRAINT `order_activity_logs_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `settings` ADD CONSTRAINT `settings_defaultTaxRateId_fkey` FOREIGN KEY (`defaultTaxRateId`) REFERENCES `tax_rates`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `daily_closings` ADD CONSTRAINT `daily_closings_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `order_sessions` ADD CONSTRAINT `order_sessions_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE `variant_layouts` ADD CONSTRAINT `variant_layouts_tillId_fkey` FOREIGN KEY (`tillId`) REFERENCES `tills`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `variant_layouts` ADD CONSTRAINT `variant_layouts_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `product_variants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `variant_layouts` ADD CONSTRAINT `variant_layouts_owner_id_fkey` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `shared_layouts` ADD CONSTRAINT `shared_layouts_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `categories`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `shared_layouts` ADD CONSTRAINT `shared_layouts_owner_id_fkey` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `shared_layout_positions` ADD CONSTRAINT `shared_layout_positions_sharedLayoutId_fkey` FOREIGN KEY (`sharedLayoutId`) REFERENCES `shared_layouts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `shared_layout_positions` ADD CONSTRAINT `shared_layout_positions_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `product_variants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customers` ADD CONSTRAINT `customers_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_transaction_id_fkey` FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_customer_id_fkey` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_issued_by_fkey` FOREIGN KEY (`issued_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_voided_by_fkey` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `email_queue` ADD CONSTRAINT `email_queue_receipt_id_fkey` FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipt_audit_logs` ADD CONSTRAINT `receipt_audit_logs_receipt_id_fkey` FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipt_audit_logs` ADD CONSTRAINT `receipt_audit_logs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipt_generation_queue` ADD CONSTRAINT `receipt_generation_queue_receipt_id_fkey` FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_transaction_id_fkey` FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_customer_id_fkey` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_issued_by_fkey` FOREIGN KEY (`issued_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_voided_by_fkey` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoice_generation_queue` ADD CONSTRAINT `invoice_generation_queue_invoice_id_fkey` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cost_history` ADD CONSTRAINT `cost_history_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `stock_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cost_history` ADD CONSTRAINT `cost_history_createdBy_fkey` FOREIGN KEY (`createdBy`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_counts` ADD CONSTRAINT `inventory_counts_createdBy_fkey` FOREIGN KEY (`createdBy`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_counts` ADD CONSTRAINT `inventory_counts_approvedBy_fkey` FOREIGN KEY (`approvedBy`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_count_items` ADD CONSTRAINT `inventory_count_items_inventoryCountId_fkey` FOREIGN KEY (`inventoryCountId`) REFERENCES `inventory_counts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_count_items` ADD CONSTRAINT `inventory_count_items_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `stock_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `variance_reports` ADD CONSTRAINT `variance_reports_createdBy_fkey` FOREIGN KEY (`createdBy`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `variance_reports` ADD CONSTRAINT `variance_reports_reviewedBy_fkey` FOREIGN KEY (`reviewedBy`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `variance_report_items` ADD CONSTRAINT `variance_report_items_varianceReportId_fkey` FOREIGN KEY (`varianceReportId`) REFERENCES `variance_reports`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `variance_report_items` ADD CONSTRAINT `variance_report_items_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `stock_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transaction_audit_logs` ADD CONSTRAINT `transaction_audit_logs_transactionId_fkey` FOREIGN KEY (`transactionId`) REFERENCES `transactions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `transaction_audit_logs` ADD CONSTRAINT `transaction_audit_logs_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
