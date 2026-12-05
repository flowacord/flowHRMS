// node --test scripts/check-migrations.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const { pendingFromStatus } = require("./check-migrations.cjs");

test("one pending migration (prisma 7 wording)", () => {
  const out = [
    "41 migrations found in prisma/migrations",
    "Following migration have not yet been applied:",
    "20261206120000_mobile_identity",
    "",
    "To apply migrations in development run prisma migrate dev.",
    "To apply migrations in production run prisma migrate deploy.",
  ].join("\n");
  assert.deepEqual(pendingFromStatus(out), ["20261206120000_mobile_identity"]);
});

test("several pending migrations, Windows line endings", () => {
  const out = "Following migrations have not yet been applied:\r\n20261201000000_a\r\n20261202000000_b\r\n\r\nTo apply...";
  assert.deepEqual(pendingFromStatus(out), ["20261201000000_a", "20261202000000_b"]);
});

test("up to date", () => {
  assert.deepEqual(pendingFromStatus("41 migrations found\n\nDatabase schema is up to date!"), []);
});

test("database ahead of this commit (rollback) does not block", () => {
  const out = [
    "Your local migration history and the migrations table from your database are different:",
    "",
    "The last common migration is: 20261205000000_overtime",
    "",
    "The migration from the database are not found locally in prisma/migrations:",
    "20261206120000_mobile_identity",
  ].join("\n");
  assert.deepEqual(pendingFromStatus(out), []);
});

test("unrelated output", () => {
  assert.deepEqual(pendingFromStatus("Error: P1001: Can't reach database server"), []);
});
