-- No-op corrective: the first owner-login migration already created the
-- columns in snake_case (totp_secret/totp_enabled) matching the rest of the
-- table; only the Prisma schema lacked @map. Nothing to change in the DB.
SELECT 1;
