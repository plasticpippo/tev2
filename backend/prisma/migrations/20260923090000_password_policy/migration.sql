-- Per-tenant password policy: min length (4-16) + complexity toggles.
-- Applies to new/changed passwords only; defaults preserve the old min-12 rule.
ALTER TABLE `settings`
  ADD COLUMN `password_min_length` INT NOT NULL DEFAULT 12,
  ADD COLUMN `password_require_digit` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `password_require_uppercase` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `password_require_symbol` BOOLEAN NOT NULL DEFAULT false;
