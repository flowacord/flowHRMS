import { readFileSync } from "fs";
import { resolve } from "path";
import { Client } from "pg";

// 1. Load .env.local
try {
  const envContent = readFileSync(resolve(__dirname, "../.env.local"), "utf-8");
  for (const line of envContent.split("\n")) {
    const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
    if (match) {
      let value = match[2]?.trim() || "";
      if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
      process.env[match[1]] = value;
    }
  }
} catch (e) {
  console.error("Could not load .env.local", e);
}

const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;

if (!connectionString) {
  console.error("No DATABASE_URL or DIRECT_URL found in environment.");
  process.exit(1);
}

async function verifyAndMigrate() {
  const client = new Client({ connectionString });
  await client.connect();

  console.log("Connected to PostgreSQL database.");

  // 1. Check for case-insensitive collisions in existing rows
  const collisionQuery = `
    SELECT LOWER(TRIM(email)) AS norm_email, COUNT(*) as count, ARRAY_AGG(id) as ids, ARRAY_AGG(email) as emails
    FROM users
    WHERE email IS NOT NULL
    GROUP BY LOWER(TRIM(email))
    HAVING COUNT(*) > 1;
  `;
  const collisions = await client.query(collisionQuery);
  console.log(`Email collisions found in database: ${collisions.rowCount}`);
  if (collisions.rowCount && collisions.rowCount > 0) {
    console.error("Collision details:", collisions.rows);
    process.exit(1);
  }

  // 2. Ensure all existing emails are trimmed & lowercase
  const normalizeRes = await client.query(`
    UPDATE users
    SET email = LOWER(TRIM(email))
    WHERE email IS NOT NULL AND email != LOWER(TRIM(email));
  `);
  console.log(`Normalized ${normalizeRes.rowCount} legacy unnormalized user records.`);

  // 3. Create the unique index if it does not exist
  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS "users_email_lower_idx"
    ON users (LOWER(TRIM(email)))
    WHERE email IS NOT NULL;
  `);
  console.log("Unique index creation query executed.");

  // 4. Verify index in pg_indexes
  const indexDefQuery = `
    SELECT indexname, indexdef
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'users'
      AND indexname = 'users_email_lower_idx';
  `;
  const indexDef = await client.query(indexDefQuery);
  console.log("pg_indexes:", indexDef.rows);

  // 5. Verify index validity in pg_index (indisready, indisvalid)
  const validityQuery = `
    SELECT
      i.relname AS index_name,
      ix.indisready,
      ix.indisvalid
    FROM pg_index AS ix
    JOIN pg_class AS i ON i.oid = ix.indexrelid
    JOIN pg_class AS t ON t.oid = ix.indrelid
    JOIN pg_namespace AS n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'users'
      AND i.relname = 'users_email_lower_idx';
  `;
  const validity = await client.query(validityQuery);
  console.log("pg_index validity:", validity.rows);

  await client.end();
}

verifyAndMigrate().catch((err) => {
  console.error("Verification failed:", err);
  process.exit(1);
});
