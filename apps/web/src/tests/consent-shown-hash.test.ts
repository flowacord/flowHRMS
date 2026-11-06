/**
 * appendConsents (lib/consent/record.ts) writes a consent record only
 * against the text the person was shown — the real function, on a stand-in
 * transaction.
 *
 * - shown hash = the published text: the record is written, and its
 *   noticeHash/noticeVersion are that text's;
 * - shown hash ≠ the published text: NoticeChanged, and nothing is written;
 * - no shown hash (the web's own forms, which render the same build's text):
 *   written as before.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/db", () => ({ getDb: () => ({}) }));

import { NoticeChanged, appendConsents, type ConsentEntry } from "@/lib/consent/record";
import { CURRENT_DOCUMENTS, canonicalBody } from "@/lib/consent/documents";
import { sha256 } from "@/lib/consent/chain";
import { appNotice } from "@/lib/consent/app-notice";

const created: Array<{ noticeKey: string; noticeVersion: number; noticeHash: string }> = [];

/** The published copies are exactly this build's texts, as publish-notices guarantees. */
const tx = {
  $queryRaw: vi.fn(async () => []),
  consentRecord: {
    findFirst: vi.fn(async () => null),
    create: vi.fn(async ({ data }: { data: { noticeKey: string; noticeVersion: number; noticeHash: string } }) => {
      created.push({ noticeKey: data.noticeKey, noticeVersion: data.noticeVersion, noticeHash: data.noticeHash });
      return { id: `rec-${created.length}` };
    }),
  },
  consentNotice: {
    findUnique: vi.fn(async ({ where }: { where: { key_version_language: { key: keyof typeof CURRENT_DOCUMENTS } } }) => {
      const doc = CURRENT_DOCUMENTS[where.key_version_language.key];
      return {
        id: `notice-${doc.key}`,
        key: doc.key,
        version: doc.version,
        language: doc.language,
        status: "PUBLISHED",
        sha256: sha256(canonicalBody(doc)),
      };
    }),
  },
};

const entry = (shownHash?: string): ConsentEntry => ({
  noticeKey: "employee",
  subject: "EMPLOYEE",
  action: "GRANTED",
  purposes: [],
  userId: "user-1",
  email: "person@example.com",
  tenantId: "tenant-1",
  tenantName: "Sunrise Traders",
  method: "checkbox+submit:mobile/consent",
  ipAddress: null,
  userAgent: null,
  shownHash,
});

beforeEach(() => {
  created.length = 0;
});

describe("appendConsents and the text shown", () => {
  it("shown = published: written, pointing at that exact text and version", async () => {
    const shown = appNotice("employee");
    await appendConsents(tx as never, [entry(shown.sha256)]);
    expect(created).toEqual([{ noticeKey: "employee", noticeVersion: shown.version, noticeHash: shown.sha256 }]);
  });

  it("shown ≠ published: NoticeChanged, nothing written", async () => {
    await expect(appendConsents(tx as never, [entry("0".repeat(64))])).rejects.toBeInstanceOf(NoticeChanged);
    expect(created).toHaveLength(0);
  });

  it("no shown hash (the web's forms render the same build's text): written as before", async () => {
    await appendConsents(tx as never, [entry()]);
    expect(created).toHaveLength(1);
  });
});
