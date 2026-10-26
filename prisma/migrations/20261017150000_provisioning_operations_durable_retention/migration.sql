-- AlterEnum
ALTER TYPE "ProvisioningOperationStatus" ADD VALUE IF NOT EXISTS 'AMBIGUOUS_CONFLICT';

-- Drop existing cascading foreign keys
ALTER TABLE "identity_provisioning_operations" DROP CONSTRAINT IF EXISTS "identity_provisioning_operations_inviteId_fkey";
ALTER TABLE "identity_provisioning_operations" DROP CONSTRAINT IF EXISTS "identity_provisioning_operations_userId_fkey";

-- Make foreign keys nullable so records persist independently of parent business entity deletion
ALTER TABLE "identity_provisioning_operations" ALTER COLUMN "inviteId" DROP NOT NULL;
ALTER TABLE "identity_provisioning_operations" ALTER COLUMN "userId" DROP NOT NULL;

-- Add SetNull foreign keys ensuring durable recovery records are NEVER silently deleted
ALTER TABLE "identity_provisioning_operations" 
ADD CONSTRAINT "identity_provisioning_operations_inviteId_fkey" 
FOREIGN KEY ("inviteId") REFERENCES "employee_invites"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "identity_provisioning_operations" 
ADD CONSTRAINT "identity_provisioning_operations_userId_fkey" 
FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
