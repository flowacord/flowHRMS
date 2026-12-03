/**
 * What the mobile app shows and records for consent — without a database.
 *
 * The app's consent screen showed every person the same text, written into
 * the app, for a company OWNER registering a company — while recording an
 * EMPLOYEE's agreement to the employee notice they were never shown. The
 * app now shows what the server sends; proven here:
 *
 * - an employee is sent the employee notice in full (v5, with the route and
 *   physical-activity text), issued by their employer — and nothing else;
 * - an owner is sent the two owner notices, issued by Flowacord;
 * - each comes with its public page and its purposes;
 * - an employee's ticked purposes are recorded against the employee notice,
 *   and a missing required one is refused;
 * - the sign-up screen gets the two owner notices before any account exists,
 *   and the boxes it sends back are accepted by the sign-up's own check;
 * - consent is recorded only against the exact text shown: the app sends
 *   back each notice's version and sha256, and a missing, older or
 *   different one is refused (APP_UPDATE_REQUIRED / NOTICE_CHANGED);
 * - a notice missing its version (or hash, or boxes) is not shown at all —
 *   the app has nothing to fall back to.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  isOwner: false,
  /** Notice key -> standing. */
  standing: {} as Record<string, "current" | "outdated" | "missing">,
  recorded: [] as Array<{ noticeKey: string; shownHash?: string; purposes: Array<{ key: string; granted: boolean }> }>,
  /** Notice key -> the published sha256, when it differs from this build's text. */
  publishedSha: {} as Record<string, string>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/auth/api-auth", () => ({
  apiAuthError: vi.fn(),
  resolveApiAuth: vi.fn(async () => ({
    ok: true,
    role: { key: state.isOwner ? "OWNER" : "EMPLOYEE", name: state.isOwner ? "Owner" : "Employee" },
    session: {
      user: { id: "user-1", email: "person@example.com", displayName: "Asha Rao" },
      tenant: { id: "tenant-1", name: "Sunrise Traders", timezone: "Asia/Kolkata" },
      membership: { roleKey: state.isOwner ? "OWNER" : "EMPLOYEE" },
    },
  })),
}));
vi.mock("@/lib/consent/record", () => {
  class NoticeNotPublished extends Error {}
  class NoticeChanged extends Error {}
  return {
    NoticeNotPublished,
    NoticeChanged,
    requestMeta: vi.fn(async () => ({ ipAddress: null, userAgent: null })),
    // As appendConsents does: nothing is written against a text not shown.
    recordConsents: vi.fn(async (entries: typeof state.recorded) => {
      const { appNotice } = await import("@/lib/consent/app-notice");
      for (const e of entries) {
        const published = state.publishedSha[e.noticeKey] ?? appNotice(e.noticeKey as never).sha256;
        if (e.shownHash !== undefined && e.shownHash !== published) throw new NoticeChanged();
      }
      state.recorded.push(...entries);
      for (const e of entries) state.standing[e.noticeKey] = "current";
    }),
    consentStandings: vi.fn(async (_userId: string, keys: string[]) =>
      keys.map((key) => {
        const s = state.standing[key] ?? "missing";
        return {
          key,
          currentVersion: 1,
          status:
            s === "current"
              ? { state: "current", grantedAt: new Date("2026-11-05T10:00:00Z"), version: 1, choices: [] }
              : s === "outdated"
                ? { state: "outdated", version: 1 }
                : { state: "missing" },
        };
      }),
    ),
  };
});

import { GET, POST } from "@/app/api/v1/consent/route";
import { GET as signUpNotices } from "@/app/api/v1/auth/sign-up/notices/route";
import { APP_NOTICE_KEYS, appNotice } from "@/lib/consent/app-notice";
import { CURRENT_DOCUMENTS, canonicalBody } from "@/lib/consent/documents";
import { askedPurposes } from "@/lib/consent/asked";
import { sha256 } from "@/lib/consent/chain";
import { ownerConsentChoicesFromBody } from "@/lib/consent/owner";
import { parseAppNotices, shownFrom } from "@flowhrms/validation";

/** What the app sends back for the employee notice it showed. */
const SHOWN_EMPLOYEE = shownFrom([appNotice("employee")]);

const req = (method: "GET" | "POST", body?: unknown) =>
  new NextRequest("http://localhost:3000/api/v1/consent", {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer t" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

// The boxes as asked (lib/consent/asked.ts): the route box is required.
const requiredOf = (key: keyof typeof CURRENT_DOCUMENTS) =>
  askedPurposes(CURRENT_DOCUMENTS[key]).filter((p) => p.required).map((p) => p.key);

beforeEach(() => {
  state.isOwner = false;
  state.standing = {};
  state.recorded = [];
  state.publishedSha = {};
});

describe("appNotice", () => {
  it.each(APP_NOTICE_KEYS)("%s: the published text in full, with its public page", (key) => {
    const n = appNotice(key);
    const doc = CURRENT_DOCUMENTS[key];
    expect(n.version).toBe(doc.version);
    expect(n.sections).toEqual(doc.sections);
    expect(n.purposes.map((p) => p.key)).toEqual(doc.purposes.map((p) => p.key));
    expect(n.url).toBe(`https://hrms.flowacord.com/privacy/notice/${key}`);
  });

  it("the employee notice is v5 and says what route tracking and physical activity record", () => {
    const text = JSON.stringify(appNotice("employee").sections);
    expect(appNotice("employee").version).toBe(5);
    expect(text).toContain("every few seconds");
    expect(text).toContain("Physical activity");
  });
});

describe("GET /api/v1/consent", () => {
  it("an employee whose notice changed gets the employee notice, from their employer, and nothing else", async () => {
    state.standing = { employee: "outdated" };
    const json = await (await GET(req("GET"))).json();
    expect(json.accepted).toBe(false);
    expect(json.documents).toHaveLength(1);
    const [doc] = json.documents;
    expect(doc.key).toBe("employee");
    expect(doc.state).toBe("outdated");
    expect(doc.issuedBy).toBe("Sunrise Traders");
    expect(doc.sections.length).toBeGreaterThan(0);
    expect(doc.granted).toEqual([]);
    // Older app builds still get what they read.
    expect(json.notices.map((n: { key: string }) => n.key)).toEqual(["employee"]);
  });

  it("an owner gets the two owner notices, from Flowacord", async () => {
    state.isOwner = true;
    const json = await (await GET(req("GET"))).json();
    expect(json.documents.map((d: { key: string }) => d.key)).toEqual(["account_holder", "customer_terms"]);
    expect(json.documents.every((d: { issuedBy: string }) => d.issuedBy === "Flowacord")).toBe(true);
  });

  it("consent on record: accepted, with the date", async () => {
    state.standing = { employee: "current" };
    const json = await (await GET(req("GET"))).json();
    expect(json.accepted).toBe(true);
    expect(json.documents[0].state).toBe("current");
    expect(json.documents[0].grantedAt).toBe("2026-11-05T10:00:00.000Z");
  });
});

describe("POST /api/v1/consent", () => {
  it("records an employee's ticked purposes against the employee notice", async () => {
    state.standing = { employee: "outdated" };
    const res = await POST(req("POST", { choices: { employee: requiredOf("employee") }, shown: SHOWN_EMPLOYEE }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(state.recorded.map((r) => r.noticeKey)).toEqual(["employee"]);
    // The record is tied to the very text shown.
    expect(state.recorded[0].shownHash).toBe(appNotice("employee").sha256);
    expect(json.accepted).toBe(true);
  });

  it("refuses when a required purpose is not ticked, and records nothing", async () => {
    state.standing = { employee: "outdated" };
    const res = await POST(req("POST", { choices: { employee: [] }, shown: SHOWN_EMPLOYEE }));
    expect(res.status).toBe(400);
    expect(state.recorded).toHaveLength(0);
  });

  it("refuses an employee who leaves the route box unticked, though the published text calls it optional", async () => {
    state.standing = { employee: "outdated" };
    const publishedRequired = CURRENT_DOCUMENTS.employee.purposes.filter((p) => p.required).map((p) => p.key);
    expect(publishedRequired).not.toContain("work_route");
    const res = await POST(req("POST", { choices: { employee: publishedRequired }, shown: SHOWN_EMPLOYEE }));
    expect(res.status).toBe(400);
    expect(state.recorded).toHaveLength(0);
  });

  it("serves the route box as required, with the published text's own hash", () => {
    const notice = appNotice("employee");
    expect(notice.purposes.find((p) => p.key === "work_route")?.required).toBe(true);
    expect(notice.sha256).toBe(sha256(canonicalBody(CURRENT_DOCUMENTS.employee)));
  });

  it("an employee can't record the owner's notices", async () => {
    const res = await POST(
      req("POST", { choices: { account_holder: requiredOf("account_holder") }, shown: shownFrom([appNotice("account_holder")]) }),
    );
    expect(res.status).toBe(400);
    expect(state.recorded).toHaveLength(0);
  });
});

describe("GET /api/v1/auth/sign-up/notices", () => {
  it("sends the two owner notices in full, whose boxes the sign-up accepts", async () => {
    const json = await (await signUpNotices()).json();
    expect(json.notices.map((n: { key: string }) => n.key)).toEqual(["account_holder", "customer_terms"]);
    expect(json.notices[0].sections.length).toBeGreaterThan(0);

    // What the app sends back after the person ticks every required box.
    const consents = Object.fromEntries(
      json.notices.map((n: { key: string; purposes: Array<{ key: string; required: boolean }> }) => [
        n.key,
        n.purposes.filter((p) => p.required).map((p) => p.key),
      ]),
    );
    expect(ownerConsentChoicesFromBody({ consents }).ok).toBe(true);
    expect(ownerConsentChoicesFromBody({ consents: { account_holder: [], customer_terms: [] } }).ok).toBe(false);
  });
});

describe("consent is recorded only against the text shown", () => {
  it("an app that doesn't say what it showed is asked to update; nothing is recorded", async () => {
    state.standing = { employee: "outdated" };
    const res = await POST(req("POST", { choices: { employee: requiredOf("employee") } }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("APP_UPDATE_REQUIRED");
    expect(state.recorded).toHaveLength(0);
  });

  it("an older version shown (v4 while v5 is current): 409 NOTICE_CHANGED", async () => {
    state.standing = { employee: "outdated" };
    const shown = { employee: { ...SHOWN_EMPLOYEE.employee, version: 4 } };
    const res = await POST(req("POST", { choices: { employee: requiredOf("employee") }, shown }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("NOTICE_CHANGED");
    expect(state.recorded).toHaveLength(0);
  });

  it("same version, but the published text is not the one shown: 409 NOTICE_CHANGED", async () => {
    state.standing = { employee: "outdated" };
    state.publishedSha.employee = "e".repeat(64);
    const res = await POST(req("POST", { choices: { employee: requiredOf("employee") }, shown: SHOWN_EMPLOYEE }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("NOTICE_CHANGED");
    expect(state.recorded).toHaveLength(0);
  });

  it("an owner's agreement to both owner notices is tied to both texts", async () => {
    state.isOwner = true;
    const shown = shownFrom([appNotice("account_holder"), appNotice("customer_terms")]);
    const res = await POST(
      req("POST", {
        choices: { account_holder: requiredOf("account_holder"), customer_terms: requiredOf("customer_terms") },
        shown,
      }),
    );
    expect(res.status).toBe(200);
    expect(state.recorded.map((r) => [r.noticeKey, r.shownHash])).toEqual([
      ["account_holder", appNotice("account_holder").sha256],
      ["customer_terms", appNotice("customer_terms").sha256],
    ]);
  });
});

describe("the app shows only a complete notice (parseAppNotices)", () => {
  it("what the server sends parses, with the real version", async () => {
    state.standing = { employee: "outdated" };
    const json = await (await GET(req("GET"))).json();
    const docs = parseAppNotices(json.documents);
    expect(docs).not.toBeNull();
    expect(docs![0].version).toBe(CURRENT_DOCUMENTS.employee.version);
    expect(docs![0].sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a notice with no version is not shown — no stand-in label", () => {
    const noVersion: Partial<ReturnType<typeof appNotice>> = { ...appNotice("employee") };
    delete noVersion.version;
    expect(parseAppNotices([noVersion])).toBeNull();
    expect(parseAppNotices([{ ...appNotice("employee"), version: "v2.0 (India)" }])).toBeNull();
  });

  it("nor one with no text hash, no boxes, or no text; nor an empty list", () => {
    const n = appNotice("employee");
    expect(parseAppNotices([{ ...n, sha256: undefined }])).toBeNull();
    expect(parseAppNotices([{ ...n, purposes: [] }])).toBeNull();
    expect(parseAppNotices([{ ...n, sections: [] }])).toBeNull();
    expect(parseAppNotices([])).toBeNull();
    expect(parseAppNotices(undefined)).toBeNull();
  });

  it("one bad notice among good ones: none are shown", () => {
    const bad: Partial<ReturnType<typeof appNotice>> = { ...appNotice("customer_terms") };
    delete bad.version;
    expect(parseAppNotices([appNotice("account_holder"), bad])).toBeNull();
  });
});
