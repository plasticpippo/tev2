-- Independent Table Checks: make restaurant tables a first-class feature,
-- parallel to tabs. Tables own their open orders via TableCheck rows, and
-- are no longer coupled to tabs.
--
-- Notes:
--  * Column names in this DB are camelCase (Prisma default mapping),
--    except owner_id which was mapped to snake_case via @map.
--  * tabs currently carries an optional tableId used as the sole table<->tab
--    link. We move that concept to TableCheck and drop the coupling.
--  * On dev data there are 0 tabs, so the backfill below is a guarded no-op;
--    it exists to protect any environment that has table-bound tabs.

-- ============================================================================
-- 1. Create table_checks
-- ============================================================================
CREATE TABLE "table_checks" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "name" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "tableId" UUID NOT NULL,
    "tillId" INTEGER,
    "tillName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "table_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "table_checks_tableId_idx" ON "table_checks"("tableId");

-- AddForeignKey (cascade when a table is deleted, so its checks go with it)
ALTER TABLE "table_checks" ADD CONSTRAINT "table_checks_tableId_fkey"
    FOREIGN KEY ("tableId") REFERENCES "tables"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- 2. Backfill: for any tab still bound to a table, convert it into a check.
--    Idempotent via WHERE EXISTS guard; safe to re-run.
-- ============================================================================
INSERT INTO "table_checks" ("id", "name", "items", "status", "tableId", "tillId", "tillName", "createdAt", "updatedAt", "version")
SELECT
    uuid_generate_v4(),
    t."name",
    t."items",
    'open',
    t."tableId",
    t."tillId",
    t."tillName",
    t."createdAt",
    NOW(),
    0
FROM "tabs" t
WHERE t."tableId" IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM "table_checks" tc WHERE tc."tableId" = t."tableId"
  );

-- ============================================================================
-- 3. Decouple tabs from tables: drop the FK, index, and column.
-- ============================================================================
DROP INDEX IF EXISTS "tabs_tableId_idx";
ALTER TABLE "tabs" DROP CONSTRAINT IF EXISTS "tabs_tableId_fkey";
ALTER TABLE "tabs" DROP COLUMN IF EXISTS "tableId";

-- ============================================================================
-- 4. Drop the dead tables.items column (items now live on table_checks).
-- ============================================================================
ALTER TABLE "tables" DROP COLUMN IF EXISTS "items";
