-- Public UUID identifiers for User + Tenant (CONTRACT-uuid-public-ids).
-- Staged, data-safe on existing rows (template: 20260911120000_multi_tenant_core):
--   1. ADD COLUMN NULL
--   2. backfill with UUID()
--   3. MODIFY to NOT NULL
--   4. UNIQUE index
-- Int PKs and all FKs stay numeric; RevokedToken is untouched.

ALTER TABLE `users` ADD COLUMN `public_id` VARCHAR(191) NULL;
ALTER TABLE `Tenant` ADD COLUMN `public_id` VARCHAR(191) NULL;

UPDATE `users` SET `public_id` = UUID();
UPDATE `Tenant` SET `public_id` = UUID();

ALTER TABLE `users` MODIFY `public_id` VARCHAR(191) NOT NULL;
ALTER TABLE `Tenant` MODIFY `public_id` VARCHAR(191) NOT NULL;

CREATE UNIQUE INDEX `users_public_id_key` ON `users`(`public_id`);
CREATE UNIQUE INDEX `Tenant_public_id_key` ON `Tenant`(`public_id`);
