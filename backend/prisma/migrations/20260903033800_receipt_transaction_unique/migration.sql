-- One receipt per transaction, enforced by the DB (mirrors invoices.transaction_id).
-- Verified no duplicate transaction_id exists in receipts before applying.

-- Drop the old plain index, replace with a unique constraint
DROP INDEX IF EXISTS "receipts_transaction_id_idx";

CREATE UNIQUE INDEX "receipts_transaction_id_key" ON "receipts"("transaction_id");
