import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import type { AppSession } from "@/lib/auth/types";
import { recordAuditEvent } from "@/lib/audit";
import { CURRENT_DOCUMENTS, type DocumentKey } from "@/lib/consent/documents";
import { choicesFor, requiredNoticeKeys } from "@/lib/consent/chain";
import { askedPurposes } from "@/lib/consent/asked";
import { appNotice } from "@/lib/consent/app-notice";
import { CONSENT_CODES, shownNoticesSchema } from "@flowhrms/validation";
import {
  consentStandings,
  NoticeChanged,
  NoticeNotPublished,
  recordConsents,
  requestMeta,
  type ConsentEntry,
} from "@/lib/consent/record";

export const dynamic = "force-dynamic";

/**
 * Mobile DPDP consent — the same machinery as the web's /consent page
 * (app/consent + lib/consent/actions.ts acceptNoticesAction). Both handlers
 * must work before consent is given and while a company is paused, as the
 * web's consent actions do (they use getAppSession, not requireSession).
 */

const NOTICE_KEYS: readonly DocumentKey[] = ["account_holder", "customer_terms", "employee"];

function subjectFor(key: DocumentKey): "ACCOUNT_HOLDER" | "EMPLOYEE" {
  return key === "employee" ? "EMPLOYEE" : "ACCOUNT_HOLDER";
}

function formatDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone }).format(date);
}

/** Where this person stands, in the shape the app reads. */
async function standingFor(session: AppSession, roleName: string) {
  const keys = requiredNoticeKeys({ isOwner: session.membership.roleKey === "OWNER" });
  const standings = await consentStandings(session.user.id, keys);
  const outstanding = standings.filter((s) => s.status.state !== "current").map((s) => s.key);
  const accepted = outstanding.length === 0;

  let grantedAt: Date | null = null;
  const granted: string[] = [];
  for (const s of standings) {
    if (s.status.state !== "current") continue;
    if (!grantedAt || s.status.grantedAt > grantedAt) grantedAt = s.status.grantedAt;
    for (const c of s.status.choices) if (c.granted) granted.push(c.key);
  }

  return {
    accepted,
    consent: {
      status: accepted ? "CURRENT" : standings.some((s) => s.status.state === "outdated") ? "OUTDATED" : "MISSING",
      version: standings.map((s) => `${CURRENT_DOCUMENTS[s.key].title} v${s.currentVersion}`).join(", "),
      acceptedAt: accepted && grantedAt ? formatDate(grantedAt, session.tenant.timezone) : null,
      rawTimestamp: accepted && grantedAt ? grantedAt.toISOString() : null,
      acceptedBy: session.user.displayName,
      tenantName: session.tenant.name,
      role: roleName,
      purposes: granted,
    },
    // Every notice that applies to this person, in full, with where they
    // stand on it: the app shows THIS text, never one of its own. Who issues
    // it: the employer for the employee notice, Flowacord for the owner's.
    documents: standings.map((s) => ({
      ...appNotice(s.key),
      issuedBy: s.key === "employee" ? session.tenant.name : "Flowacord",
      state: s.status.state,
      grantedAt: s.status.state === "current" ? s.status.grantedAt.toISOString() : null,
      granted: s.status.state === "current" ? s.status.choices.filter((c) => c.granted).map((c) => c.key) : [],
    })),
    // What still needs a decision, with the boxes to show. Nothing is
    // pre-ticked: only purposes the person sends back count as granted.
    // (Kept for app builds that predate `documents`.)
    notices: outstanding.map((key) => {
      const doc = CURRENT_DOCUMENTS[key];
      return {
        key,
        title: doc.title,
        version: doc.version,
        summary: doc.summary,
        purposes: askedPurposes(doc).map((p) => ({ key: p.key, label: p.label, required: p.required })),
      };
    }),
  };
}

/** GET /api/v1/consent — this person's standing on the notices that apply to them. */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { allowConsentPending: true, allowPaused: true });
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const standing = await standingFor(auth.session, auth.role.name);
    return NextResponse.json({ ok: true, ...standing });
  } catch (err: unknown) {
    console.error("[API_V1_CONSENT_GET]", err);
    return NextResponse.json(
      { ok: false, error: "Your consent standing could not be loaded. Try again." },
      { status: 500 }
    );
  }
}

/** The notice changed under the person: show it again. */
function noticeChanged() {
  return NextResponse.json(
    {
      ok: false,
      code: CONSENT_CODES.noticeChanged,
      error: "This notice has just been updated. Please read it again before agreeing.",
    },
    { status: 409 },
  );
}

/**
 * POST /api/v1/consent
 * Body: {
 *   choices: { [noticeKey]: string[] }   the purposes ticked for each notice,
 *                                        as the web's acceptNoticesAction takes them;
 *   shown:   { [noticeKey]: { version, sha256 } }   which text the app showed.
 * }
 * Only notices that apply to this person are accepted; each must have every
 * required purpose ticked; and each is recorded only against the exact text
 * shown — a different version or text is refused (409 NOTICE_CHANGED), and
 * an app that doesn't say what it showed is asked to update.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { allowConsentPending: true, allowPaused: true });
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const session = auth.session;
    const body = await req.json().catch(() => ({}));
    const rawChoices: Record<string, unknown> =
      body && typeof body.choices === "object" && body.choices !== null && !Array.isArray(body.choices)
        ? body.choices
        : {};

    const required = requiredNoticeKeys({ isOwner: session.membership.roleKey === "OWNER" });
    const keys = Object.keys(rawChoices).filter((k): k is DocumentKey =>
      (NOTICE_KEYS as readonly string[]).includes(k) && required.includes(k as DocumentKey),
    );
    if (keys.length === 0) {
      return NextResponse.json({ ok: false, error: "Nothing to accept." }, { status: 400 });
    }

    // Which text was shown, for every notice being agreed to.
    const shownParsed = shownNoticesSchema.safeParse(body?.shown);
    const shown = shownParsed.success ? shownParsed.data : {};
    if (keys.some((key) => !shown[key])) {
      return NextResponse.json(
        {
          ok: false,
          code: CONSENT_CODES.appUpdateRequired,
          error:
            "Please update the FlowHRMS app to agree to this notice, or agree to it at hrms.flowacord.com.",
        },
        { status: 400 },
      );
    }
    if (keys.some((key) => shown[key].version !== CURRENT_DOCUMENTS[key].version)) {
      return noticeChanged();
    }

    const meta = await requestMeta();
    const entries: ConsentEntry[] = [];
    for (const key of keys) {
      const doc = CURRENT_DOCUMENTS[key];
      const sent = rawChoices[key];
      const ticked = Array.isArray(sent) ? sent.filter((p): p is string => typeof p === "string") : [];
      const result = choicesFor(doc, ticked);
      if (!result.ok) {
        return NextResponse.json(
          { ok: false, error: `Tick every required box in "${doc.title}" to continue.` },
          { status: 400 }
        );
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
        method: "checkbox+submit:mobile/consent",
        withDocuments: key === "customer_terms" ? ["terms", "privacy"] : undefined,
        shownHash: shown[key].sha256,
        ...meta,
      });
    }

    try {
      await recordConsents(entries);
    } catch (err) {
      if (err instanceof NoticeChanged) return noticeChanged();
      if (err instanceof NoticeNotPublished) {
        console.error("[API_V1_CONSENT_POST] notice not published", err);
        return NextResponse.json(
          { ok: false, error: "Consent can't be recorded right now. Please try again later." },
          { status: 503 }
        );
      }
      throw err;
    }

    await recordAuditEvent(session, {
      action: "consent.granted",
      entityType: "user",
      entityId: session.user.id,
      metadata: {
        notices: entries.map((e) => `${e.noticeKey} v${CURRENT_DOCUMENTS[e.noticeKey].version}`),
      },
    });

    const standing = await standingFor(session, auth.role.name);
    return NextResponse.json({
      ok: true,
      message: "Thank you — your consent is recorded.",
      ...standing,
    });
  } catch (err: unknown) {
    console.error("[API_V1_CONSENT_POST]", err);
    return NextResponse.json(
      { ok: false, error: "Your consent could not be recorded. Try again." },
      { status: 500 }
    );
  }
}
