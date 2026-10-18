-- Create unique index on normalized (lowercase, trimmed) email to guarantee case-insensitive uniqueness in PostgreSQL
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_lower_idx"
ON "users" (LOWER(TRIM("email")))
WHERE "email" IS NOT NULL;
