-- Route tracking 1.2 (ROUTE-TRACKING.md): what the person was doing at each
-- fix, and the steps the phone counted, for dead reckoning through short
-- stretches without GPS. Additive: one nullable column and one new table.

-- AlterTable
ALTER TABLE "route_points" ADD COLUMN     "activity" TEXT;

-- CreateTable
CREATE TABLE "route_steps" (
    "id" BIGSERIAL NOT NULL,
    "tenantId" UUID NOT NULL,
    "membershipId" UUID NOT NULL,
    "recordId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "steps" INTEGER NOT NULL,
    "headingDeg" DOUBLE PRECISION,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "route_steps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "route_steps_tenantId_recordId_at_idx" ON "route_steps"("tenantId", "recordId", "at");

-- CreateIndex
CREATE INDEX "route_steps_tenantId_at_idx" ON "route_steps"("tenantId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "route_steps_membershipId_at_key" ON "route_steps"("membershipId", "at");

-- AddForeignKey
ALTER TABLE "route_steps" ADD CONSTRAINT "route_steps_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_steps" ADD CONSTRAINT "route_steps_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "attendance_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Not read through Supabase's public API. Locked to the owner like every
-- other table (apps/web/scripts/setup-rls.ts lists it too).
ALTER TABLE "route_steps" ENABLE ROW LEVEL SECURITY;
