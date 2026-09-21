-- Split-payment: append TableCheckPayment[] to table_checks as a nullable
-- Json column. Additive-only — no data migration, trivially revertible
-- (drop column).
ALTER TABLE `table_checks`
  ADD COLUMN `payments` JSON NULL;
