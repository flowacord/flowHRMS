import { NextRequest, NextResponse } from "next/server";
import { describeAction, describeEntity } from "@/lib/activity-labels";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

/**
 * Mobile Activity Logs & Audit Trail API (GET /api/v1/audit)
 *
 * The web's activity log (admin/activity/page.tsx): EMPLOYEES module +
 * audit.view, the latest 100 events, showing who, what, which record, the
 * reason and when — nothing more. Before/after values, metadata, emails
 * and attendance punch locations are not part of it.
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES", requiredPermission: "audit.view" });
    if (!auth.ok) return apiAuthError(auth);
    const tenantId = auth.session.tenant.id;
    const db = auth.db;

    const { searchParams } = new URL(req.url);
    const category = searchParams.get("category"); // 'all' | 'attendance' | 'company' | 'organization' | 'consent'

    const auditEvents = await db.auditEvent.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        actor: {
          select: {
            id: true,
            displayName: true,
          },
        },
      },
    });

    const mapped = auditEvents.map((evt) => {
      let cat = "system";
      const action = evt.action.toLowerCase();
      if (action.startsWith("attendance.")) cat = "attendance";
      else if (action.startsWith("settings.") || action.startsWith("tenant.") || action.startsWith("company.")) cat = "company";
      else if (action.startsWith("role.") || action.startsWith("designation.") || action.startsWith("department.")) cat = "organization";
      else if (action.startsWith("consent.")) cat = "consent";
      else if (action.startsWith("payroll.") || action.startsWith("billing.")) cat = "payroll";
      else if (action.startsWith("task.")) cat = "task";

      return {
        id: evt.id,
        title: describeAction(evt.action),
        actor: evt.actor?.displayName || "System",
        actorEmail: null,
        role: evt.actorType === "SYSTEM" ? "SYSTEM" : evt.actorType === "PLATFORM" ? "Support" : "User",
        category: cat,
        actionKey: evt.action,
        entityType: describeEntity(evt.entityType),
        entityId: evt.entityId,
        reason: evt.reason || null,
        details: evt.reason ? `Reason: ${evt.reason}` : `${describeEntity(evt.entityType)} update recorded.`,
        before: null,
        after: null,
        metaDiff: undefined,
        metadata: null,
        createdAt: evt.createdAt.toISOString(),
      };
    });

    // Apply category filter if requested
    const filtered =
      category && category !== "all"
        ? mapped.filter((e) => e.category === category)
        : mapped;

    return NextResponse.json({
      ok: true,
      data: filtered,
      totalCount: mapped.length,
      categories: [
        { id: "all", label: `All (${mapped.length})` },
        { id: "attendance", label: `Attendance (${mapped.filter((e) => e.category === "attendance").length})` },
        { id: "company", label: `Company (${mapped.filter((e) => e.category === "company").length})` },
        { id: "organization", label: `Workforce (${mapped.filter((e) => e.category === "organization").length})` },
        { id: "consent", label: `Consent (${mapped.filter((e) => e.category === "consent").length})` },
      ],
    });
  } catch (err: unknown) {
    console.error("[api/v1/audit GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load the activity log. Try again." },
      { status: 500 }
    );
  }
}
