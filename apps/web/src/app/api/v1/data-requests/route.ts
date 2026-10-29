import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { CONTROLLER } from "@/lib/consent/documents";
import { createDataRequest } from "@/lib/consent/data-requests";
import {
  ACCOUNT_DELETION_PREFIX,
  DATA_REQUEST_DAYS,
  requestLabel,
  isAccountDeletionRequest,
} from "@/lib/consent/requests";

export const dynamic = "force-dynamic";

/**
 * The app's account-deletion pathway (Google Play's in-app requirement).
 *
 * It records the same request the web's Privacy & consent page does, so it
 * lands in the same platform inbox with the same 90-day due date and is
 * handled by the same runbook (docs/md/ACCOUNT-DELETION-RUNBOOK.md).
 * Nothing is deleted here: deletion is done, and checked, by Flowacord staff.
 *
 * Both handlers work before consent is given and while a company is
 * paused — someone who wants to leave must never be blocked by either.
 */

const MAX_REASON = 2000;

/** GET /api/v1/data-requests — this person's requests, newest first. */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { allowConsentPending: true, allowPaused: true });
    if (!auth.ok) return apiAuthError(auth);

    const rows = await auth.db.dataRequest.findMany({
      where: { userId: auth.user.id },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, type: true, details: true, status: true, createdAt: true, dueAt: true, response: true },
    });

    return NextResponse.json({
      ok: true,
      data: rows.map((r) => ({
        id: r.id,
        type: r.type,
        label: requestLabel(r),
        accountDeletion: isAccountDeletionRequest(r),
        status: r.status,
        createdAt: r.createdAt.toISOString(),
        dueAt: r.dueAt.toISOString(),
        response: r.response,
      })),
    });
  } catch (err: unknown) {
    console.error("[DATA_REQUESTS_GET]", err);
    return NextResponse.json({ ok: false, error: "Couldn't load your requests. Try again." }, { status: 500 });
  }
}

/**
 * POST /api/v1/data-requests — ask for this account to be deleted.
 * Body: { reason?: string }. Asking twice while a request is still open
 * returns the open one rather than filing a duplicate.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { allowConsentPending: true, allowPaused: true });
    if (!auth.ok) return apiAuthError(auth);

    const body = await req.json().catch(() => ({}));
    const rawReason = (body as { reason?: unknown }).reason;
    if (rawReason !== undefined && typeof rawReason !== "string") {
      return NextResponse.json({ ok: false, error: "The reason must be text." }, { status: 400 });
    }
    const reason = (rawReason ?? "").trim();
    if (reason.length > MAX_REASON) {
      return NextResponse.json(
        { ok: false, error: `Please keep the reason under ${MAX_REASON} characters.` },
        { status: 400 },
      );
    }

    const open = await auth.db.dataRequest.findMany({
      where: { userId: auth.user.id, type: "ERASURE", status: { in: ["OPEN", "IN_PROGRESS"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, details: true, type: true, status: true, dueAt: true },
    });
    const existing = open.find(isAccountDeletionRequest);
    if (existing) {
      return NextResponse.json({
        ok: true,
        existing: true,
        message: "Your account deletion request is already with us.",
        data: { id: existing.id, status: existing.status, dueAt: existing.dueAt.toISOString() },
      });
    }

    const details = [
      `${ACCOUNT_DELETION_PREFIX} from the FlowHRMS Android app.`,
      `Role: ${auth.role.name}${auth.isOwner ? " (company owner)" : ""}.`,
      reason ? `\nReason given: ${reason}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const { id, dueAt } = await createDataRequest({ type: "ERASURE", details, session: auth.session });

    return NextResponse.json(
      {
        ok: true,
        existing: false,
        message: `Your request is recorded. We'll respond within ${DATA_REQUEST_DAYS} days, from ${CONTROLLER.email}.`,
        data: { id, status: "OPEN", dueAt: dueAt.toISOString() },
      },
      { status: 201 },
    );
  } catch (err: unknown) {
    console.error("[DATA_REQUESTS_POST]", err);
    return NextResponse.json({ ok: false, error: "Couldn't record your request. Try again." }, { status: 500 });
  }
}
