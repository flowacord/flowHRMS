/**
 * The orphaned-file sweep (lib/storage/orphan-plan.ts, orphan-sweep.ts,
 * orphans.ts, POST /api/cron/orphan-files) — without a database, Supabase
 * or Cloudinary.
 *
 * - A file is an orphan only when it is in our own folders, nothing in the
 *   database points at it, and it is older than the grace period.
 * - Anything outside flowhrms/ or a bucket's expected layout is never a
 *   candidate.
 * - The sweep refuses to delete when the picture looks like a bug: no
 *   references, references matching nothing, too many orphans. Deletions
 *   per run are capped.
 * - A dry run (the default) deletes nothing; delete mode removes each
 *   orphan from its own store, telling Cloudinary the file's own delivery
 *   type, and writes one platform audit event.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const DAY = 24 * 60 * 60 * 1000;
const T = "11111111-1111-4111-8111-111111111111";
const M = "22222222-2222-4222-8222-222222222222";
const K = "44444444-4444-4444-8444-444444444444";
const D = "55555555-5555-4555-8555-555555555555";

const env = vi.hoisted(() => {
  process.env.CLOUDINARY_CLOUD_NAME = "ourcloud";
  process.env.CLOUDINARY_API_KEY = "test-key";
  process.env.CLOUDINARY_API_SECRET = "test-secret";
  return {
    destroyed: [] as Array<{ publicId: string; opts: Record<string, unknown> }>,
    removed: [] as string[],
    audits: [] as Array<{ tenantId: string | null; input: Record<string, unknown> }>,
    cloud: [] as Array<{ public_id: string; resource_type: string; type: string; created_at: string }>,
    buckets: {} as Record<string, Array<{ path: string; created_at: string }>>,
    db: {} as Record<string, unknown[]>,
    dbFails: false,
  };
});

vi.mock("server-only", () => ({}));
vi.mock("cloudinary", () => ({
  v2: {
    config: vi.fn(),
    api: {
      resources: vi.fn(async (opts: { resource_type: string; type: string }) => ({
        resources: env.cloud.filter((r) => r.resource_type === opts.resource_type && r.type === opts.type),
      })),
      ping: vi.fn(async () => ({})),
    },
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
        // One folder level at a time, as Supabase answers: folders have no id.
        list: vi.fn(async (prefix: string, opts: { limit: number; offset: number }) => {
          const base = prefix ? `${prefix}/` : "";
          const seen = new Map<string, { name: string; id: string | null; created_at: string | null }>();
          for (const o of env.buckets[bucket] ?? []) {
            if (!o.path.startsWith(base)) continue;
            const rest = o.path.slice(base.length).split("/");
            if (rest.length === 1) seen.set(rest[0], { name: rest[0], id: `id-${o.path}`, created_at: o.created_at });
            else if (!seen.has(rest[0])) seen.set(rest[0], { name: rest[0], id: null, created_at: null });
          }
          return { data: [...seen.values()].slice(opts.offset, opts.offset + opts.limit), error: null };
        }),
        remove: vi.fn(async (paths: string[]) => {
          env.removed.push(...paths.map((p) => `${bucket}/${p}`));
          return { data: paths.map((name) => ({ name })), error: null };
        }),
      }),
    },
  }),
}));
vi.mock("@/lib/db", () => {
  const model = (key: string) => ({
    findMany: vi.fn(async () => {
      if (env.dbFails) throw new Error("connection refused postgresql://user:pw@host/db");
      return env.db[key] ?? [];
    }),
  });
  const db = {
    tenant: model("tenant"),
    tenantMembership: model("tenantMembership"),
    employeeDocument: model("employeeDocument"),
    expenseReceipt: model("expenseReceipt"),
    proofFile: model("proofFile"),
    fieldVisit: model("fieldVisit"),
  };
  return { getDb: () => db };
});
vi.mock("@/lib/audit", () => ({
  recordSystemAuditEvent: vi.fn(async (tenantId: string | null, input: Record<string, unknown>) => {
    env.audits.push({ tenantId, input });
  }),
}));

import {
  cloudinaryIdsFromLink,
  cloudinaryLayoutOk,
  collectReferences,
  planOrphanSweep,
  storageLayoutOk,
  type ListedFile,
} from "@/lib/storage/orphan-plan";
import { runOrphanSweep } from "@/lib/storage/orphan-sweep";
import { runOrphanFileSweep } from "@/lib/storage/orphans";
import { POST } from "@/app/api/cron/orphan-files/route";

const NOW = new Date("2026-11-06T04:00:00Z");
const ago = (days: number, from = NOW) => new Date(from.getTime() - days * DAY).toISOString();
const link = (resourceType: string, type: string, publicId: string, ext = "jpg") =>
  `https://res.cloudinary.com/ourcloud/${resourceType}/${type}/s--AbCd1234--/v1712345678/${publicId}${ext ? `.${ext}` : ""}`;

const cld = (id: string, createdAt: string, deliveryType: ListedFile["deliveryType"] = "authenticated", resourceType: ListedFile["resourceType"] = "image"): ListedFile =>
  ({ store: "cloudinary", id, createdAt, deliveryType, resourceType });
const sto = (bucket: string, id: string, createdAt: string): ListedFile => ({ store: "storage", bucket, id, createdAt });

/** Plenty of referenced files, so a few orphans stay well under the 50% guard. */
function referencedSet(n = 6) {
  const files: ListedFile[] = [];
  const values: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = `flowhrms/${T}/profiles/${M}/kept${i}`;
    files.push(cld(id, ago(60)));
    values.push(link("image", "authenticated", id));
  }
  return { files, values };
}

describe("the orphan plan", () => {
  it("keeps every referenced file — Cloudinary by public id from any link form, Storage by path", () => {
    const { files, values } = referencedSet();
    const doc = `flowhrms/${T}/vault-documents/${M}/id-card.pdf`;
    const path = `${T}/${M}/1730000000000-id.pdf`;
    files.push(cld(doc, ago(60), "authenticated", "raw"), sto("employee-documents", path, ago(60)));
    const refs = collectReferences([...values, link("raw", "authenticated", doc, ""), path, null, ""]);
    const plan = planOrphanSweep(files, refs, { now: NOW });
    expect(plan.abort).toBeNull();
    expect(plan.counts.referenced).toBe(files.length);
    expect(plan.orphans).toEqual([]);
  });

  it("reads public ids from signed, versioned, transformed and extension-bearing links", () => {
    expect(cloudinaryIdsFromLink(link("image", "authenticated", `flowhrms/${T}/profiles/${M}/me`))).toContain(
      `flowhrms/${T}/profiles/${M}/me`,
    );
    expect(cloudinaryIdsFromLink(`https://res.cloudinary.com/ourcloud/raw/authenticated/v1/flowhrms/${T}/vault-documents/${M}/a.pdf`))
      .toContain(`flowhrms/${T}/vault-documents/${M}/a.pdf`);
    expect(cloudinaryIdsFromLink(`https://res.cloudinary.com/ourcloud/image/upload/c_fill,w_100/flowhrms/x/y/z.png`))
      .toContain("flowhrms/x/y/z");
    expect(cloudinaryIdsFromLink("https://example.com/flowhrms/a/b")).toEqual([]);
    expect(cloudinaryIdsFromLink("not a link")).toEqual([]);
  });

  it("keeps unreferenced files inside the grace period, and files of unknown age", () => {
    const { files, values } = referencedSet();
    files.push(
      cld(`flowhrms/${T}/profiles/${M}/fresh`, ago(2)),
      sto("company-media", `${T}/photos/1-new.jpg`, ago(6.9)),
      { ...cld(`flowhrms/${T}/profiles/${M}/undated`, ""), createdAt: null },
      cld(`flowhrms/${T}/profiles/${M}/stale`, ago(8)),
    );
    const plan = planOrphanSweep(files, collectReferences(values), { now: NOW });
    expect(plan.counts.tooNew).toBe(3);
    expect(plan.orphans.map((o) => o.id)).toEqual([`flowhrms/${T}/profiles/${M}/stale`]);
  });

  it("never makes a candidate of anything outside our folders or a bucket's layout", () => {
    const { files, values } = referencedSet(20);
    const outside: ListedFile[] = [
      cld("samples/dog", ago(400)),
      cld("flowhrms/misc/thing", ago(400)),
      cld(`flowhrms/${T}/not-a-folder/${M}/x`, ago(400)),
      cld(`flowhrms/${T}/profiles/../../etc`, ago(400)),
      cld(`flowhrms/${T}/profiles`, ago(400)),
      sto("company-media", `${T}/.emptyFolderPlaceholder`, ago(400)),
      sto("company-media", `${T}/secret/x.jpg`, ago(400)),
      sto("company-media", `not-a-uuid/logo/x.png`, ago(400)),
      sto("employee-documents", `${T}/${M}/sub/x.pdf`, ago(400)),
      sto("expense-receipts", `${T}/${M}/x.jpg`, ago(400)),
      sto("backups", `${T}/${M}/x.pdf`, ago(400)),
      { store: "storage", id: `${T}/${M}/x.pdf`, createdAt: ago(400) },
    ];
    const plan = planOrphanSweep([...files, ...outside], collectReferences(values), { now: NOW });
    expect(plan.counts.outsideLayout).toBe(outside.length);
    expect(plan.orphans).toEqual([]);

    // The layouts we do write.
    expect(cloudinaryLayoutOk(`flowhrms/${T}/branding/company/logo`)).toBe(true);
    expect(cloudinaryLayoutOk(`flowhrms/task-proofs/${K}/old-phone-upload`)).toBe(true);
    expect(storageLayoutOk("expense-receipts", `${T}/${M}/${D}/1-r.jpg`)).toBe(true);
    expect(storageLayoutOk("task-proof", `${T}/${K}/1-p.jpg`)).toBe(true);
  });

  it("refuses to delete when the database gave no references at all", () => {
    const files = [cld(`flowhrms/${T}/profiles/${M}/a`, ago(30))];
    const plan = planOrphanSweep(files, collectReferences([]), { now: NOW });
    expect(plan.abort).toMatch(/no file references/);
    expect(plan.toDelete).toEqual([]);
  });

  it("refuses when references exist but match none of the files (a matching bug)", () => {
    const files = [cld(`flowhrms/${T}/profiles/${M}/a`, ago(30)), cld(`flowhrms/${T}/profiles/${M}/b`, ago(30))];
    const plan = planOrphanSweep(files, collectReferences([`${T}/logo/1-x.png`]), { now: NOW });
    expect(plan.abort).toMatch(/matched any/);
    expect(plan.toDelete).toEqual([]);
  });

  it("refuses when more than half the files look orphaned — and per store from 20 files", () => {
    const { files, values } = referencedSet(4);
    for (let i = 0; i < 5; i++) files.push(cld(`flowhrms/${T}/profiles/${M}/gone${i}`, ago(30)));
    const plan = planOrphanSweep(files, collectReferences(values), { now: NOW });
    expect(plan.abort).toMatch(/more than 50%/);
    expect(plan.orphans).toHaveLength(5); // still reported, for review
    expect(plan.toDelete).toEqual([]);

    // Overall fine (lots of Cloudinary files kept), but one bucket is all orphans.
    const many = referencedSet(60);
    for (let i = 0; i < 25; i++) many.files.push(sto("task-proof", `${T}/${K}/${i}-p.jpg`, ago(30)));
    const perStore = planOrphanSweep(many.files, collectReferences(many.values), { now: NOW });
    expect(perStore.abort).toMatch(/storage:task-proof/);
    expect(perStore.toDelete).toEqual([]);
  });

  it("caps deletions per run, oldest first", () => {
    const { files, values } = referencedSet(10);
    files.push(
      cld(`flowhrms/${T}/profiles/${M}/o1`, ago(10)),
      cld(`flowhrms/${T}/profiles/${M}/o2`, ago(90)),
      cld(`flowhrms/${T}/profiles/${M}/o3`, ago(30)),
    );
    const plan = planOrphanSweep(files, collectReferences(values), { now: NOW, maxDeletes: 2 });
    expect(plan.abort).toBeNull();
    expect(plan.toDelete.map((f) => f.id.split("/").pop())).toEqual(["o2", "o3"]);
    expect(plan.counts.overCap).toBe(1);
  });
});

describe("the sweep run", () => {
  it("delete mode reads the references again and keeps a file referenced meanwhile", async () => {
    const { files, values } = referencedSet(6);
    const late = cld(`flowhrms/${T}/profiles/${M}/late`, ago(30));
    const gone = cld(`flowhrms/${T}/profiles/${M}/gone`, ago(30));
    let reads = 0;
    const deleted: string[] = [];
    const report = await runOrphanSweep(
      {
        listFiles: async () => ({ files: [...files, late, gone], complete: true, notes: [] }),
        readReferences: async () =>
          collectReferences(++reads === 1 ? values : [...values, link("image", "authenticated", late.id)]),
        deleteFile: async (f) => {
          deleted.push(f.id);
          return "deleted";
        },
        now: () => NOW,
      },
      { deleteMode: true },
    );
    expect(deleted).toEqual([gone.id]);
    expect(report.deletion).toMatchObject({ deleted: 1, nowReferenced: 1 });
  });

  it("stops deleting after repeated failures", async () => {
    const { files, values } = referencedSet(40);
    for (let i = 0; i < 15; i++) files.push(cld(`flowhrms/${T}/profiles/${M}/bad${i}`, ago(30)));
    const deleteFile = vi.fn(async () => "failed" as const);
    const report = await runOrphanSweep(
      { listFiles: async () => ({ files, complete: true, notes: [] }), readReferences: async () => collectReferences(values), deleteFile, now: () => NOW },
      { deleteMode: true },
    );
    expect(deleteFile).toHaveBeenCalledTimes(10);
    expect(report.deletion).toMatchObject({ failed: 10, stoppedEarly: true });
  });
});

describe("the scheduled job (server wiring)", () => {
  const realNow = new Date();
  const old = ago(30, realNow);
  const young = ago(1, realNow);

  beforeEach(() => {
    env.destroyed.length = 0;
    env.removed.length = 0;
    env.audits.length = 0;
    env.dbFails = false;
    delete process.env.ORPHAN_CLEANUP_DELETE;
    env.cloud = [
      { public_id: `flowhrms/${T}/profiles/${M}/photo1`, resource_type: "image", type: "authenticated", created_at: old },
      { public_id: `flowhrms/${T}/field-visits/${M}/visit1`, resource_type: "image", type: "authenticated", created_at: old },
      { public_id: `flowhrms/${T}/profiles/${M}/stale`, resource_type: "image", type: "authenticated", created_at: old },
      { public_id: `flowhrms/${T}/profiles/${M}/fresh`, resource_type: "image", type: "authenticated", created_at: young },
      { public_id: `flowhrms/${T}/vault-documents/${M}/doc1.pdf`, resource_type: "raw", type: "authenticated", created_at: old },
      { public_id: `flowhrms/${T}/vault-documents/${M}/olddoc.pdf`, resource_type: "raw", type: "authenticated", created_at: old },
      { public_id: `flowhrms/task-proofs/${K}/legacy`, resource_type: "image", type: "upload", created_at: old },
      { public_id: "flowhrms/misc/thing", resource_type: "image", type: "upload", created_at: old },
      { public_id: "samples/dog", resource_type: "image", type: "upload", created_at: old },
    ];
    env.buckets = {
      "company-media": [
        { path: `${T}/logo/1-logo.png`, created_at: old },
        { path: `${T}/visits/2-v.jpg`, created_at: old },
        { path: `${T}/.emptyFolderPlaceholder`, created_at: old },
      ],
      "employee-documents": [
        { path: `${T}/${M}/3-id.pdf`, created_at: old },
        { path: `${T}/${M}/4-old.pdf`, created_at: old },
      ],
      "expense-receipts": [{ path: `${T}/${M}/${D}/5-r.jpg`, created_at: old }],
      "task-proof": [{ path: `${T}/${K}/6-p.jpg`, created_at: old }],
    };
    env.db = {
      tenant: [{ id: T, logoPath: `${T}/logo/1-logo.png`, splashPath: null, idCardBackgroundPath: null }],
      tenantMembership: [{ id: M, photoPath: link("image", "authenticated", `flowhrms/${T}/profiles/${M}/photo1`) }],
      employeeDocument: [
        { id: "d1", path: `${T}/${M}/3-id.pdf` },
        { id: "d2", path: link("raw", "authenticated", `flowhrms/${T}/vault-documents/${M}/doc1.pdf`, "") },
      ],
      expenseReceipt: [{ id: "r1", path: `${T}/${M}/${D}/5-r.jpg` }],
      proofFile: [{ id: "p1", path: `${T}/${K}/6-p.jpg` }],
      fieldVisit: [{ id: "v1", photoPath: link("image", "authenticated", `flowhrms/${T}/field-visits/${M}/visit1`) }],
    };
  });

  it("is a dry run by default: lists the orphans, deletes nothing, writes no audit event", async () => {
    const report = await runOrphanFileSweep();
    expect(report.mode).toBe("dry-run");
    expect(report.aborted).toBeNull();
    expect(report.orphans.map((o) => o.id).sort()).toEqual(
      [
        `flowhrms/${T}/profiles/${M}/stale`,
        `flowhrms/${T}/vault-documents/${M}/olddoc.pdf`,
        `flowhrms/task-proofs/${K}/legacy`,
        `${T}/visits/2-v.jpg`,
        `${T}/${M}/4-old.pdf`,
      ].sort(),
    );
    expect(report.counts).toMatchObject({ referenced: 7, tooNew: 1, orphans: 5 });
    expect(env.destroyed).toEqual([]);
    expect(env.removed).toEqual([]);
    expect(env.audits).toEqual([]);
  });

  it("anything but exactly ORPHAN_CLEANUP_DELETE=on stays a dry run", async () => {
    process.env.ORPHAN_CLEANUP_DELETE = "true";
    expect((await runOrphanFileSweep()).mode).toBe("dry-run");
    expect(env.destroyed).toEqual([]);
    expect(env.removed).toEqual([]);
  });

  it("delete mode removes each orphan from its own store, with the file's own delivery type, and audits", async () => {
    process.env.ORPHAN_CLEANUP_DELETE = "on";
    const report = await runOrphanFileSweep();
    expect(report.mode).toBe("delete");
    expect(report.deletion).toMatchObject({ deleted: 5, failed: 0 });
    const byId = Object.fromEntries(env.destroyed.map((d) => [d.publicId, d.opts]));
    expect(Object.keys(byId).sort()).toEqual(
      [`flowhrms/${T}/profiles/${M}/stale`, `flowhrms/${T}/vault-documents/${M}/olddoc.pdf`, `flowhrms/task-proofs/${K}/legacy`].sort(),
    );
    expect(byId[`flowhrms/${T}/profiles/${M}/stale`]).toMatchObject({ resource_type: "image", type: "authenticated" });
    expect(byId[`flowhrms/${T}/vault-documents/${M}/olddoc.pdf`]).toMatchObject({ resource_type: "raw", type: "authenticated" });
    expect(byId[`flowhrms/task-proofs/${K}/legacy`]).toMatchObject({ resource_type: "image", type: "upload" });
    expect(env.removed.sort()).toEqual([`company-media/${T}/visits/2-v.jpg`, `employee-documents/${T}/${M}/4-old.pdf`].sort());
    // Never the referenced, the young, or anything outside our folders.
    expect(env.destroyed.map((d) => d.publicId)).not.toContain("flowhrms/misc/thing");
    expect(env.destroyed.map((d) => d.publicId)).not.toContain("samples/dog");
    expect(env.audits).toHaveLength(1);
    expect(env.audits[0].tenantId).toBeNull();
    expect(env.audits[0].input).toMatchObject({
      action: "storage.orphan_files_swept",
      metadata: expect.objectContaining({ mode: "delete", deleted: 5, failed: 0 }),
    });
  });

  it("deletes nothing when the database read fails, and leaks no connection string", async () => {
    process.env.ORPHAN_CLEANUP_DELETE = "on";
    env.dbFails = true;
    const report = await runOrphanFileSweep();
    expect(report.aborted).toMatch(/Reading the database's file references failed/);
    expect(report.aborted).not.toMatch(/pw@host/);
    expect(env.destroyed).toEqual([]);
    expect(env.removed).toEqual([]);
  });

  it("the route refuses without the cron credential", async () => {
    delete process.env.CRON_SECRET;
    const off = await POST(new Request("http://x/api/cron/orphan-files", { method: "POST" }));
    expect(off.status).toBe(503);
    process.env.CRON_SECRET = "a".repeat(64);
    const wrong = await POST(
      new Request("http://x/api/cron/orphan-files", { method: "POST", headers: { authorization: "Bearer nope" } }),
    );
    expect(wrong.status).toBe(401);
    const ok = await POST(
      new Request("http://x/api/cron/orphan-files", { method: "POST", headers: { authorization: `Bearer ${"a".repeat(64)}` } }),
    );
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body).toMatchObject({ ok: true, mode: "dry-run" });
    expect(env.destroyed).toEqual([]);
    delete process.env.CRON_SECRET;
  });
});
