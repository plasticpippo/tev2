-- Drop non-unique indexes that duplicate the unique constraints on the same
-- columns: receipts.receipt_number has had a unique index since the table was
-- created (receipts_receipt_number_key), and receipts.transaction_id got one in
-- 20260903033800_receipt_transaction_unique (receipts_transaction_id_key),
-- replacing the original plain index. The plain @@index twins are redundant.
DROP INDEX IF EXISTS "receipts_receipt_number_idx";
DROP INDEX IF EXISTS "receipts_transaction_id_idx";
