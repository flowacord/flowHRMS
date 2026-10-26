-- CreateEnum
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ProvisioningOperationStatus') THEN
        CREATE TYPE "ProvisioningOperationStatus" AS ENUM ('PENDING', 'AUTH_CREATED', 'COMPLETED', 'RECONCILIATION_REQUIRED', 'CLEANED_UP');
    END IF;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "identity_provisioning_operations" (
    "id" UUID NOT NULL,
    "inviteId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "claimToken" UUID,
    "authUserId" UUID,
    "status" "ProvisioningOperationStatus" NOT NULL DEFAULT 'PENDING',
    "errorDetails" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "identity_provisioning_operations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "identity_provisioning_operations_inviteId_status_idx" ON "identity_provisioning_operations"("inviteId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "identity_provisioning_operations_authUserId_idx" ON "identity_provisioning_operations"("authUserId");

-- AddForeignKey
DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'identity_provisioning_operations_inviteId_fkey'
    ) THEN
        ALTER TABLE "identity_provisioning_operations" ADD CONSTRAINT "identity_provisioning_operations_inviteId_fkey" FOREIGN KEY ("inviteId") REFERENCES "employee_invites"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'identity_provisioning_operations_userId_fkey'
    ) THEN
        ALTER TABLE "identity_provisioning_operations" ADD CONSTRAINT "identity_provisioning_operations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
