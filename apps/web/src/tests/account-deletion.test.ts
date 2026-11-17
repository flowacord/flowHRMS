/**
 * Account deletion — the plan, the file checks, and the file and company
 * deletions it depends on. Without a database, Supabase or Cloudinary.
 *
 * - The plan (lib/privacy/deletion-plan.ts) gives every kind of data the
 *   treatment /delete-account promises: push tokens, notifications and all
 *   route tracking (route-day summaries too) DELETED; the profile ANONYMISED;
 *   work records (field visits and their photos included) left to the EMPLOYER;
 *   consent records, data requests and audit events KEPT. It STOPs for a
 *   company's only owner and for a platform admin.
 * - A file is deleted only when it sits under its own record; anything else
 *   is CHECK (lib/privacy/file-owner.ts).
 * - Cloudinary files are deleted with their own delivery type — they are
 *   "authenticated", and asking as "upload" leaves them in place.
 * - Deleting a company keeps its audit events (detached), as promised.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  process.env.CLOUDINARY_CLOUD_NAME = "ourcloud";
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  return { destroyed: [] as Array<{ publicId: string; opts: Record<string, unknown> }>, removed: [] as string[] };
});

vi.mock("server-only", () => ({}));
vi.mock("cloudinary", () => ({
  v2: {
    config: vi.fn(),
    uploader: {
      destroy: vi.fn(async (publicId: string, opts: Record<string, unknown>) => {
        env.destroyed.push({ publicId, opts });
        return { result: "ok" };
      }),
    },
    utils: { api_sign_request: vi.fn(() => "sig"), private_download_url: vi.fn() },
    url: vi.fn(() => "https://res.cloudinary.com/ourcloud/x"),
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: () => ({
    storage: {
      from: (bucket: string) => ({
        remove: vi.fn(async (paths: string[]) => {
          env.removed.push(...paths.map((p) => `${bucket}/${p}`));
          return { data: paths.map((name) => ({ name })), error: null };
        }),
      }),
    },
  }),
}));

import { buildDeletionPlan, type PersonSnapshot, type StoredFile } from "@/lib/privacy/deletion-plan";
import { fileBelongs } from "@/lib/privacy/file-owner";
import { deleteCloudinaryAsset } from "@/lib/cloudinary/server";
import { removeStoredFile } from "@/lib/storage/remove";
import { purgeTenant } from "@/lib/platform/purge";

const T = "11111111-1111-4111-8111-111111111111";
const M = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const TASK = "44444444-4444-4444-8444-444444444444";
const cdn = (publicId: string) => `https://res.cloudinary.com/ourcloud/image/authenticated/v1/${publicId}.jpg`;

function snapshot(over: Partial<PersonSnapshot> = {}, counts: Record<string, number> = {}, files: StoredFile[] = []): PersonSnapshot {
  return {
    user: {
      id: "user-1",
      displayName: "Asha Rao",
      hasEmail: true,
      hasPhone: true,
      authUserId: "auth-1",
      status: "ACTIVE",
      isPlatformAdmin: false,
    },
    authUserExists: true,
    memberships: [
      {
        id: M,
        tenantId: T,
        tenantName: "Sunrise Traders",
        roleKey: "EMPLOYEE",
        status: "ACTIVE",
        otherActiveOwners: 1,
        profile: { photoPath: cdn(`flowhrms/${T}/profiles/${M}/me`), bloodGroup: "B+", fieldVehicleKey: "bike" },
        counts: { attendance: 20, routePoints: 800, routeSteps: 300, routeSignals: 4, routeDays: 3, fieldVisits: 2, ...counts },
        files,
      },
    ],
    personal: { pushDevices: 2, notifications: 9, signupVerifications: 1 },
    retained: { consentRecords: 3, dataRequests: 1, auditEvents: 40 },
    openDeletionRequests: 1,
    ...over,
  };
}

const treatmentOf = (plan: ReturnType<typeof buildDeletionPlan>, key: string) =>
  plan.items.filter((i) => i.key === key).map((i) => i.treatment);

describe("the deletion plan", () => {
  it("an employee: each kind of data gets the treatment the published page promises", () => {
    const plan = buildDeletionPlan(snapshot());
    expect(plan.stops).toEqual([]);
    expect(treatmentOf(plan, "pushDevices")).toEqual(["DELETE"]);
    expect(treatmentOf(plan, "notifications")).toEqual(["DELETE"]);
    expect(treatmentOf(plan, "routePoints")).toEqual(["DELETE"]);
    expect(treatmentOf(plan, "routeSteps")).toEqual(["DELETE"]);
    expect(treatmentOf(plan, "routeSignals")).toEqual(["DELETE"]);
    expect(treatmentOf(plan, "routeDays")).toEqual(["DELETE"]); // owner, 6 Nov 2026
    expect(treatmentOf(plan, "fieldVisits")).toEqual(["EMPLOYER"]);
    expect(treatmentOf(plan, "attendance")).toEqual(["EMPLOYER"]);
    expect(treatmentOf(plan, "membershipProfile")).toEqual(["ANONYMISE"]);
    expect(treatmentOf(plan, "login")).toEqual(["ANONYMISE"]);
    expect(treatmentOf(plan, "consentRecords")).toEqual(["KEEP"]);
    expect(treatmentOf(plan, "dataRequests")).toEqual(["KEEP"]);
    expect(treatmentOf(plan, "auditEvents")).toEqual(["KEEP"]);
    expect(plan.signIn).toMatchObject({ treatment: "DELETE", authUserId: "auth-1", exists: true });
    expect(plan.promises.every((p) => p.kept)).toBe(true);
  });

  it("STOPs for a company's only active owner", () => {
    const s = snapshot();
    s.memberships[0] = { ...s.memberships[0], roleKey: "OWNER", otherActiveOwners: 0 };
    expect(buildDeletionPlan(s).stops.join(" ")).toMatch(/Only active owner of "Sunrise Traders"/);
  });

  it("STOPs for a platform admin", () => {
    const s = snapshot();
    s.user.isPlatformAdmin = true;
    expect(buildDeletionPlan(s).stops.join(" ")).toMatch(/platform admin/);
  });

  it("warns when no deletion request is open, or no sign-in is linked", () => {
    const plan = buildDeletionPlan(snapshot({ openDeletionRequests: 0, user: { ...snapshot().user, authUserId: null } }));
    expect(plan.warnings.join(" ")).toMatch(/No open deletion request/);
    expect(plan.warnings.join(" ")).toMatch(/No sign-in linked/);
  });

  it("files: the profile photo is deleted; work files follow the employer; an unverified link is CHECK, never DELETE", () => {
    const plan = buildDeletionPlan(
      snapshot({}, {}, [
        { kind: "profile photo", bucket: "company-media", path: "p", recordId: M, verified: true },
        { kind: "visit photo", bucket: "company-media", path: "v", recordId: "visit-1", verified: true },
        { kind: "profile photo", bucket: "company-media", path: "x", recordId: M, verified: false },
      ]),
    );
    expect(plan.files.map((f) => [f.path, f.treatment])).toEqual([
      ["p", "DELETE"],
      ["v", "EMPLOYER"],
      ["x", "CHECK"],
    ]);
    expect(plan.warnings.join(" ")).toMatch(/1 file link\(s\) are not filed under their record/);
  });

  it("no push tokens: the notifications promise still holds", () => {
    const plan = buildDeletionPlan(snapshot({ personal: { pushDevices: 0 } }));
    expect(treatmentOf(plan, "pushDevices")).toEqual([]);
    expect(plan.promises.find((p) => /notifications/.test(p.promise))?.kept).toBe(true);
  });
});

describe("fileBelongs: a file is this record's only if it sits under it", () => {
  it.each([
    ["profile photo", cdn(`flowhrms/${T}/profiles/${M}/me`), M, true],
    ["profile photo", cdn(`flowhrms/${T}/profiles/${OTHER}/me`), M, false],
    ["profile photo", `${T}/photos/me.jpg`, M, true],
    ["document", `${T}/${M}/1793440664-id.pdf`, M, true],
    ["document", `${T}/${OTHER}/1793440664-id.pdf`, M, false],
    ["task proof", cdn(`flowhrms/${T}/task-proofs/${TASK}/p`), TASK, true],
    ["task proof", "https://res.cloudinary.com/test.jpg", TASK, false],
    ["visit photo", `${T}/visits/v1.jpg`, M, true],
    ["visit photo", cdn(`flowhrms/${T}/field-visits/${M}/v`), M, true],
    ["visit photo", "https://evil.example.com/flowhrms/x.jpg", M, false],
  ] as const)("%s %s → %s", (kind, path, owner, expected) => {
    expect(fileBelongs({ kind, path }, T, owner)).toBe(expected);
  });
});

describe("deleting stored files", () => {
  beforeEach(() => {
    env.destroyed.length = 0;
    env.removed.length = 0;
  });

  it("a Cloudinary file is destroyed as its own delivery type (authenticated), not the default upload", async () => {
    const result = await deleteCloudinaryAsset(cdn(`flowhrms/${T}/vault-documents/${M}/id`));
    expect(result).toBe("deleted");
    expect(env.destroyed).toEqual([
      {
        publicId: `flowhrms/${T}/vault-documents/${M}/id`,
        opts: { resource_type: "image", type: "authenticated", invalidate: true },
      },
    ]);
  });

  it("a link that isn't ours is not sent to Cloudinary at all", async () => {
    expect(await deleteCloudinaryAsset("https://res.cloudinary.com/othercloud/image/upload/v1/flowhrms/x.jpg")).toBe("failed");
    expect(env.destroyed).toHaveLength(0);
  });

  it("a Storage path is removed from its own bucket", async () => {
    expect(await removeStoredFile(`${T}/${M}/1-id.pdf`, "employee-documents")).toBe("deleted");
    expect(env.removed).toEqual([`employee-documents/${T}/${M}/1-id.pdf`]);
  });
});

describe("deleting a company keeps its audit events", () => {
  it("they are detached (company named in each), never deleted", async () => {
    const calls: string[] = [];
    let rawSql = "";
    const model = (name: string) =>
      new Proxy(
        {},
        {
          get: (_t, method: string) => async () => {
            calls.push(`${name}.${method}`);
            return method === "count" ? 0 : { count: 0 };
          },
        },
      );
    const tx = new Proxy(
      {},
      {
        get: (_t, prop: string) =>
          prop === "$executeRaw"
            ? async (strings: TemplateStringsArray) => {
                rawSql = strings.join("?");
                return 12;
              }
            : model(prop),
      },
    );
    const db = {
      tenant: { findUnique: async () => ({ name: "Sunrise Traders" }) },
      tenantMembership: { findMany: async () => [] },
      $transaction: async (fn: (t: unknown) => Promise<void>) => fn(tx),
    };

    const result = await purgeTenant(db as never, T);

    expect(calls).not.toContain("auditEvent.deleteMany");
    expect(rawSql).toMatch(/UPDATE audit_events/);
    expect(rawSql).toMatch(/"tenantId" = NULL/);
    expect(rawSql).toMatch(/closedCompany/);
    expect(result.auditEventsKept).toBe(12);
    // The company itself still goes.
    expect(calls).toContain("tenant.delete");
  });
});

describe("deleting a company removes only the logins left with nowhere to go", () => {
  it("never a platform admin's, Flowacord support's, or one still in another company", async () => {
    const users: Record<string, { authUserId: string | null; isPlatformAdmin: boolean; supportOfUserId: string | null }> = {
      plain: { authUserId: "auth-plain", isPlatformAdmin: false, supportOfUserId: null },
      admin: { authUserId: "auth-admin", isPlatformAdmin: true, supportOfUserId: null },
      support: { authUserId: null, isPlatformAdmin: false, supportOfUserId: "admin" },
      elsewhere: { authUserId: "auth-elsewhere", isPlatformAdmin: false, supportOfUserId: null },
      invited: { authUserId: null, isPlatformAdmin: false, supportOfUserId: null },
    };
    const deleted: string[] = [];
    const generic = new Proxy({}, { get: () => async () => ({ count: 0 }) });
    const tx = new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          if (prop === "$executeRaw") return async () => 0;
          if (prop === "tenantMembership") {
            return new Proxy(
              {},
              {
                get: (_m, method: string) =>
                  method === "count"
                    ? async ({ where }: { where: { userId: string } }) => (where.userId === "elsewhere" ? 1 : 0)
                    : async () => ({ count: 0 }),
              },
            );
          }
          if (prop === "user") {
            return {
              findUnique: async ({ where }: { where: { id: string } }) => users[where.id] ?? null,
              delete: async ({ where }: { where: { id: string } }) => {
                deleted.push(where.id);
              },
            };
          }
          return generic;
        },
      },
    );
    const db = {
      tenant: { findUnique: async () => ({ name: "Sunrise Traders" }) },
      tenantMembership: {
        findMany: async () => Object.keys(users).map((userId, i) => ({ id: `m${i}`, userId })),
      },
      $transaction: async (fn: (t: unknown) => Promise<void>) => fn(tx),
    };

    const result = await purgeTenant(db as never, T);

    expect(deleted.sort()).toEqual(["invited", "plain"]);
    expect(result.orphanedUsersRemoved).toBe(2);
    // Only real sign-ins are handed back for Supabase Auth.
    expect(result.removedAuthUserIds).toEqual(["auth-plain"]);
  });
});
