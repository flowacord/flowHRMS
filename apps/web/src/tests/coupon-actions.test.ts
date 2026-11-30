/**
 * The coupon server actions' refusals, with the session guard and the
 * database stubbed (no database is touched):
 *
 * - checkCouponAction (Apply): only an owner or admin; failed look-ups are
 *   limited (coupon-tries.ts) and good ones never use up a try; only the
 *   coupon's terms go back to the browser.
 * - startCheckoutAction (Pay): a higher price says `priceChanged` (with the
 *   coupon's fresh terms) and writes nothing; a refused code says
 *   `couponRefused` and writes nothing; any other refusal leaves the coupon on.
 * - saveCouponAction (platform): only a platform admin; a duplicate code is
 *   refused; an edit keeps the stored code; switching off is audited.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_FAILED_COUPON_TRIES, TOO_MANY_COUPON_TRIES } from "@/lib/billing/coupon-tries";
import { priceChangedMessage, quote } from "@/lib/billing/pricing";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  session: null as unknown as Row,
  /** Coupon rows by code, as the first look (outside the lock) reads them. */
  coupons: {} as Record<string, Row>,
  /** As the second look (under the lock) reads them; falls back to `coupons`. */
  couponsUnderLock: null as Record<string, Row> | null,
  /** The company's own orders with the coupon, as the second look reads them. */
  oursUnderLock: [] as Row[],
  employees: 30,
  keys: { keyId: "rzp_test_x", keySecret: "secret" } as { keyId: string; keySecret: string } | null,
  createOrderError: null as Error | null,
  couponCreateError: null as unknown,
  /** Every database write and every Razorpay order, in order. */
  writes: [] as Array<{ op: string; args: unknown }>,
  reads: [] as string[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/authz/guard", () => ({
  requireSession: vi.fn(async () => h.session),
  // Like the real guard: anyone else is redirected, which Next.js does by throwing.
  requirePlatformAdmin: vi.fn(async () => {
    if (!(h.session.user as { isPlatformAdmin: boolean }).isPlatformAdmin) throw new Error("NEXT_REDIRECT /unauthorized");
    return h.session;
  }),
}));
vi.mock("@/lib/billing/activate", () => ({ settlePayment: vi.fn(), applyPlanToTenant: vi.fn() }));
vi.mock("@/lib/billing/store", async () => {
  const { normaliseSeller } = await import("@/lib/billing/seller");
  return {
    loadSeller: vi.fn(async () =>
      normaliseSeller({ legalName: "Flowacord Test", gstin: "08AAPFU0939F1ZV", address: "X", state: "Rajasthan" }),
    ),
    activeEmployeeCount: vi.fn(async () => h.employees),
    saveSeller: vi.fn(),
  };
});
vi.mock("@/lib/billing/razorpay", () => {
  class RazorpayError extends Error {}
  return {
    RazorpayError,
    razorpayKeys: () => h.keys,
    createOrder: vi.fn(async (order: unknown) => {
      if (h.createOrderError) throw h.createOrderError;
      h.writes.push({ op: "razorpay.createOrder", args: order });
      return { id: `order_${h.writes.length}` };
    }),
  };
});
vi.mock("@/lib/db", () => {
  const write = (op: string) => async (args: { data?: Row }) => {
    h.writes.push({ op, args });
    return { id: "row-new", code: "DIWALI25", ...(args?.data ?? {}) };
  };
  const coupon = (rows: () => Record<string, Row>) => ({
    findUnique: async ({ where }: { where: { code?: string; id?: string } }) => {
      h.reads.push("coupon.findUnique");
      const all = rows();
      if (where.code) return all[where.code] ?? null;
      return Object.values(all).find((r) => r.id === where.id) ?? null;
    },
  });
  const tx = {
    $executeRaw: async () => 1,
    coupon: coupon(() => h.couponsUnderLock ?? h.coupons),
    billingPayment: {
      count: async () => 0,
      // With `couponId`: the company's own orders with the coupon; without: its recent orders.
      findMany: async ({ where }: { where: Row }) => ("couponId" in where ? h.oursUnderLock : []),
      create: write("billingPayment.create"),
    },
    auditEvent: { create: write("auditEvent.create") },
  };
  const db = {
    coupon: {
      ...coupon(() => h.coupons),
      create: async (args: { data: Row }) => {
        if (h.couponCreateError) throw h.couponCreateError;
        return write("coupon.create")(args);
      },
      // Like Prisma: the stored row, with the changes made.
      update: async (args: { where: { id: string }; data: Row }) => {
        h.writes.push({ op: "coupon.update", args });
        return { ...Object.values(h.coupons).find((r) => r.id === args.where.id), ...args.data };
      },
    },
    billingPayment: { count: async () => 0, findMany: async () => [] },
    billingPlan: {
      findUnique: async ({ where }: { where: { key: string } }) => (where.key === PLAN.key ? PLAN : null),
    },
    tenant: { update: write("tenant.update") },
    auditEvent: { create: write("auditEvent.create") },
    $transaction: async (fn: (t: typeof tx) => unknown) => {
      h.writes.push({ op: "$transaction", args: null });
      return fn(tx);
    },
  };
  return { getDb: () => db };
});

const PLAN = {
  id: "plan-core",
  key: "core",
  name: "Core",
  active: true,
  priceMonthly: 1499,
  priceAnnual: 14990,
  includedEmployees: 25,
  extraEmployeeMonthly: 49,
  extraEmployeeAnnual: 490,
};
const COUPON_ROW = {
  id: "c1",
  code: "DIWALI25",
  description: "Diwali 2026, internal note",
  kind: "PERCENT",
  percent: 25,
  amountRupees: null,
  capRupees: null,
  active: true,
  validFrom: new Date("2026-01-01T00:00:00+05:30"),
  validUntil: null,
  maxUses: null,
  createdById: "admin-1",
  updatedById: "admin-1",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};
const TERMS = { code: "DIWALI25", kind: "PERCENT" as const, percent: 25, amountRupees: null, capRupees: null };
const BUYER = { name: "Demo Co", gstin: "", address: "1 Test Road", city: "Jaipur", state: "Rajasthan" as const, pincode: "302001" };
const ONLY_OWNER = "Only the company's owner or an admin can pay.";

let tenantSeq = 0;
function sessionFor(over: { roleKey?: string; isPlatformAdmin?: boolean } = {}): Row {
  tenantSeq += 1; // A fresh company per test: the try counter lives in memory.
  return {
    user: { id: "u1", displayName: "Asha", email: "asha@example.com", isPlatformAdmin: over.isPlatformAdmin ?? false },
    tenant: { id: `tenant-${tenantSeq}`, slug: "demo", name: "Demo Co", timezone: "Asia/Kolkata" },
    membership: { id: "m1", roleKey: over.roleKey ?? "OWNER", roleName: "Owner", employeeCode: null },
    permissions: new Set<string>(),
  };
}

const shownTotal = (employees: number, coupon: typeof TERMS | null) =>
  quote({ plan: PLAN, cycle: "MONTHLY", employees, sellerState: "Rajasthan", buyerState: "Rajasthan", coupon }).totalPaise;

beforeEach(() => {
  h.session = sessionFor();
  h.coupons = { DIWALI25: COUPON_ROW };
  h.couponsUnderLock = null;
  h.oursUnderLock = [];
  h.employees = 30;
  h.keys = { keyId: "rzp_test_x", keySecret: "secret" };
  h.createOrderError = null;
  h.couponCreateError = null;
  h.writes = [];
  h.reads = [];
});

const { checkCouponAction, startCheckoutAction } = await import("@/lib/billing/actions");
const { saveCouponAction } = await import("@/lib/billing/platform-actions");

const pay = (over: Partial<Parameters<typeof startCheckoutAction>[0]> = {}) =>
  startCheckoutAction({
    planKey: "core",
    cycle: "MONTHLY",
    buyer: BUYER,
    couponCode: "DIWALI25",
    quotedTotalPaise: shownTotal(30, TERMS),
    ...over,
  });

describe("checkCouponAction (Apply)", () => {
  it("refuses anyone but the owner or an admin, without looking the code up", async () => {
    h.session = sessionFor({ roleKey: "EMPLOYEE" });
    expect(await checkCouponAction({ code: "DIWALI25" })).toEqual({ ok: false, error: ONLY_OWNER });
    expect(h.reads).toEqual([]);
  });

  it("returns only the coupon's terms: no id, note, dates, limits or switch", async () => {
    expect(await checkCouponAction({ code: "diwali25" })).toEqual({ ok: true, coupon: TERMS });
  });

  it("failed look-ups count: after the limit even a good code is refused, without a look-up", async () => {
    for (let i = 0; i < MAX_FAILED_COUPON_TRIES; i++) {
      expect(await checkCouponAction({ code: `NOPE${i}` })).toEqual({ ok: false, error: "That code isn't valid." });
    }
    h.reads = [];
    expect(await checkCouponAction({ code: "DIWALI25" })).toEqual({ ok: false, error: TOO_MANY_COUPON_TRIES });
    expect(h.reads).toEqual([]);
  });

  it("a code that isn't a code at all, or is switched off, counts as a failed try", async () => {
    h.coupons.OFF1 = { ...COUPON_ROW, id: "c2", code: "OFF1", active: false };
    for (let i = 0; i < MAX_FAILED_COUPON_TRIES / 2; i++) {
      expect((await checkCouponAction({ code: "x" })).ok).toBe(false);
      expect((await checkCouponAction({ code: "OFF1" })).ok).toBe(false);
    }
    expect(await checkCouponAction({ code: "DIWALI25" })).toEqual({ ok: false, error: TOO_MANY_COUPON_TRIES });
  });

  it("successful look-ups don't count", async () => {
    for (let i = 0; i < 3 * MAX_FAILED_COUPON_TRIES; i++) {
      expect((await checkCouponAction({ code: "DIWALI25" })).ok).toBe(true);
    }
    for (let i = 0; i < MAX_FAILED_COUPON_TRIES - 1; i++) await checkCouponAction({ code: "NOPE" });
    expect((await checkCouponAction({ code: "DIWALI25" })).ok).toBe(true);
    await checkCouponAction({ code: "NOPE" });
    expect(await checkCouponAction({ code: "DIWALI25" })).toEqual({ ok: false, error: TOO_MANY_COUPON_TRIES });
  });

  it("Pay shares the limit: failed codes on Pay count, a good code paid again and again doesn't", async () => {
    for (let i = 0; i < 2 * MAX_FAILED_COUPON_TRIES; i++) expect((await pay()).ok).toBe(true);
    expect((await checkCouponAction({ code: "DIWALI25" })).ok).toBe(true);
    for (let i = 0; i < MAX_FAILED_COUPON_TRIES; i++) await pay({ couponCode: `NOPE${i}` });
    expect(await checkCouponAction({ code: "DIWALI25" })).toEqual({ ok: false, error: TOO_MANY_COUPON_TRIES });
  });
});

describe("startCheckoutAction (Pay)", () => {
  const wrote = () => h.writes.map((w) => w.op);

  it("refuses anyone but the owner or an admin, and writes nothing", async () => {
    h.session = sessionFor({ roleKey: "EMPLOYEE" });
    expect(await pay()).toEqual({ ok: false, error: ONLY_OWNER });
    expect(wrote()).toEqual([]);
  });

  it("an employee added since the page loaded: priceChanged, and nothing written", async () => {
    h.employees = 31;
    const result = await pay({ couponCode: null, quotedTotalPaise: shownTotal(30, null) });
    expect(result).toEqual({ ok: false, error: priceChangedMessage(shownTotal(31, null)), priceChanged: true });
    expect(wrote()).toEqual([]);
  });

  it("a coupon edited to a smaller discount before Pay: priceChanged with the fresh terms, nothing written", async () => {
    h.coupons.DIWALI25 = { ...COUPON_ROW, percent: 10 };
    const fresh = { ...TERMS, percent: 10 };
    expect(await pay()).toEqual({
      ok: false,
      error: priceChangedMessage(shownTotal(30, fresh)),
      priceChanged: true,
      coupon: fresh,
    });
    expect(wrote()).toEqual([]);
  });

  it("the fresh price, once shown, goes through", async () => {
    h.coupons.DIWALI25 = { ...COUPON_ROW, percent: 10 };
    expect((await pay({ quotedTotalPaise: shownTotal(30, { ...TERMS, percent: 10 }) })).ok).toBe(true);
    expect(wrote()).toEqual(["tenant.update", "$transaction", "razorpay.createOrder", "billingPayment.create", "auditEvent.create"]);
  });

  it("a code refused before the lock: couponRefused, and nothing written", async () => {
    expect(await pay({ couponCode: "NOPE" })).toEqual({ ok: false, error: "That code isn't valid.", couponRefused: true });
    h.coupons.DIWALI25 = { ...COUPON_ROW, validUntil: new Date("2026-01-31T23:59:59.999+05:30") };
    expect(await pay()).toEqual({ ok: false, error: "That code expired on 31 Jan 2026.", couponRefused: true });
    expect(wrote()).toEqual([]);
  });

  it("a code refused under the lock (another payment open with it): couponRefused, no order", async () => {
    h.oursUnderLock = [{ id: "row-other", status: "CREATED", createdAt: new Date(Date.now() - 5 * 60 * 1000) }];
    const result = await pay();
    expect(result).toMatchObject({ ok: false, couponRefused: true });
    expect(result).not.toHaveProperty("priceChanged");
    expect(wrote()).not.toContain("razorpay.createOrder");
    expect(wrote()).not.toContain("billingPayment.create");
  });

  it("a coupon edited between the first look and the lock: priceChanged with the fresh terms, no order", async () => {
    h.couponsUnderLock = { DIWALI25: { ...COUPON_ROW, percent: 10 } };
    const fresh = { ...TERMS, percent: 10 };
    expect(await pay()).toEqual({
      ok: false,
      error: priceChangedMessage(shownTotal(30, fresh)),
      priceChanged: true,
      coupon: fresh,
    });
    expect(wrote()).not.toContain("razorpay.createOrder");
    expect(wrote()).not.toContain("billingPayment.create");
  });

  it("refusals that aren't about the code don't take the coupon off", async () => {
    const plain = (r: unknown) => {
      expect(r).toMatchObject({ ok: false });
      expect(r).not.toHaveProperty("couponRefused");
      expect(r).not.toHaveProperty("priceChanged");
    };
    h.createOrderError = new Error("network down");
    const unreachable = await pay();
    plain(unreachable);
    expect(unreachable).toMatchObject({ error: "We couldn't reach Razorpay. Try again in a minute." });
    h.createOrderError = null;

    h.keys = null;
    plain(await pay());
    h.keys = { keyId: "rzp_test_x", keySecret: "secret" };

    for (let i = 0; i < MAX_FAILED_COUPON_TRIES; i++) await checkCouponAction({ code: "NOPE" });
    const tooMany = await pay();
    plain(tooMany);
    expect(tooMany).toMatchObject({ error: TOO_MANY_COUPON_TRIES });
  });
});

describe("saveCouponAction (platform)", () => {
  const FORM = {
    code: "DIWALI25",
    description: "Diwali 2026",
    kind: "PERCENT" as const,
    percent: "25",
    amountRupees: "",
    capRupees: "",
    validFrom: "2026-01-01",
    validUntil: "",
    maxUses: "",
    active: true,
  };

  it("refuses anyone but a platform admin, before reading or writing anything", async () => {
    h.session = sessionFor({ roleKey: "OWNER" });
    await expect(saveCouponAction({ ...FORM, code: "NEWCODE" })).rejects.toThrow(/NEXT_REDIRECT/);
    expect(h.reads).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it("refuses a code that already exists, in those words, whatever its case", async () => {
    h.session = sessionFor({ isPlatformAdmin: true });
    expect(await saveCouponAction({ ...FORM, code: "diwali25" })).toEqual({
      ok: false,
      error: "A coupon with the code DIWALI25 already exists.",
    });
    expect(h.writes).toEqual([]);
  });

  it("refuses a duplicate that slips past the check (the unique index decides)", async () => {
    h.session = sessionFor({ isPlatformAdmin: true });
    h.couponCreateError = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    expect(await saveCouponAction({ ...FORM, code: "NEWCODE" })).toEqual({
      ok: false,
      error: "A coupon with the code NEWCODE already exists.",
    });
  });

  it("on an edit, ignores the code sent and keeps the stored one", async () => {
    h.session = sessionFor({ isPlatformAdmin: true });
    const id = "11111111-1111-4111-8111-111111111111";
    h.coupons.DIWALI25 = { ...COUPON_ROW, id };
    const saved = await saveCouponAction({ ...FORM, id, code: "SOMETHINGELSE" });
    expect(saved).toMatchObject({ ok: true, message: "DIWALI25 saved." });
    const update = h.writes.find((w) => w.op === "coupon.update")?.args as { data: Row };
    expect(update.data).not.toHaveProperty("code");
    const audit = h.writes.find((w) => w.op === "auditEvent.create")?.args as { data: { after: Row } };
    expect(audit.data.after.code).toBe("DIWALI25");
    expect(h.writes.map((w) => w.op)).not.toContain("coupon.create");
  });

  it("switching a code off is written to the activity log with before and after", async () => {
    h.session = sessionFor({ isPlatformAdmin: true });
    const id = "22222222-2222-4222-8222-222222222222";
    h.coupons.DIWALI25 = { ...COUPON_ROW, id };
    expect(await saveCouponAction({ ...FORM, id, active: false })).toMatchObject({ ok: true });
    const update = h.writes.find((w) => w.op === "coupon.update")?.args as { where: Row; data: Row };
    expect(update).toMatchObject({ where: { id }, data: { active: false, updatedById: "u1" } });
    const audit = h.writes.find((w) => w.op === "auditEvent.create")?.args as { data: Row };
    expect(audit.data).toMatchObject({
      actorType: "PLATFORM",
      actorUserId: "u1",
      action: "billing.coupon_changed",
      entityType: "coupon",
      entityId: id,
      before: { code: "DIWALI25", active: true },
      after: { code: "DIWALI25", active: false },
    });
  });
});
