import { describe, expect, it } from "vitest";
import {
  consentStatus,
  GENESIS_HASH,
  purposeChoices,
  recordHash,
  verifyChain,
  type HashedConsentFields,
  type PurposeChoice,
} from "@/lib/consent/chain";

const list: PurposeChoice[] = [
  { key: "work_records", label: "Work records", required: true, granted: true },
  { key: "work_route", label: "Route", required: false, granted: false },
];

// The shape the mobile app's old company sign-up stored (records #83, #84).
const legacy = { required: ["age_verified_18_plus", "security_logs"], optional: ["product_updates"] };

describe("consent choices in either stored shape", () => {
  it("passes a list of choices through", () => {
    expect(purposeChoices(list)).toEqual(list);
  });

  it("reads the old { required, optional } shape as granted choices, labelled by key", () => {
    expect(purposeChoices(legacy)).toEqual([
      { key: "age_verified_18_plus", label: "age_verified_18_plus", required: true, granted: true },
      { key: "security_logs", label: "security_logs", required: true, granted: true },
      { key: "product_updates", label: "product_updates", required: false, granted: true },
    ]);
  });

  it("reads anything else as no choices instead of breaking", () => {
    for (const raw of [null, undefined, "x", 3, { required: "nope" }, [null, 1, "a"]]) {
      expect(Array.isArray(purposeChoices(raw))).toBe(true);
    }
    expect(purposeChoices([null, { key: "a", label: "A", required: true, granted: true }])).toHaveLength(1);
  });

  it("gives a person's current choices from an old-shape record", () => {
    const status = consentStatus(
      [{ noticeVersion: 3, action: "GRANTED", createdAt: new Date(), seq: 83, purposes: legacy }],
      3,
    );
    expect(status.state).toBe("current");
    if (status.state === "current") expect(status.choices.map((c) => c.key)).toContain("security_logs");
  });
});

describe("the integrity check never crashes on an odd record", () => {
  const fields = (purposes: unknown): HashedConsentFields => ({
    noticeKey: "employee",
    noticeVersion: 3,
    noticeHash: "h",
    userId: null,
    email: "a@example.com",
    tenantId: null,
    tenantName: null,
    subject: "EMPLOYEE",
    action: "GRANTED",
    purposes: purposes as PurposeChoice[],
    documents: null,
    method: "test",
    language: "en",
    ipAddress: null,
    userAgent: null,
    createdAt: "2026-10-11T00:00:00.000Z",
  });

  it("hashes a list exactly as before", () => {
    const f = fields(list);
    expect(recordHash(GENESIS_HASH, f)).toBe(recordHash(GENESIS_HASH, fields([...list])));
  });

  it("reports a record whose choices aren't a list as a mismatch, not an exception", () => {
    const good = fields(list);
    const goodHash = recordHash(GENESIS_HASH, good);
    const odd = fields(legacy);
    const result = verifyChain([
      { ...good, seq: 1, prevHash: GENESIS_HASH, recordHash: goodHash },
      { ...odd, seq: 2, prevHash: goodHash, recordHash: "not-what-it-hashes-to" },
    ]);
    expect(result).toMatchObject({ ok: false, checked: 1, brokenAtSeq: 2 });
  });
});
