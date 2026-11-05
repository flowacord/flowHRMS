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
 *   and the boxes it sends back are accepted by the sign-up's own check.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  isOwner: false,
  /** Notice key -> standing. */
  standing: {} as Record<string, "current" | "outdated" | "missing">,
  recorded: [] as Array<{ noticeKey: string; purposes: Array<{ key: string; granted: boolean }> }>,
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
  return {
    NoticeNotPublished,
    requestMeta: vi.fn(async () => ({ ipAddress: null, userAgent: null })),
    recordConsents: vi.fn(async (entries: typeof state.recorded) => {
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
import { CURRENT_DOCUMENTS } from "@/lib/consent/documents";
import { ownerConsentChoicesFromBody } from "@/lib/consent/owner";

const req = (method: "GET" | "POST", body?: unknown) =>
  new NextRequest("http://localhost:3000/api/v1/consent", {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer t" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const requiredOf = (key: keyof typeof CURRENT_DOCUMENTS) =>
  CURRENT_DOCUMENTS[key].purposes.filter((p) => p.required).map((p) => p.key);

beforeEach(() => {
  state.isOwner = false;
  state.standing = {};
  state.recorded = [];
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
    const res = await POST(req("POST", { choices: { employee: requiredOf("employee") } }));
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(state.recorded.map((r) => r.noticeKey)).toEqual(["employee"]);
    expect(json.accepted).toBe(true);
  });

  it("refuses when a required purpose is not ticked, and records nothing", async () => {
    state.standing = { employee: "outdated" };
    const res = await POST(req("POST", { choices: { employee: [] } }));
    expect(res.status).toBe(400);
    expect(state.recorded).toHaveLength(0);
  });

  it("an employee can't record the owner's notices", async () => {
    const res = await POST(req("POST", { choices: { account_holder: requiredOf("account_holder") } }));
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
