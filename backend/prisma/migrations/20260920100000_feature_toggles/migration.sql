-- Feature toggles (admin-set, UI-gating only): tab feature and table feature.
-- Default ON (true) so existing tenants see no behavior change until toggled.
ALTER TABLE `settings`
  ADD COLUMN `tabs_enabled` BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN `tables_enabled` BOOLEAN NOT NULL DEFAULT TRUE;
