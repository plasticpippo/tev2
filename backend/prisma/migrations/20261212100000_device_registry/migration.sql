-- Device registry for till terminals: auto-registered on first authenticated
-- use. New table only — no backfill (old terminals simply register on use).
CREATE TABLE `devices` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `public_id` VARCHAR(191) NOT NULL,
    `client_device_id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `last_user_id` INTEGER NULL,
    `last_seen_at` DATETIME(3) NULL,
    `last_ip` VARCHAR(191) NULL,
    `user_agent` VARCHAR(191) NULL,
    `till_id` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `tenant_id` INTEGER NOT NULL,

    PRIMARY KEY (`id`),
    UNIQUE INDEX `devices_public_id_key`(`public_id`),
    UNIQUE INDEX `devices_tenant_id_client_device_id_key`(`tenant_id`, `client_device_id`),
    INDEX `devices_tenant_id_idx`(`tenant_id`),
    INDEX `devices_last_user_id_idx`(`last_user_id`),
    INDEX `devices_till_id_idx`(`till_id`),

    CONSTRAINT `devices_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT `devices_last_user_id_fkey` FOREIGN KEY (`last_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT `devices_till_id_fkey` FOREIGN KEY (`till_id`) REFERENCES `tills`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
