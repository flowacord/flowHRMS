-- Route tracking (ROUTE-TRACKING.md; MODULES.md Amendment 5): points recorded
-- between check-in and check-out for people the company has switched on and
-- who have agreed. Additive: one new column with a default, three new tables.

-- CreateEnum
CREATE TYPE "RouteSignalKind" AS ENUM ('STARTED', 'STOPPED', 'RESUMED', 'PERMISSION_DENIED', 'BACKGROUND_DENIED', 'LOCATION_OFF', 'BATTERY_SAVER', 'CONSENT_MISSING');

-- AlterTable
ALTER TABLE "tenant_memberships" ADD COLUMN     "routeTracking" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "route_points" (
    "id" BIGSERIAL NOT NULL,
    "tenantId" UUID NOT NULL,
    "membershipId" UUID NOT NULL,
    "recordId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracyM" DOUBLE PRECISION,
    "speedMps" DOUBLE PRECISION,
    "isMocked" BOOLEAN NOT NULL DEFAULT false,
    "batteryPct" INTEGER,

    CONSTRAINT "route_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "route_signals" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "membershipId" UUID NOT NULL,
    "recordId" UUID,
    "at" TIMESTAMP(3) NOT NULL,
    "kind" "RouteSignalKind" NOT NULL,
    "detail" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "route_signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "route_days" (
    "recordId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "membershipId" UUID NOT NULL,
    "workDate" DATE NOT NULL,
    "firstAt" TIMESTAMP(3),
    "lastAt" TIMESTAMP(3),
    "lastLat" DOUBLE PRECISION,
    "lastLng" DOUBLE PRECISION,
    "lastAccuracyM" DOUBLE PRECISION,
    "lastBatteryPct" INTEGER,
    "pointCount" INTEGER NOT NULL DEFAULT 0,
    "distanceM" INTEGER NOT NULL DEFAULT 0,
    "movingSeconds" INTEGER NOT NULL DEFAULT 0,
    "stoppedSeconds" INTEGER NOT NULL DEFAULT 0,
    "gapSeconds" INTEGER NOT NULL DEFAULT 0,
    "flagCount" INTEGER NOT NULL DEFAULT 0,
    "summary" JSONB,
    "summarisedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "route_days_pkey" PRIMARY KEY ("recordId")
);

-- CreateIndex
CREATE INDEX "route_points_tenantId_recordId_at_idx" ON "route_points"("tenantId", "recordId", "at");

-- CreateIndex
CREATE INDEX "route_points_tenantId_at_idx" ON "route_points"("tenantId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "route_points_membershipId_at_key" ON "route_points"("membershipId", "at");

-- CreateIndex
CREATE INDEX "route_signals_tenantId_recordId_at_idx" ON "route_signals"("tenantId", "recordId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "route_signals_membershipId_at_kind_key" ON "route_signals"("membershipId", "at", "kind");

-- CreateIndex
CREATE INDEX "route_days_tenantId_workDate_idx" ON "route_days"("tenantId", "workDate");

-- CreateIndex
CREATE INDEX "route_days_tenantId_membershipId_workDate_idx" ON "route_days"("tenantId", "membershipId", "workDate");

-- AddForeignKey
ALTER TABLE "route_points" ADD CONSTRAINT "route_points_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_points" ADD CONSTRAINT "route_points_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "attendance_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_signals" ADD CONSTRAINT "route_signals_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_signals" ADD CONSTRAINT "route_signals_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "attendance_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_days" ADD CONSTRAINT "route_days_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_days" ADD CONSTRAINT "route_days_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "attendance_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Not read through Supabase's public API. Locked to the owner like every
-- other table (apps/web/scripts/setup-rls.ts lists them too).
ALTER TABLE "route_points" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "route_signals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "route_days" ENABLE ROW LEVEL SECURITY;
