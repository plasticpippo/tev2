-- Feature toggles round 2: invoices, customers, inventory.
-- One migration for all three (additive, default ON — easy revert).
ALTER TABLE `settings`
  ADD COLUMN `invoices_enabled` BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN `customers_enabled` BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN `inventory_enabled` BOOLEAN NOT NULL DEFAULT TRUE;
