-- A platform admin may delete a company, with the code emailed to Flowacord
-- (lib/platform/delete-company.ts). Additive: existing codes are untouched.
ALTER TYPE "PlatformLockoutAction" ADD VALUE IF NOT EXISTS 'DELETE';
