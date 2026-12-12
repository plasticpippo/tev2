-- Tenant lifecycle (ARCHIVED) + GDPR erasure tombstone. Hand-edited, safe on
-- existing data: the enum widen keeps every existing row, archivedAt is NULL
-- for never-archived tenants.

-- AlterTable: widen TenantStatus with ARCHIVED
ALTER TABLE `Tenant` MODIFY COLUMN `status` ENUM('ACTIVE', 'DISABLED', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE';

ALTER TABLE `Tenant` ADD COLUMN `archived_at` DATETIME(3) NULL AFTER `access_until`;

-- CreateTable (global GDPR tombstone; pseudonymous refs only, no FKs —
-- same fire-and-forget pattern as platform_audit_logs)
CREATE TABLE `erasure_logs` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `scope` VARCHAR(191) NOT NULL,
    `tenantId` INTEGER NULL,
    `pseudonymousRef` VARCHAR(191) NOT NULL,
    `erased_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `performedBy` VARCHAR(191) NOT NULL,
    `details` VARCHAR(191) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
