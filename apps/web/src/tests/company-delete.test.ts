/**
 * Deleting a company from the platform (owner request, 17 Nov 2026) —
 * without a database, Supabase or Cloudinary.
 *
 * - It needs the code emailed to Flowacord, like suspending; Flowacord's
 *   own workspace is never deleted from the screen.
 * - The rows go first, in one transaction; if that fails nothing else runs.
 * - Then the sign-ins of people left in no company — never a platform
 *   admin's or Flowacord support's — then the company's files: the ones
 *   its records point at, and whatever is left in its own folders. A file
 *   outside the company (another company's, another site's) is never touched.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.CLOUDINARY_CLOUD_NAME = "ourcloud";
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
});

vi.mock("server-only", () => ({}));
vi.mock("cloudinary", () => ({
  v2: {
    config: vi.fn(),
    uploader: { destroy: vi.fn() },
    api: { resources: vi.fn() },
    utils: { api_sign_request: vi.fn(() => "sig"), private_download_url: vi.fn() },
    url: vi.fn(() => "https://res.cloudinary.com/ourcloud/x"),
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdmin: () => null }));
vi.mock("@/lib/db", () => ({ getDb: () => null }));

const purge = vi.hoisted(() => ({
  calls: [] as string[],
  fail: false,
  result: { memberships: 3, orphanedUsersRemoved: 2, removedAuthUserIds: ["auth-1", "auth-2"], auditEventsKept: 7 },
}));
vi.mock("@/lib/platform/purge", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/platform/purge")>();
  return {
    ...real,
    purgeTenant: vi.fn(async () => {
      purge.calls.push("purge");
      if (purge.fail) throw new Error("timeout");
      return purge.result;
    }),
  };
});

import { lockoutPrecondition, LOCKOUT_WORDS } from "@/lib/platform/lockout-policy";
import {
  companyFileToListed,
  deleteCompanyEverywhere,
  type DeleteCompanyDeps,
} from "@/lib/platform/delete-company";
import type { CloudinaryAdmin, StorageAdmin } from "@/lib/storage/orphan-sweep";

const T = "11111111-1111-4111-8111-111111111111";
const M = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const TASK = "44444444-4444-4444-8444-444444444444";
const STRANGER = "55555555-5555-4555-8555-555555555555";
const cdn = (publicId: string) => `https://res.cloudinary.com/ourcloud/image/authenticated/v1/${publicId}.jpg`;

describe("the code and the guard", () => {
  const company = { status: "ACTIVE", plan: "TRIAL", trialEndsAt: null };

  it("deletes an active or a suspended customer company", () => {
    expect(lockoutPrecondition("DELETE", company, new Date())).toBeNull();
    expect(lockoutPrecondition("DELETE", { ...company, status: "SUSPENDED" }, new Date())).toBeNull();
    expect(lockoutPrecondition("DELETE", { ...company, plan: "PAID" }, new Date())).toBeNull();
  });

  it("never deletes Flowacord's own workspace", () => {
    expect(lockoutPrecondition("DELETE", { ...company, plan: "INTERNAL" }, new Date())).toMatch(/internal Flowacord workspace/);
  });

  it("the email says it is permanent", () => {
    expect(LOCKOUT_WORDS.DELETE.doing).toBe("permanently delete");
    expect(LOCKOUT_WORDS.DELETE.consequence).toMatch(/cannot be undone/);
  });
});

describe("which stored files are the company's", () => {
  const owners = new Set([T, M, TASK]);

  it("its Storage folder, in the right bucket", () => {
    expect(companyFileToListed({ path: `${T}/photos/a.jpg`, bucket: "company-media" }, T, owners)).toEqual({
      store: "storage",
      bucket: "company-media",
      id: `${T}/photos/a.jpg`,
      createdAt: null,
    });
    expect(companyFileToListed({ path: `${OTHER}/photos/a.jpg`, bucket: "company-media" }, T, owners)).toBeNull();
    expect(companyFileToListed({ path: `${T}/../${OTHER}/x.jpg`, bucket: "company-media" }, T, owners)).toBeNull();
  });

  it("its Cloudinary folder, and older uploads filed under its own records", () => {
    expect(companyFileToListed({ path: cdn(`flowhrms/${T}/profiles/${M}/p`), bucket: "company-media" }, T, owners)?.id).toBe(
      `flowhrms/${T}/profiles/${M}/p`,
    );
    expect(companyFileToListed({ path: cdn(`flowhrms/profiles/${M}/p`), bucket: "company-media" }, T, owners)?.id).toBe(
      `flowhrms/profiles/${M}/p`,
    );
    // Another company's, or an older upload of someone else's.
    expect(companyFileToListed({ path: cdn(`flowhrms/${OTHER}/profiles/${M}/p`), bucket: "x" }, T, owners)).toBeNull();
    expect(companyFileToListed({ path: cdn(`flowhrms/profiles/${STRANGER}/p`), bucket: "x" }, T, owners)).toBeNull();
  });

  it("never another site, another Cloudinary account, or a seed placeholder", () => {
    expect(companyFileToListed({ path: "https://res.cloudinary.com/test.jpg", bucket: "x" }, T, owners)).toBeNull();
    expect(
      companyFileToListed({ path: `https://res.cloudinary.com/theircloud/image/upload/v1/flowhrms/${T}/profiles/${M}/p.jpg`, bucket: "x" }, T, owners),
    ).toBeNull();
    expect(companyFileToListed({ path: `https://example.com/${T}/photos/a.jpg`, bucket: "x" }, T, owners)).toBeNull();
  });
});

// ------------------------------------------------------------ the whole run

let log: string[];
let destroyed: string[];
let removed: string[];

function fakeDb(exists = true) {
  const read = (name: string, rows: unknown) => async () => {
    log.push(`read ${name}`);
    return rows;
  };
  return {
    tenant: {
      findUnique: vi.fn(async (args: { select: Record<string, boolean> }) => {
        if (!exists) return null;
        if (args.select.logoPath) {
          log.push("read tenant");
          return { logoPath: `${T}/logo/l.png`, splashPath: null, idCardBackgroundPath: "https://res.cloudinary.com/test.jpg" };
        }
        return { id: T };
      }),
    },
    tenantMembership: { findMany: read("memberships", [{ id: M, photoPath: cdn(`flowhrms/profiles/${M}/p`) }]) },
    employeeDocument: { findMany: read("documents", [{ path: `${T}/${M}/1-id.pdf` }]) },
    expenseReceipt: { findMany: read("receipts", []) },
    proofFile: { findMany: read("proofs", [{ path: `${OTHER}/${TASK}/x.jpg`, proof: { taskId: TASK } }]) },
    fieldVisit: { findMany: read("visits", []) },
  };
}

const storage: StorageAdmin = {
  storage: {
    from: (bucket: string) => ({
      list: async (prefix: string) => {
        // company-media/<T>/ holds the logo (also referenced) and a stray photo.
        if (bucket === "company-media" && prefix === T) {
          return { data: [{ name: "logo", id: null }, { name: "photos", id: null }], error: null };
        }
        if (bucket === "company-media" && prefix === `${T}/logo`) return { data: [{ name: "l.png", id: "1" }], error: null };
        if (bucket === "company-media" && prefix === `${T}/photos`) return { data: [{ name: "old.jpg", id: "2" }], error: null };
        return { data: [], error: null };
      },
      remove: async (paths: string[]) => {
        removed.push(...paths.map((p) => `${bucket}/${p}`));
        return { data: paths.map((name) => ({ name })), error: null };
      },
    }),
  },
};

const cld: CloudinaryAdmin = {
  api: {
    resources: async (opts: Record<string, unknown>) => {
      log.push(`cloudinary list ${String(opts.prefix)}`);
      if (opts.resource_type === "raw" && opts.type === "authenticated") {
        return { resources: [{ public_id: `flowhrms/${T}/vault-documents/${M}/c.pdf`, resource_type: "raw", type: "authenticated" }] };
      }
      return { resources: [] };
    },
  },
  uploader: {
    destroy: async (publicId: string) => {
      destroyed.push(publicId);
      return { result: "ok" };
    },
  },
};

function deps(over: Partial<DeleteCompanyDeps> = {}): DeleteCompanyDeps & { signIns: string[] } {
  const signIns: string[] = [];
  return {
    db: fakeDb() as never,
    cloudinary: cld,
    storage,
    deleteSignIn: async (id) => {
      signIns.push(id);
      return id === "auth-2" ? "failed" : "deleted";
    },
    signIns,
    ...over,
  };
}

beforeEach(() => {
  log = [];
  destroyed = [];
  removed = [];
  purge.calls = [];
  purge.fail = false;
});

describe("deleteCompanyEverywhere", () => {
  it("notes the files, deletes the rows, then the sign-ins and the files", async () => {
    const d = deps();
    const report = await deleteCompanyEverywhere(d, T);

    // Files were read from the records before the rows went.
    expect(log.indexOf("read memberships")).toBeGreaterThanOrEqual(0);
    expect(purge.calls).toEqual(["purge"]);

    expect(d.signIns).toEqual(["auth-1", "auth-2"]);
    expect(report.signIns).toEqual({ deleted: 1, alreadyGone: 0, failed: ["auth-2"] });

    // Referenced files, and the company's folders — each once.
    expect(removed.sort()).toEqual(
      [`company-media/${T}/logo/l.png`, `company-media/${T}/photos/old.jpg`, `employee-documents/${T}/${M}/1-id.pdf`].sort(),
    );
    expect(destroyed.sort()).toEqual([`flowhrms/profiles/${M}/p`, `flowhrms/${T}/vault-documents/${M}/c.pdf`].sort());
    expect(log).toContain(`cloudinary list flowhrms/${T}/`);

    // The seed placeholder and the other company's path were left alone.
    expect(report.files.notOurs).toBe(2);
    expect(removed.some((p) => p.includes(OTHER))).toBe(false);
    expect(report.files.deleted).toBe(5);
    expect(report.files.failed).toBe(0);
    expect(report).toMatchObject({ memberships: 3, usersRemoved: 2, auditEventsKept: 7 });
  });

  it("changes nothing else when the rows can't be deleted", async () => {
    purge.fail = true;
    const d = deps();
    await expect(deleteCompanyEverywhere(d, T)).rejects.toThrow("timeout");
    expect(d.signIns).toEqual([]);
    expect(removed).toEqual([]);
    expect(destroyed).toEqual([]);
  });

  it("refuses a company that no longer exists", async () => {
    await expect(deleteCompanyEverywhere(deps({ db: fakeDb(false) as never }), T)).rejects.toThrow("COMPANY_NOT_FOUND");
    expect(purge.calls).toEqual([]);
  });

  it("says what it couldn't reach when a store isn't configured", async () => {
    const report = await deleteCompanyEverywhere(deps({ cloudinary: null, storage: null, deleteSignIn: null }), T);
    expect(report.signIns.failed).toEqual(["auth-1", "auth-2"]);
    expect(report.files.notes.join(" ")).toMatch(/Storage isn't configured/);
    expect(report.files.notes.join(" ")).toMatch(/Cloudinary isn't configured/);
    expect(removed).toEqual([]);
  });
});
