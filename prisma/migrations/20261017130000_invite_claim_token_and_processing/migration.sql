-- AlterEnum: Add PROCESSING to InviteStatus if not already present
ALTER TYPE "InviteStatus" ADD VALUE IF NOT EXISTS 'PROCESSING';

-- AlterTable: Add claimToken and claimedAt to employee_invites for fenced atomic claiming
ALTER TABLE "employee_invites" 
ADD COLUMN IF NOT EXISTS "claimToken" UUID,
ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3);
