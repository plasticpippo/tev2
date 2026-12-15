-- Remove the legacy table-assignment owner column.
-- Table occupancy/access is now derived from TableCheck (see commit
-- 1ca2922 "remove old table-assignment system"). The owner_id column was
-- the superseded single-owner model and is no longer read by the backend
-- or frontend. Drops the column and its index.

-- DropIndex
DROP INDEX IF EXISTS "tables_owner_id_idx";

-- DropForeignKey
ALTER TABLE "tables" DROP CONSTRAINT IF EXISTS "tables_owner_id_fkey";

-- RedefineTables
-- Drop the owner_id column from the tables table
ALTER TABLE "tables" DROP COLUMN IF EXISTS "owner_id";
