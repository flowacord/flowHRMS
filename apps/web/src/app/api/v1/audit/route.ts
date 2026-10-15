import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { describeAction, describeEntity } from "@/lib/activity-labels";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

/**
 * Mobile Activity Logs & Audit Trail API (GET /api/v1/audit)
 * Connected to live PostgreSQL audit_events & operational logs.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);
    const tenantId = auth.tenantId;
    const db = getDb();

    const { searchParams } = new URL(req.url);
    const category = searchParams.get("category"); // 'all' | 'attendance' | 'company' | 'organization' | 'consent'

    const isPrivileged =
      auth.role.key === "OWNER" ||
      auth.role.key === "ADMIN" ||
      auth.role.key === "SUPER_ADMIN" ||
      auth.role.key === "HR";

    // 1. Fetch live audit records from audit_events table
    const auditEvents = await db.auditEvent.findMany({
      where: {
        tenantId,
        ...(isPrivileged
          ? {}
          : {
              OR: [{ actorUserId: auth.user.id }, { entityId: auth.user.id }],
            }),
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        actor: {
          select: {
            id: true,
            displayName: true,
            email: true,
          },
        },
      },
    });

    // 2. Fetch live attendance punches as real-time workforce operational audit events (privileged roles only)
    const punches = isPrivileged
      ? await db.attendancePunch.findMany({
          where: {
            record: { tenantId },
          },
          orderBy: { createdAt: "desc" },
          take: 50,
          include: {
            record: {
              include: {
                membership: {
                  include: {
                    user: true,
                    role: true,
                  },
                },
                branch: true,
              },
            },
          },
        })
      : [];

    // Map audit events to unified frontend structure
    const mappedAudits = auditEvents.map((evt) => {
      let cat = "system";
      const action = evt.action.toLowerCase();
      if (action.startsWith("attendance.")) cat = "attendance";
      else if (action.startsWith("settings.") || action.startsWith("tenant.") || action.startsWith("company.")) cat = "company";
      else if (action.startsWith("role.") || action.startsWith("designation.") || action.startsWith("department.")) cat = "organization";
      else if (action.startsWith("consent.")) cat = "consent";
      else if (action.startsWith("payroll.") || action.startsWith("billing.")) cat = "payroll";
      else if (action.startsWith("task.")) cat = "task";

      let metaDiff: { before?: string; after?: string } | undefined = undefined;
      if (evt.before && evt.after && typeof evt.before === "object" && typeof evt.after === "object") {
        const b = evt.before as Record<string, unknown>;
        const a = evt.after as Record<string, unknown>;
        const bKey = Object.keys(b)[0];
        const aKey = Object.keys(a)[0];
        if (bKey && aKey) {
          metaDiff = {
            before: String(b[bKey] ?? ""),
            after: String(a[aKey] ?? ""),
          };
        }
      }

      return {
        id: evt.id,
        title: describeAction(evt.action),
        actor: evt.actor?.displayName || (evt.actorType === "SYSTEM" ? "System Engine" : "Administrator"),
        actorEmail: evt.actor?.email || null,
        role: evt.actorType === "SYSTEM" ? "SYSTEM" : "Admin",
        category: cat,
        actionKey: evt.action,
        entityType: describeEntity(evt.entityType),
        entityId: evt.entityId,
        reason: evt.reason || null,
        details: evt.reason
          ? `Reason: ${evt.reason}`
          : evt.metadata && typeof evt.metadata === "object"
            ? Object.entries(evt.metadata)
                .map(([k, v]) => `${k}: ${String(v)}`)
                .join(" · ")
            : `${describeEntity(evt.entityType)} update recorded in system.`,
        before: evt.before,
        after: evt.after,
        metaDiff,
        metadata: evt.metadata,
        createdAt: evt.createdAt.toISOString(),
      };
    });

    // Map punches to audit feed items
    const mappedPunches = punches.map((p) => {
      const staffName = p.record?.membership?.user?.displayName || "Staff Member";
      const staffCode = p.record?.membership?.employeeCode || "STAFF";
      const branchName = p.record?.branch?.name || "Registered Location";
      const isCheckOut = Boolean(p.checkOutAt);

      const lat = isCheckOut ? p.checkOutLat ?? p.checkInLat : p.checkInLat;
      const lng = isCheckOut ? p.checkOutLng ?? p.checkInLng : p.checkInLng;
      const accuracy = p.checkInAccuracyM;
      const distance = p.checkInDistanceM;
      const outcome = isCheckOut ? p.checkOutOutcome ?? p.checkInOutcome : p.checkInOutcome;

      const coordsStr =
        typeof lat === "number" && typeof lng === "number"
          ? `[${lat.toFixed(4)}, ${lng.toFixed(4)}]`
          : "Verified device GPS";

      const accStr = typeof accuracy === "number" ? ` · Accuracy: ${Math.round(accuracy)}m` : "";

      return {
        id: `punch-${p.id}`,
        title: isCheckOut ? "Shift Check-Out Recorded" : "Biometric Check-In Recorded",
        actor: `${staffName} (${staffCode})`,
        actorEmail: p.record?.membership?.user?.email || null,
        role: p.record?.membership?.role?.name || "Staff",
        category: "attendance",
        actionKey: isCheckOut ? "attendance.checkout" : "attendance.checkin",
        entityType: "Attendance Record",
        entityId: p.record?.id || p.id,
        reason: null,
        details: `Verified at ${branchName}. Coords: ${coordsStr}${accStr}. Status: ${outcome || "INSIDE"}.`,
        before: null,
        after: { checkInAt: p.checkInAt, checkOutAt: p.checkOutAt },
        metaDiff: undefined,
        metadata: {
          location: branchName,
          distanceM: distance,
          outcome: outcome || "INSIDE",
        },
        createdAt: p.createdAt.toISOString(),
      };
    });

    // Combine and sort chronologically descending
    const combined = [...mappedAudits, ...mappedPunches].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    // Apply category filter if requested
    const filtered =
      category && category !== "all"
        ? combined.filter((e) => e.category === category)
        : combined;

    return NextResponse.json({
      ok: true,
      data: filtered,
      totalCount: combined.length,
      categories: [
        { id: "all", label: `All (${combined.length})` },
        { id: "attendance", label: `Attendance (${combined.filter((e) => e.category === "attendance").length})` },
        { id: "company", label: `Company (${combined.filter((e) => e.category === "company").length})` },
        { id: "organization", label: `Workforce (${combined.filter((e) => e.category === "organization").length})` },
        { id: "consent", label: `Consent (${combined.filter((e) => e.category === "consent").length})` },
      ],
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load audit logs";
    console.error("GET /api/v1/audit error:", err);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
