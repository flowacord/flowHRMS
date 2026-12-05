/**
 * The mobile-number rules in the database (migration 20261206120000): the
 * format and presence CHECKs and the lock trigger. Real database; skips
 * itself without one. Needs the migration applied.
 *
 * Production safety: only users with unique test+...@example.invalid
 * addresses are created, and they are deleted afterwards. Nothing else is
 * touched. The phone numbers are random and never printed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { config as loadEnv } from "dotenv";
import { randomUUID } from "node:crypto";

loadEnv({ path: [".env.local", ".env"], quiet: true });
if (process.env.DIRECT_URL) process.env.DATABASE_URL = process.env.DIRECT_URL;

const HAS_DB = Boolean(process.env.DATABASE_URL);
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
vi.mock("server-only", () => ({}));

function randomMobile(): string {
  const first = 6 + Math.floor(Math.random() * 4);
  let rest = "";
  for (let i = 0; i < 9; i++) rest += Math.floor(Math.random() * 10);
  return `+91${first}${rest}`;
}

describe.skipIf(!HAS_DB)("mobile number lock and rules (database)", () => {
  let db: typeof import("@/lib/db").getDb extends () => infer R ? R : never;
  let withMobileChangeAllowance: typeof import("@/lib/users/mobile-lock").withMobileChangeAllowance;
  const created: string[] = [];

  async function makeUser(data: { phone?: string | null; supportOf?: string } = {}) {
    const user = await db.user.create({
      data: {
        email: `test+${randomUUID()}@example.invalid`,
        displayName: "Mobile lock test",
        phone: data.phone === undefined ? randomMobile() : data.phone,
        supportOfUserId: data.supportOf,
      },
    });
    created.push(user.id);
    return user;
  }

  beforeAll(async () => {
    const mod = await import("@/lib/db");
    db = mod.getDb() as never;
    ({ withMobileChangeAllowance } = await import("@/lib/users/mobile-lock"));
  });

  afterAll(async () => {
    if (!db) return;
    // Support identities first: they point at the user they act for.
    await db.user.deleteMany({ where: { supportOfUserId: { in: created } } });
    await db.user.deleteMany({ where: { id: { in: created } } });
  });

  it("refuses a direct phone update", async () => {
    const user = await makeUser();
    await expect(
      db.user.update({ where: { id: user.id }, data: { phone: randomMobile() } }),
    ).rejects.toThrow(/mobile number is locked/);
    const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.phone).toBe(user.phone);
  });

  it("allows it inside withMobileChangeAllowance", async () => {
    const user = await makeUser();
    const next = randomMobile();
    await db.$transaction(async (tx) => {
      await withMobileChangeAllowance(tx, "test:change", () =>
        tx.user.update({ where: { id: user.id }, data: { phone: next } }),
      );
    });
    const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.phone).toBe(next);
    // The allowance ended with the transaction.
    await expect(
      db.user.update({ where: { id: user.id }, data: { phone: randomMobile() } }),
    ).rejects.toThrow(/mobile number is locked/);
  });

  it("refuses a malformed phone", async () => {
    await expect(makeUser({ phone: "+9112345" })).rejects.toThrow(/users_phone_format/);
  });

  it("refuses null phone for a normal user", async () => {
    await expect(makeUser({ phone: null })).rejects.toThrow(/users_phone_required/);
  });

  it("allows null for a support identity", async () => {
    const owner = await makeUser();
    const support = await makeUser({ phone: null, supportOf: owner.id });
    expect(support.phone).toBeNull();
  });
});
