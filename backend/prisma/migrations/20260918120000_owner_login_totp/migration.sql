-- Owner login: email + optional TOTP (Google Authenticator).
-- Purely additive, nullable columns — revert = drop them; old code ignores them.
ALTER TABLE `users` ADD COLUMN `email` VARCHAR(191) NULL;
ALTER TABLE `users` ADD COLUMN `totp_secret` VARCHAR(255) NULL;
ALTER TABLE `users` ADD COLUMN `totp_enabled` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `users` ADD UNIQUE INDEX `users_tenantId_email_key`(`tenantId`, `email`);
