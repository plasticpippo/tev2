-- Tenant access window: accessUntil in the past locks the tenant out
-- (tenant middleware serves the same 404 'Unknown tenant' as DISABLED).
-- Nullable; NULL = no expiry.

ALTER TABLE `Tenant` ADD COLUMN `access_until` DATETIME(3) NULL;
