import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { provisionTenant } from "@/lib/platform/provision";

/** A database that records every call; refusals must come before any write. */
function fakeDb(opts: { existingUser?: unknown; phoneHolder?: unknown } = {}) {
  const calls: string[] = [];
  const db = {
    tenant: { findUnique: vi.fn(async () => null) },
    user: {
      findUnique: vi.fn(async () => opts.existingUser ?? null),
      findFirst: vi.fn(async () => opts.phoneHolder ?? null),
    },
    permission: { findMany: vi.fn(async () => { calls.push("read"); return []; }) },
    module: { findMany: vi.fn(async () => []) },
    feature: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async () => { calls.push("write"); }),
  };
  return { db: db as never, calls };
}

const base = {
  name: "Acme Hardware",
  ownerName: "Priya Shah",
  ownerEmail: "owner@acme.example",
  slug: "acme-hardware",
  origin: "https://example.test",
  actor: { type: "SYSTEM" as const, via: "test" },
};

describe("provisionTenant: owner mobile", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses a new owner with no mobile, before any write", async () => {
    const { db, calls } = fakeDb();
    const res = await provisionTenant(db, base);
    expect(res).toEqual({ ok: false, error: "Owner mobile number is required." });
    expect(calls).toEqual([]);
  });

  it("refuses a malformed mobile", async () => {
    const { db, calls } = fakeDb();
    for (const bad of ["", "9876543210", "+915876543210", "+91987654321"]) {
      const res = await provisionTenant(db, { ...base, ownerMobile: bad });
      expect(res).toEqual({ ok: false, error: "Owner mobile number is required." });
    }
    expect(calls).toEqual([]);
  });

  it("refuses a number already in use, without printing it", async () => {
    const { db, calls } = fakeDb({ phoneHolder: { id: "u1" } });
    const res = await provisionTenant(db, { ...base, ownerMobile: "+919876543210" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toMatch(/already in use/);
      expect(res.error).not.toMatch(/9876543210/);
    }
    expect(calls).toEqual([]);
  });

  it("does not demand a mobile for an owner who already exists", async () => {
    const { db, calls } = fakeDb({ existingUser: { id: "u9", displayName: "Priya", memberships: [] } });
    // Gets past the mobile rule and on to reading the catalog.
    await provisionTenant(db, base).catch(() => undefined);
    expect(calls).toContain("read");
  });
});
