-- Account deletion in two steps (ACCOUNT-DELETION-RUNBOOK.md):
-- 1. Closing: the account is marked DELETED (nobody can sign in again) and
--    `closedAt` is set; its data stays, unlinked from every company.
-- 2. Purge: 90 days later the scheduled job (/api/cron/account-purge) erases
--    it and sets `purgedAt`.
-- Additive: one enum value, two nullable columns, one index.

-- AlterEnum
ALTER TYPE "UserStatus" ADD VALUE IF NOT EXISTS 'DELETED';

-- AlterTable
ALTER TABLE "users" ADD COLUMN "closedAt" TIMESTAMP(3),
ADD COLUMN "purgedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "users_status_closedAt_idx" ON "users"("status", "closedAt");
