import type { AppNotice as SharedAppNotice } from "@flowhrms/validation";
import { CONTROLLER, CURRENT_DOCUMENTS, canonicalBody, type DocumentKey } from "./documents";
import { sha256 } from "./chain";
import { askedPurposes } from "./asked";

/**
 * A consent notice as the mobile app shows it: the full text, the boxes, and
 * a link to the same notice on its own public page.
 *
 * The app shows the notice the person is actually consenting to, never a
 * text of its own: a consent record points at the published copy of THIS
 * text (by sha256), so it is what the person must have been shown
 * (DPDP Act s.5–6; DPDP Rules 2025, Rule 3).
 *
 * It carries the text's sha256, the hash its published copy has (the publish
 * script refuses a published version whose text differs). The app sends it
 * back with the agreement, and the consent is recorded only if it still
 * matches (lib/consent/record.ts, NoticeChanged).
 *
 * No database, so it can be served before sign-in (the sign-up screen) and
 * unit-tested. The shape is shared with the app (@flowhrms/validation).
 */
export type AppNotice = SharedAppNotice & { key: DocumentKey };

/** The consent notices, as opposed to the Terms and Privacy Policy they link to. */
export const APP_NOTICE_KEYS = ["account_holder", "customer_terms", "employee"] as const;

export function appNotice(key: DocumentKey): AppNotice {
  const doc = CURRENT_DOCUMENTS[key];
  return {
    key: doc.key,
    title: doc.title,
    version: doc.version,
    sha256: sha256(canonicalBody(doc)),
    summary: doc.summary,
    sections: doc.sections,
    // As asked (asked.ts); the sha256 above is of the published text, unchanged.
    purposes: askedPurposes(doc).map((p) => ({ key: p.key, label: p.label, required: p.required })),
    url: `${CONTROLLER.site}/privacy/notice/${doc.key}`,
  };
}

/** What a company owner accepts when creating a company (lib/consent/owner.ts). */
export const SIGN_UP_NOTICE_KEYS: DocumentKey[] = ["account_holder", "customer_terms"];
