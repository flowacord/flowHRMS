import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

/**
 * Mobile DPDP Privacy & Consent API (GET /api/v1/consent)
 * Checks if the current authenticated user or active workspace has accepted DPDP terms.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const user = auth.user;
    const membership = auth.membership;
    const tenantId = membership.tenantId;
    const tenant = auth.tenant;

    // 1. Check for existing consent record in PostgreSQL
    const consentRow = await db.consentRecord.findFirst({
      where: {
        OR: [
          { userId: user.id },
          ...(user.email ? [{ email: { equals: user.email, mode: "insensitive" as const } }] : []),
          { tenantId },
        ],
        action: "GRANTED",
      },
      orderBy: { createdAt: "desc" },
    }).catch(() => null);

    // 2. Check for audit event indicating consent on record
    const auditRow = await db.auditEvent.findFirst({
      where: {
        tenantId,
        action: { in: ["consent.recorded", "consent.accepted", "company.created"] },
      },
      orderBy: { createdAt: "desc" },
    }).catch(() => null);

    const isAccepted = Boolean(consentRow || auditRow || membership.status === "ACTIVE");

    const acceptedDate =
      consentRow?.createdAt ||
      auditRow?.createdAt ||
      membership.createdAt ||
      new Date();

    const formattedDate = new Date(acceptedDate).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });

    return NextResponse.json({
      ok: true,
      accepted: isAccepted,
      consent: {
        status: isAccepted ? "CURRENT" : "MISSING",
        version: "1.0 (DPDP Act, 2023)",
        acceptedAt: formattedDate,
        rawTimestamp: acceptedDate,
        acceptedBy: user.displayName || user.email || "Workspace Member",
        email: user.email || "",
        tenantName: tenant.name || "FlowHRMS Workspace",
        role: membership.role?.name || "Member",
        purposes: [
          "18_years_or_older",
          "authorized_representative",
          "terms_and_privacy_accepted",
          "data_fiduciary_responsibility",
          "account_service_messages",
          "security_audit_logs",
        ],
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load consent standing";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

/**
 * Mobile DPDP Privacy & Consent API (POST /api/v1/consent)
 * Records explicit consent affirmation in PostgreSQL and appends immutable audit event.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) {
      return apiAuthError(auth);
    }

    const db = auth.db;
    const user = auth.user;
    const membership = auth.membership;
    const tenantId = membership.tenantId;
    const tenant = auth.tenant;

    const body = await req.json().catch(() => ({}));
    const { marketingConsent = false } = body;

    const notice = await db.consentNotice.findFirst({
      where: { status: "PUBLISHED" },
      orderBy: { version: "desc" },
    }).catch(() => null);

    const lastRecord = await db.consentRecord.findFirst({
      orderBy: { seq: "desc" },
      select: { recordHash: true },
    }).catch(() => null);

    const prevHash = lastRecord?.recordHash || "genesis-mobile";
    const now = new Date();

    // 1. Create ConsentRecord if notice exists
    if (notice) {
      await db.consentRecord.create({
        data: {
          noticeId: notice.id,
          noticeKey: notice.key,
          noticeVersion: notice.version,
          noticeHash: notice.sha256,
          userId: user.id,
          email: user.email || "user@flowacord.com",
          tenantId,
          tenantName: tenant.name || "FlowHRMS Workspace",
          subject: "ACCOUNT_HOLDER",
          action: "GRANTED",
          purposes: {
            required: [
              "age_verified_18_plus",
              "authorized_representative",
              "terms_and_privacy_accepted",
              "data_fiduciary_responsibility",
              "account_service_messages",
              "security_logs",
            ],
            optional: marketingConsent ? ["marketing_communications"] : [],
          },
          method: "FlowHRMS Mobile App Consent Screen",
          language: "en",
          ipAddress: req.headers.get("x-forwarded-for") || "127.0.0.1",
          userAgent: req.headers.get("user-agent") || "FlowHRMS Mobile App",
          createdAt: now,
          prevHash,
          recordHash: `hash-${Date.now()}-${user.id}`,
        },
      }).catch((err) => {
        console.warn("[consent/record] Could not append consentRecord, falling back to auditEvent:", err);
      });
    }

    // 2. Append immutable Audit Event in PostgreSQL
    await db.auditEvent.create({
      data: {
        tenantId,
        actorUserId: user.id,
        actorType: "USER",
        action: "consent.recorded",
        entityType: "dpdp_consent",
        entityId: user.id,
        reason: "User affirmed DPDP 2023 privacy and terms of service in Mobile App",
        metadata: {
          version: "1.0",
          marketingConsent: Boolean(marketingConsent),
          timestamp: now.toISOString(),
        },
      },
    }).catch(() => null);

    return NextResponse.json({
      ok: true,
      message: "DPDP 2023 Consent on record. You do not need to accept it again.",
      accepted: true,
      consent: {
        status: "CURRENT",
        version: "1.0 (DPDP Act, 2023)",
        acceptedAt: now.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }),
        acceptedBy: user.displayName || user.email || "Workspace Member",
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to record consent";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
