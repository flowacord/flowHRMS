import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { ShownNotices } from "@flowhrms/validation";
import { CURRENT_DOCUMENTS, type DocumentKey } from "./documents";
import { choicesFor, type PurposeChoice } from "./chain";
import { appendConsents, publishedNotice } from "./record";

/** The Terms and Privacy Policy versions a new company's consent points at. */
const LINKED_DOCUMENTS: DocumentKey[] = ["terms", "privacy"];

/**
 * Every notice appendOwnerConsents needs published. A caller that makes
 * something it can't undo before the company (the mobile sign-up makes the
 * sign-in first) checks this first, so a missing notice stops it before
 * anything exists — not halfway, with a sign-in and no company.
 */
export const OWNER_NOTICE_KEYS: DocumentKey[] = ["account_holder", "customer_terms", ...LINKED_DOCUMENTS];

/**
 * The published version and hash of each, or throws naming the first notice
 * that isn't published as this build expects.
 */
export async function ownerNoticesReady(): Promise<Partial<Record<DocumentKey, { version: number; sha256: string }>>> {
  const rows: Partial<Record<DocumentKey, { version: number; sha256: string }>> = {};
  for (const key of OWNER_NOTICE_KEYS) {
    const row = await publishedNotice(key);
    rows[key] = { version: row.version, sha256: row.sha256 };
  }
  return rows;
}

/** The two notices the owner agrees to: shown in full, then recorded. */
export const OWNER_CONSENT_KEYS = ["account_holder", "customer_terms"] as const;

/**
 * The two notices a company owner accepts when a company is created — the
 * same pair the web sign-up (/start) records (lib/signup/actions.ts).
 */
export type OwnerConsentChoices =
  | { ok: true; account: PurposeChoice[]; company: PurposeChoice[] }
  | { ok: false };

/**
 * From a mobile request body. An app that sends per-purpose ticks
 * (`consents: { account_holder: [...], customer_terms: [...] }`, as the web
 * does) has exactly those recorded. The older single "I agree" box
 * (`dpdpConsent: true`) counts as the REQUIRED purposes only — never as
 * optional ones the person was not shown.
 */
export function ownerConsentChoicesFromBody(body: {
  consents?: Partial<Record<"account_holder" | "customer_terms", unknown>>;
  dpdpConsent?: unknown;
}): OwnerConsentChoices {
  const ticked = (key: "account_holder" | "customer_terms"): string[] => {
    const sent = body.consents?.[key];
    if (Array.isArray(sent)) return sent.filter((k): k is string => typeof k === "string");
    return body.dpdpConsent === true
      ? CURRENT_DOCUMENTS[key].purposes.filter((p) => p.required).map((p) => p.key)
      : [];
  };
  const account = choicesFor(CURRENT_DOCUMENTS.account_holder, ticked("account_holder"));
  const company = choicesFor(CURRENT_DOCUMENTS.customer_terms, ticked("customer_terms"));
  if (!account.ok || !company.ok) return { ok: false };
  return { ok: true, account: account.choices, company: company.choices };
}

/** Write both records inside the transaction that creates the company. */
export async function appendOwnerConsents(
  tx: Prisma.TransactionClient,
  input: {
    choices: { account: PurposeChoice[]; company: PurposeChoice[] };
    userId: string;
    email: string;
    tenantId: string;
    tenantName: string;
    method: string;
    ipAddress: string | null;
    userAgent: string | null;
    /** The texts the owner was shown: each record is written only against the same text. */
    shown?: ShownNotices;
  },
): Promise<void> {
  const base = {
    subject: "ACCOUNT_HOLDER" as const,
    action: "GRANTED" as const,
    userId: input.userId,
    email: input.email,
    tenantId: input.tenantId,
    tenantName: input.tenantName,
    method: input.method,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
  };
  await appendConsents(tx, [
    {
      ...base,
      noticeKey: "account_holder",
      purposes: input.choices.account,
      shownHash: input.shown?.account_holder?.sha256,
    },
    {
      ...base,
      noticeKey: "customer_terms",
      purposes: input.choices.company,
      withDocuments: LINKED_DOCUMENTS,
      shownHash: input.shown?.customer_terms?.sha256,
    },
  ]);
}
