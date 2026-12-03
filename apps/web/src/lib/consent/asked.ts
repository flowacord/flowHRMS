import type { ConsentDocument, DocumentKey, Purpose } from "./documents";

/**
 * Boxes a notice's published text marks optional that FlowHRMS asks for as
 * REQUIRED (owner, 3 Dec 2026).
 *
 * Route tracking runs for everyone except owners wherever a company has
 * Field visits and its location check on (lib/route/switch.ts), so the
 * employee notice's `work_route` box is required at sign-in. The published
 * text stays exactly as it is (its sha256 covers each box's flag, and
 * changing it would need a new published version): only how the box is
 * asked changes. The person still ticks it themselves, so it is recorded
 * as their own affirmative choice, against the text they were shown.
 *
 * No server imports: the sign-in screens use it too.
 */
export const ALWAYS_REQUIRED: Partial<Record<DocumentKey, readonly string[]>> = {
  employee: ["work_route"],
};

/** The notice's boxes as they are asked: required where FlowHRMS requires them. */
export function askedPurposes(doc: Pick<ConsentDocument, "key" | "purposes">): Purpose[] {
  const forced = ALWAYS_REQUIRED[doc.key] ?? [];
  return doc.purposes.map((p) => (forced.includes(p.key) && !p.required ? { ...p, required: true } : p));
}
