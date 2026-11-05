import { CONTROLLER, CURRENT_DOCUMENTS, type DocumentKey, type DocumentSection } from "./documents";

/**
 * A consent notice as the mobile app shows it: the full text, the boxes, and
 * a link to the same notice on its own public page.
 *
 * The app shows the notice the person is actually consenting to, never a
 * text of its own: a consent record points at the published copy of THIS
 * text (by sha256), so it is what the person must have been shown
 * (DPDP Act s.5–6; DPDP Rules 2025, Rule 3).
 *
 * Pure: no database, so it can be served before sign-in (the sign-up
 * screen) and unit-tested.
 */
export interface AppNotice {
  key: DocumentKey;
  title: string;
  version: number;
  summary: string;
  sections: DocumentSection[];
  purposes: Array<{ key: string; label: string; required: boolean }>;
  /** The same notice on its own page (hrms.flowacord.com/privacy/notice/…). */
  url: string;
}

/** The consent notices, as opposed to the Terms and Privacy Policy they link to. */
export const APP_NOTICE_KEYS = ["account_holder", "customer_terms", "employee"] as const;

export function appNotice(key: DocumentKey): AppNotice {
  const doc = CURRENT_DOCUMENTS[key];
  return {
    key: doc.key,
    title: doc.title,
    version: doc.version,
    summary: doc.summary,
    sections: doc.sections,
    purposes: doc.purposes.map((p) => ({ key: p.key, label: p.label, required: p.required })),
    url: `${CONTROLLER.site}/privacy/notice/${doc.key}`,
  };
}

/** What a company owner accepts when creating a company (lib/consent/owner.ts). */
export const SIGN_UP_NOTICE_KEYS: DocumentKey[] = ["account_holder", "customer_terms"];
