"use server";

import { z } from "zod";
import { getDb } from "@/lib/db";
import { getAppSession } from "@/lib/auth/session";
import { recordAuditEvent } from "@/lib/audit";
import { requirePlatformAdmin } from "@/lib/authz/guard";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { CONTROLLER, CURRENT_DOCUMENTS, type DocumentKey } from "./documents";
import { choicesFor, requiredNoticeKeys, type PurposeChoice } from "./chain";
import {
  consentStandings,
  recordConsents,
  requestMeta,
  type ConsentEntry,
} from "./record";
import { createDataRequest } from "./data-requests";
import { setVisitLocationConsent } from "./visit-location";
import { closeAccount } from "@/lib/privacy/account-closure";
import { ACCOUNT_DELETION_PREFIX, DATA_REQUEST_DAYS, DATA_REQUEST_TYPES } from "./requests";

/**
 * Consent and data-rights actions for signed-in people, and the
 * Flowacord-side actions that answer them.
 *
 * These use getAppSession() rather than requireSession(): requireSession
 * sends anyone with outstanding consent to /consent, and these are the
 * actions that let them get out of it.
 */

type Result =
  | { ok: true; message: string; detail?: string }
  | { ok: false; error: string };

const KEY = z.enum(["account_holder", "customer_terms", "employee"]);

function subjectFor(key: DocumentKey): "ACCOUNT_HOLDER" | "EMPLOYEE" {
  return key === "employee" ? "EMPLOYEE" : "ACCOUNT_HOLDER";
}

/** Accept the notices on /consent. Only boxes actually ticked count. */
export async function acceptNoticesAction(input: {
  choices: Partial<Record<DocumentKey, string[]>>;
}): Promise<Result> {
  const session = await getAppSession();
  if (!session || session.source !== "supabase") {
    return { ok: false, error: "Sign in again to continue." };
  }
  const required = requiredNoticeKeys({
    isOwner: session.membership.roleKey === "OWNER",
  });
  const keys = Object.keys(input.choices).filter((k): k is DocumentKey =>
    KEY.safeParse(k).success && required.includes(k as DocumentKey),
  );
  if (keys.length === 0) return { ok: false, error: "Nothing to accept." };

  const meta = await requestMeta();
  const entries: ConsentEntry[] = [];
  for (const key of keys) {
    const doc = CURRENT_DOCUMENTS[key];
    const result = choicesFor(doc, input.choices[key] ?? []);
    if (!result.ok) {
      return {
        ok: false,
        error: `Tick every required box in "${doc.title}" to continue.`,
      };
    }
    entries.push({
      noticeKey: key,
      subject: subjectFor(key),
      action: "GRANTED",
      purposes: result.choices,
      userId: session.user.id,
      email: session.user.email ?? "",
      tenantId: session.tenant.id,
      tenantName: session.tenant.name,
      method: "checkbox+submit:/consent",
      withDocuments: key === "customer_terms" ? ["terms", "privacy"] : undefined,
      ...meta,
    });
  }

  await recordConsents(entries);
  await recordAuditEvent(session, {
    action: "consent.granted",
    entityType: "user",
    entityId: session.user.id,
    metadata: {
      notices: entries.map((e) => `${e.noticeKey} v${CURRENT_DOCUMENTS[e.noticeKey].version}`),
    },
  });
  return { ok: true, message: "Thank you — your consent is recorded." };
}

/** Change the optional choice (product updates) without touching the rest. */
export async function updateOptionalConsentAction(input: {
  productUpdates: boolean;
}): Promise<Result> {
  const session = await getAppSession();
  if (!session || session.source !== "supabase") {
    return { ok: false, error: "Sign in again to continue." };
  }
  if (session.membership.roleKey !== "OWNER") {
    return { ok: false, error: "There are no optional choices on your notice." };
  }
  const [standing] = await consentStandings(session.user.id, ["account_holder"]);
  if (standing.status.state !== "current") {
    return { ok: false, error: "Accept the current notice first." };
  }
  const choices: PurposeChoice[] = standing.status.choices.map((c) =>
    c.key === "product_updates" ? { ...c, granted: input.productUpdates } : c,
  );
  const meta = await requestMeta();
  await recordConsents([
    {
      noticeKey: "account_holder",
      subject: "ACCOUNT_HOLDER",
      action: "UPDATED",
      purposes: choices,
      userId: session.user.id,
      email: session.user.email ?? "",
      tenantId: session.tenant.id,
      tenantName: session.tenant.name,
      method: "toggle:/account/privacy",
      ...meta,
    },
  ]);
  return {
    ok: true,
    message: input.productUpdates
      ? "You'll receive product updates."
      : "Product updates are off. Nothing else has changed.",
  };
}

/**
 * Location at field-visit taps — the employee notice's optional choice
 * (FIELD-VISITS-MODULE.md §9). Given or taken back in one tap, from the
 * visit card or Account → Privacy & consent; the rest stays as agreed.
 */
export async function setVisitLocationConsentAction(input: {
  granted: boolean;
}): Promise<Result> {
  const session = await getAppSession();
  if (!session) return { ok: false, error: "Sign in again to continue." };
  return setVisitLocationConsent(session, input.granted, "toggle:visit-location");
}

/**
 * Withdraw consent entirely — as easy as giving it (s.6(4)). The records
 * are written, a request goes to Flowacord to close the account and erase
 * what the law allows, and the person is signed out. If they sign in
 * again they are asked to consent again.
 */
export async function withdrawAllConsentAction(input: {
  reason?: string;
}): Promise<Result> {
  const session = await getAppSession();
  if (!session || session.source !== "supabase") {
    return { ok: false, error: "Sign in again to continue." };
  }
  const keys = requiredNoticeKeys({ isOwner: session.membership.roleKey === "OWNER" });
  const meta = await requestMeta();
  await recordConsents(
    keys.map((key) => ({
      noticeKey: key,
      subject: subjectFor(key),
      action: "WITHDRAWN" as const,
      purposes: CURRENT_DOCUMENTS[key].purposes.map((p) => ({
        key: p.key,
        label: p.label,
        required: p.required,
        granted: false,
      })),
      userId: session.user.id,
      email: session.user.email ?? "",
      tenantId: session.tenant.id,
      tenantName: session.tenant.name,
      method: "button:/account/privacy",
      ...meta,
    })),
  );

  const reason = input.reason?.trim().slice(0, 2000) ?? "";
  await createDataRequest({
    type: "WITHDRAWAL",
    details: `Consent withdrawn; close the account and erase data the law allows.${reason ? `\n\nReason given: ${reason}` : ""}`,
    session,
  });
  await recordAuditEvent(session, {
    action: "consent.withdrawn",
    entityType: "user",
    entityId: session.user.id,
    metadata: { notices: keys },
  });

  const supabase = await createSupabaseServerClient();
  if (supabase) await supabase.auth.signOut();
  return { ok: true, message: "Your consent is withdrawn and you've been signed out." };
}

const requestSchema = z
  .object({
    type: z.enum([...DATA_REQUEST_TYPES, "ACCOUNT_DELETION"]),
    details: z.string().trim().max(2000, "Please keep this under 2000 characters."),
  })
  // Deleting the whole account needs no explanation; everything else does.
  .refine((r) => r.type === "ACCOUNT_DELETION" || r.details.length >= 10, {
    message: "Tell us a little more, so we can act on it.",
    path: ["details"],
  });

/** Access / correction / erasure / account deletion / grievance, answered within 90 days. */
export async function submitDataRequestAction(
  input: z.input<typeof requestSchema>,
): Promise<Result> {
  const session = await getAppSession();
  if (!session || session.source !== "supabase") {
    return { ok: false, error: "Sign in again to continue." };
  }
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the request." };
  }
  const { type, details } = parsed.data;
  const { dueAt: due } = await createDataRequest(
    type === "ACCOUNT_DELETION"
      ? {
          type: "ERASURE",
          details: `${ACCOUNT_DELETION_PREFIX} on the FlowHRMS website.${details ? `\n\nReason given: ${details}` : ""}`,
          session,
        }
      : { type, details, session },
  );
  return {
    ok: true,
    message: "Your request is recorded.",
    detail: `We'll respond by ${new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: session.tenant.timezone }).format(due)} at the latest (${DATA_REQUEST_DAYS} days). You'll hear from ${CONTROLLER.email}.`,
  };
}

// ------------------------------------------------------------ Flowacord side

export async function markNoticeReviewedAction(input: {
  noticeId: string;
}): Promise<Result> {
  const session = await requirePlatformAdmin();
  const id = z.string().uuid().safeParse(input.noticeId);
  if (!id.success) return { ok: false, error: "That notice no longer exists." };
  const db = getDb();
  const notice = await db.consentNotice.findUnique({ where: { id: id.data } });
  if (!notice) return { ok: false, error: "That notice no longer exists." };
  if (notice.legalReviewed) return { ok: true, message: "Already marked as reviewed." };
  await db.consentNotice.update({
    where: { id: notice.id },
    data: {
      legalReviewed: true,
      legalReviewedAt: new Date(),
      legalReviewedBy: session.user.displayName,
    },
  });
  await db.auditEvent.create({
    data: {
      tenantId: null,
      actorType: "USER",
      actorUserId: session.user.id,
      action: "consent_notice.legal_reviewed",
      entityType: "consent_notice",
      entityId: notice.id,
      metadata: { key: notice.key, version: notice.version },
    },
  });
  return { ok: true, message: `${notice.title} v${notice.version} marked as legally reviewed.` };
}

const updateRequestSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "REJECTED"]),
  response: z.string().trim().max(4000).optional(),
});

export async function updateDataRequestAction(
  input: z.input<typeof updateRequestSchema>,
): Promise<Result> {
  const session = await requirePlatformAdmin();
  const parsed = updateRequestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Check the update." };
  if (
    (parsed.data.status === "RESOLVED" || parsed.data.status === "REJECTED") &&
    !parsed.data.response
  ) {
    return { ok: false, error: "Say what was done. It goes on the record." };
  }
  const db = getDb();
  const request = await db.dataRequest.findUnique({ where: { id: parsed.data.id } });
  if (!request) return { ok: false, error: "That request no longer exists." };
  await db.dataRequest.update({
    where: { id: request.id },
    data: {
      status: parsed.data.status,
      response: parsed.data.response || request.response,
      handledById: session.user.id,
      handledAt: new Date(),
    },
  });
  await db.auditEvent.create({
    data: {
      tenantId: request.tenantId,
      actorType: "USER",
      actorUserId: session.user.id,
      action: "data_request.updated",
      entityType: "data_request",
      entityId: request.id,
      before: { status: request.status },
      after: { status: parsed.data.status },
    },
  });
  return { ok: true, message: "Request updated." };
}

const closeAccountSchema = z.object({ requestId: z.string().uuid() });

/**
 * Carry out an account-deletion request (platform inbox): close the account
 * at once — nobody can sign in again, every membership ends, the phone gets
 * nothing more — and keep the rest, unlinked, until the scheduled purge
 * erases it 90 days later (lib/privacy/account-closure.ts). Refused while
 * the account is the only owner of a company or a platform admin.
 */
export async function closeAccountAction(
  input: z.input<typeof closeAccountSchema>,
): Promise<Result> {
  const session = await requirePlatformAdmin();
  const parsed = closeAccountSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Check the request." };
  const request = await getDb().dataRequest.findUnique({ where: { id: parsed.data.requestId } });
  if (!request) return { ok: false, error: "That request no longer exists." };
  if (!request.userId) {
    return { ok: false, error: "This request isn't linked to an account. Find the account by email first (runbook §1)." };
  }
  const result = await closeAccount({
    userId: request.userId,
    requestId: request.id,
    actor: { userId: session.user.id, displayName: session.user.displayName },
  });
  if (!result.ok) {
    return { ok: false, error: result.stops?.length ? `${result.error} ${result.stops.join(" ")}` : result.error };
  }
  return { ok: true, message: result.message };
}
