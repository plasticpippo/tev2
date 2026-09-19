-- Corrective: initial owner-login migration created unmapped (camelCase)
-- columns; MySQL table is snake_case (like every other column). Rename in place.
ALTER TABLE `users` RENAME COLUMN `totpSecret` TO `totp_secret`;
ALTER TABLE `users` RENAME COLUMN `totpEnabled` TO `totp_enabled`;
