-- Settings singleton: pin the row at id = 1.
-- Live data verified pre-migration: exactly one row, already id = 1.
-- The check constraint makes the singleton invariant enforceable at the DB
-- level (inserts/updates to any other id are rejected), while the schema
-- default @default(1) keeps app-side creates on the fixed id.

-- Drop the sequence-backed default if present (defensive; column default was
-- nextval('settings_id_seq')). A fixed default of 1 needs no sequence.
ALTER TABLE "settings" ALTER COLUMN "id" DROP DEFAULT;

-- Safety net if a stray row at another id ever appears (not the case in prod):
-- the constraint below would then fail this migration loudly rather than
-- silently forking fiscal numbering.
DO $$
BEGIN
  IF (SELECT COUNT(*) FROM "settings") > 1 THEN
    RAISE EXCEPTION 'settings table has % rows; expected exactly 1 (id=1). Merge manually before re-running.', (SELECT COUNT(*) FROM "settings");
  END IF;
END $$;

-- Keep the sequence existing-but-unused is fine; drop it to avoid confusion.
DROP SEQUENCE IF EXISTS "settings_id_seq";

ALTER TABLE "settings" ALTER COLUMN "id" SET DEFAULT 1;

-- Enforce the singleton: id must always be 1.
ALTER TABLE "settings" ADD CONSTRAINT "settings_singleton_id" CHECK ("id" = 1);
