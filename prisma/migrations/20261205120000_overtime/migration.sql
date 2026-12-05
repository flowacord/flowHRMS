-- CreateEnum
CREATE TYPE "PunchKind" AS ENUM ('REGULAR', 'OVERTIME');

-- CreateEnum
CREATE TYPE "OvertimeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterEnum
ALTER TYPE "ActionRequestKind" ADD VALUE IF NOT EXISTS 'OVERTIME_REQUEST';

-- AlterTable
ALTER TABLE "attendance_punches" ADD COLUMN     "kind" "PunchKind" NOT NULL DEFAULT 'REGULAR';

-- AlterTable
ALTER TABLE "tenant_memberships" ADD COLUMN     "overtimeRatePerHour" DECIMAL(10,2);

-- CreateTable
CREATE TABLE "overtime_requests" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "membershipId" UUID NOT NULL,
    "recordId" UUID NOT NULL,
    "punchId" UUID NOT NULL,
    "fromAt" TIMESTAMP(3) NOT NULL,
    "punchInAt" TIMESTAMP(3) NOT NULL,
    "toAt" TIMESTAMP(3),
    "closedBy" TEXT,
    "insideMinutes" INTEGER,
    "outsideMinutes" INTEGER,
    "unknownMinutes" INTEGER,
    "status" "OvertimeStatus" NOT NULL DEFAULT 'PENDING',
    "approvedMinutes" INTEGER,
    "ratePerHour" DECIMAL(10,2),
    "amount" DECIMAL(12,2),
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "overtime_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "overtime_requests_recordId_key" ON "overtime_requests"("recordId");

-- CreateIndex
CREATE UNIQUE INDEX "overtime_requests_punchId_key" ON "overtime_requests"("punchId");

-- CreateIndex
CREATE INDEX "overtime_requests_tenantId_status_idx" ON "overtime_requests"("tenantId", "status");

-- CreateIndex
CREATE INDEX "overtime_requests_tenantId_membershipId_fromAt_idx" ON "overtime_requests"("tenantId", "membershipId", "fromAt");

-- AddForeignKey
ALTER TABLE "overtime_requests" ADD CONSTRAINT "overtime_requests_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_requests" ADD CONSTRAINT "overtime_requests_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "tenant_memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_requests" ADD CONSTRAINT "overtime_requests_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "tenant_memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_requests" ADD CONSTRAINT "overtime_requests_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "attendance_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "overtime_requests" ADD CONSTRAINT "overtime_requests_punchId_fkey" FOREIGN KEY ("punchId") REFERENCES "attendance_punches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
