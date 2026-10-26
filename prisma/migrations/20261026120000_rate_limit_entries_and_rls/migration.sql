-- Rate-limit counters (apps/web/src/lib/security/rate-limiter.ts), created
-- here instead of by the app at runtime. IF NOT EXISTS: the live app may
-- already have created this table itself. Keys are hashed by the app.
CREATE TABLE IF NOT EXISTS "rate_limit_entries" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "reset_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rate_limit_entries_pkey" PRIMARY KEY ("key")
);

CREATE INDEX IF NOT EXISTS "idx_rate_limit_reset_at" ON "rate_limit_entries"("reset_at");

-- Neither table is read through Supabase's public API. Locked to the owner
-- like every other table (apps/web/scripts/setup-rls.ts lists both too).
ALTER TABLE "rate_limit_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "identity_provisioning_operations" ENABLE ROW LEVEL SECURITY;
