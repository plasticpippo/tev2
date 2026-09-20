-- Staff login modes: per-tenant staffLoginMode (PASSWORD|PIN|USER_LIST),
-- owner session token window, staff PIN hashes (nullable = no PIN set).
-- Additive with safe defaults — easy revert.
ALTER TABLE `settings`
  ADD COLUMN `owner_token_days` INT NOT NULL DEFAULT 1,
  ADD COLUMN `staff_login_mode` VARCHAR(191) NOT NULL DEFAULT 'PASSWORD';

ALTER TABLE `users`
  ADD COLUMN `pin` VARCHAR(191) NULL;
