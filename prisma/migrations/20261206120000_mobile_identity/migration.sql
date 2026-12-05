-- Mobile identity: every person's Indian mobile number (users.phone, already
-- unique) becomes valid and locked.
--
-- * users_phone_format   - a number, when present, is +91 and ten digits
--                          starting 6-9.
-- * users_phone_required - a number is required, except for a Flowacord
--                          support identity and an account closed (DELETED).
-- * users_phone_lock     - a trigger refuses any change of an existing number
--                          unless the transaction has declared a reason with
--                          set_config('flowhrms.mobile_change', <reason>, true)
--                          (see lib/users/mobile-lock.ts). The setting is
--                          transaction-local, so it cannot leak to other work.
-- * the request/vote tables for the approved change flow, the password-reset
--   table, a new ActionRequestKind value, and the approval permission.
--
-- BEFORE APPLYING: run `npm run mobile-precheck` (apps/web) and fix every row
-- it reports. The two CHECKs below fail if any existing user row breaks them.
-- The whole file runs as one transaction, so such a failure changes nothing
-- (no enum, table, constraint or trigger is left behind) - but Prisma records
-- the migration as FAILED and refuses to deploy again until told:
--   npx prisma migrate resolve --rolled-back 20261206120000_mobile_identity
-- then fix the rows, re-run the precheck, and deploy again.
--
-- The new tables are server-only (Prisma), never read through Supabase's
-- public API: RLS is switched on with no policies, below, like every other
-- table (apps/web/scripts/setup-rls.ts lists them too).

-- CreateEnum
CREATE TYPE "MobileChangeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PasswordResetKind" AS ENUM ('LINK', 'SMS_CODE');

-- AlterEnum
ALTER TYPE "ActionRequestKind" ADD VALUE 'MOBILE_CHANGE';

-- CreateTable
CREATE TABLE "mobile_change_requests" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "oldPhone" TEXT NOT NULL,
    "newPhone" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "requestedById" UUID NOT NULL,
    "status" "MobileChangeStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mobile_change_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobile_change_votes" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "decision" "MobileChangeStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "note" TEXT,

    CONSTRAINT "mobile_change_votes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_resets" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "PasswordResetKind" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_resets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mobile_change_requests_userId_status_idx" ON "mobile_change_requests"("userId", "status");

-- CreateIndex
CREATE INDEX "mobile_change_votes_tenantId_decision_idx" ON "mobile_change_votes"("tenantId", "decision");

-- CreateIndex
CREATE UNIQUE INDEX "mobile_change_votes_requestId_tenantId_key" ON "mobile_change_votes"("requestId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "password_resets_tokenHash_key" ON "password_resets"("tokenHash");

-- CreateIndex
CREATE INDEX "password_resets_userId_idx" ON "password_resets"("userId");

-- AddForeignKey
ALTER TABLE "mobile_change_requests" ADD CONSTRAINT "mobile_change_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_change_votes" ADD CONSTRAINT "mobile_change_votes_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "mobile_change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobile_change_votes" ADD CONSTRAINT "mobile_change_votes_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Not read through Supabase's public API. Locked to the owner like every
-- other table (apps/web/scripts/setup-rls.ts lists them too).
ALTER TABLE "mobile_change_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mobile_change_votes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "password_resets" ENABLE ROW LEVEL SECURITY;

-- The number rules (hand-written; Prisma cannot express CHECKs or triggers).
ALTER TABLE "users" ADD CONSTRAINT "users_phone_format"
  CHECK (phone IS NULL OR phone ~ '^\+91[6-9][0-9]{9}$');

ALTER TABLE "users" ADD CONSTRAINT "users_phone_required"
  CHECK (phone IS NOT NULL OR "supportOfUserId" IS NOT NULL OR status = 'DELETED');

CREATE FUNCTION users_phone_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('flowhrms.mobile_change', true), '') <> '' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'mobile number is locked';
END;
$$;

CREATE TRIGGER users_phone_lock
  BEFORE UPDATE OF phone ON "users"
  FOR EACH ROW
  WHEN (OLD.phone IS DISTINCT FROM NEW.phone)
  EXECUTE FUNCTION users_phone_lock();

-- The permission that lets a company's people approve a colleague's mobile
-- number change, with its default grants (Owner, Super Admin, Admin, HR, Manager, Team Leader; managers and team leaders decide only within their reporting line, enforced in the app).
INSERT INTO "permissions" ("id", "key", "name", "isSensitive")
VALUES (gen_random_uuid(), 'employees.mobile_change.approve', 'Approve mobile number changes', true)
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r
JOIN "permissions" p ON p."key" = 'employees.mobile_change.approve'
WHERE r."isSystem" = true AND r."key" IN ('OWNER', 'SUPER_ADMIN', 'ADMIN', 'HR', 'MANAGER', 'TEAM_LEADER')
ON CONFLICT DO NOTHING;
