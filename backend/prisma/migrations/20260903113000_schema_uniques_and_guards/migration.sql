-- Integrity constraints for stock consumption / table naming (item 25).
-- Verified against live data before applying: no duplicate
-- (variantId, stockItemId) in stock_consumptions, no duplicate
-- (roomId, name) in tables.

-- One consumption row per (variant, stockItem) pair
CREATE UNIQUE INDEX "stock_consumptions_variant_id_stock_item_id_key"
  ON "stock_consumptions"("variantId", "stockItemId");

-- Table names unique within a room
DROP INDEX IF EXISTS "tables_room_id_idx";
CREATE UNIQUE INDEX "tables_room_id_name_key"
  ON "tables"("roomId", "name");
CREATE INDEX "tables_room_id_idx" ON "tables"("roomId");

-- Group rows snapshotted by the same replace/delete operation
ALTER TABLE "stock_consumption_versions" ADD COLUMN "versionGroupId" UUID;
CREATE INDEX "stock_consumption_versions_version_group_id_idx"
  ON "stock_consumption_versions"("versionGroupId");
