-- Self-service password reset: single-use emailed tokens, stored sha256-hashed.
-- New table only — no backfill needed.
CREATE TABLE `password_reset_tokens` (
    `id` INT NOT NULL AUTO_INCREMENT,
    `tenant_id` INT NOT NULL,
    `user_id` INT NOT NULL,
    `token_hash` VARCHAR(64) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `used_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`),
    INDEX `password_reset_tokens_tenant_id_idx`(`tenant_id`),
    INDEX `password_reset_tokens_token_hash_idx`(`token_hash`),
    INDEX `password_reset_tokens_user_id_idx`(`user_id`),

    CONSTRAINT `password_reset_tokens_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `Tenant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT `password_reset_tokens_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
