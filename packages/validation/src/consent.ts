import { z } from "zod";

/**
 * Consent notices between the server and the app.
 *
 * The server sends each notice in full (apps/web/src/lib/consent/app-notice.ts);
 * the app shows exactly that and, when the person agrees, sends back which
 * version it showed and that text's sha256 — the same hash the published copy
 * in `consent_notices` carries and every consent record points at. The server
 * records nothing against any other text (lib/consent/record.ts, NoticeChanged).
 *
 * A notice that doesn't parse — no version, no hash, no purposes — is not
 * shown at all: the app says it couldn't load the notice instead of guessing.
 */

const hex64 = z.string().regex(/^[0-9a-f]{64}$/, "Not a sha256 hash.");

export const noticeSectionSchema = z.object({
  heading: z.string(),
  paragraphs: z.array(z.string()).optional(),
  items: z.array(z.string()).optional(),
  rows: z.array(z.tuple([z.string(), z.string()])).optional(),
});

export const appNoticeSchema = z.object({
  key: z.string().min(1),
  title: z.string().min(1),
  version: z.number().int().positive(),
  /** sha256 of the published text: what a consent record will point at. */
  sha256: hex64,
  summary: z.string(),
  sections: z.array(noticeSectionSchema).min(1),
  purposes: z
    .array(z.object({ key: z.string().min(1), label: z.string().min(1), required: z.boolean() }))
    .min(1),
  /** The same notice on its own public page. */
  url: z.string().min(1),
  /** Who issues it: the employer for the employee notice, Flowacord otherwise. */
  issuedBy: z.string().optional(),
});

export type NoticeSection = z.infer<typeof noticeSectionSchema>;
export type AppNotice = z.infer<typeof appNoticeSchema>;

/**
 * The notices, or null if there are none or ANY is incomplete — a notice
 * that can't be shown in full can't be agreed to.
 */
export function parseAppNotices<T extends object = object>(raw: unknown): Array<AppNotice & T> | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  for (const item of raw) {
    if (!appNoticeSchema.safeParse(item).success) return null;
  }
  return raw as Array<AppNotice & T>;
}

/** Every required purpose ticked? */
export function allRequiredTicked(notice: Pick<AppNotice, "purposes">, ticked: readonly string[]): boolean {
  return notice.purposes.every((p) => !p.required || ticked.includes(p.key));
}

/** Which version of a notice the person was shown. */
export const shownNoticeSchema = z.object({
  version: z.number().int().positive(),
  sha256: hex64,
});
export type ShownNotice = z.infer<typeof shownNoticeSchema>;

/** `{ [noticeKey]: { version, sha256 } }`, sent with an agreement. */
export const shownNoticesSchema = z.record(z.string(), shownNoticeSchema);
export type ShownNotices = z.infer<typeof shownNoticesSchema>;

/** What the app sends back for the notices it showed. */
export function shownFrom(notices: ReadonlyArray<Pick<AppNotice, "key" | "version" | "sha256">>): ShownNotices {
  return Object.fromEntries(notices.map((n) => [n.key, { version: n.version, sha256: n.sha256 }]));
}

/** Codes the server answers an agreement with when the notice moved on. */
export const CONSENT_CODES = {
  /** The text shown is not the current published text: read it again. */
  noticeChanged: "NOTICE_CHANGED",
  /** No `shown` sent: an app build from before this check. */
  appUpdateRequired: "APP_UPDATE_REQUIRED",
} as const;
