/*
  Enable receipt issuance from the payment modal by default so every user
  (not just admins turning it on) can issue receipts when taking a payment.

-- AlterTable
*/
ALTER TABLE "settings" ALTER COLUMN "allow_receipt_from_payment_modal" SET DEFAULT true;

-- Enable for existing installs; admins can still turn it off in Settings.
UPDATE "settings" SET "allow_receipt_from_payment_modal" = true;
