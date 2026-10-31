import { NextRequest, NextResponse } from "next/server";
import { departmentSchema, fieldErrors } from "@flowhrms/validation";
import { recordAuditEvent } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * Mobile Departments API (GET, POST, DELETE /api/v1/departments)
 * Connected directly to live PostgreSQL database (departments & tenant_memberships).
 *
 * Same guard as the web's Departments screen and actions
 * (admin/settings/departments/page.tsx, lib/departments/actions.ts):
 * EMPLOYEES module + settings.manage.
 */
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";

const GUARD = { module: "EMPLOYEES", requiredPermission: "settings.manage" } as const;

export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, GUARD);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const tenantId = auth.session.tenant.id;

    // 1. Fetch live active departments
    const departments = await db.department.findMany({
      where: { tenantId, isActive: true },
      include: {
        head: {
          include: {
            user: true,
            role: true,
          },
        },
        _count: {
          select: { members: true },
        },
      },
      orderBy: { name: "asc" },
    });

    // 2. Active people who could head one — names only, as on the web.
    const activeMembers = await db.tenantMembership.findMany({
      where: { tenantId, status: "ACTIVE" },
      include: {
        user: true,
        role: true,
      },
      orderBy: { createdAt: "asc" },
      take: 200,
    });

    const candidates = activeMembers.map((m) => ({
      id: m.id,
      name: m.user.displayName,
      role: m.role.name,
      designation: m.designation ?? m.role.name,
      label: `${m.user.displayName} (${m.role.name})`,
    }));

    const formattedDepartments = departments.map((d) => ({
      id: d.id,
      name: d.name,
      headId: d.headId,
      head: d.head?.user.displayName ?? "Unassigned",
      headRole: d.head?.role?.name ?? d.head?.designation ?? "Unassigned",
      employeeCount: d._count.members,
      isActive: d.isActive,
      createdAt: d.createdAt.toISOString(),
    }));

    return NextResponse.json({
      ok: true,
      data: formattedDepartments,
      candidates,
    });
  } catch (err: unknown) {
    console.error("[api/v1/departments GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load departments. Try again." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, GUARD);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;

    const body = await req.json().catch(() => ({}));
    const { name, headId, lead } = body;

    // The web's name rule (@flowhrms/validation departmentSchema).
    const named = departmentSchema.pick({ name: true }).safeParse({ name });
    if (!named.success) {
      return NextResponse.json(
        { ok: false, error: named.error.issues[0]?.message, fieldErrors: fieldErrors(named.error) },
        { status: 400 }
      );
    }
    const trimmedName = named.data.name;

    // The head must be an active person in this company.
    let resolvedHeadId: string | null = null;
    if (isUuid(headId)) {
      const head = await db.tenantMembership.findFirst({
        where: { id: headId, tenantId, status: "ACTIVE" },
        select: { id: true },
      });
      if (!head) {
        return NextResponse.json({ ok: false, error: "That person is no longer available." }, { status: 400 });
      }
      resolvedHeadId = head.id;
    } else if (lead && typeof lead === "string" && lead !== "Unassigned") {
      const cleanLead = lead.split("(")[0].trim().toLowerCase();
      const match = await db.tenantMembership.findFirst({
        where: {
          tenantId,
          status: "ACTIVE",
          user: { displayName: { equals: cleanLead, mode: "insensitive" } },
        },
      });
      if (match) {
        resolvedHeadId = match.id;
      }
    }

    // Check for existing department with this name in this tenant
    const existing = await db.department.findFirst({
      where: {
        tenantId,
        name: { equals: trimmedName, mode: "insensitive" },
      },
    });

    let savedDept;
    if (existing) {
      if (existing.isActive) {
        return NextResponse.json(
          { ok: false, error: `A department called "${trimmedName}" already exists.` },
          { status: 409 }
        );
      }
      // Reactivate previously deactivated department
      savedDept = await db.department.update({
        where: { id: existing.id },
        data: {
          isActive: true,
          headId: resolvedHeadId,
        },
        include: {
          head: { include: { user: true, role: true } },
          _count: { select: { members: true } },
        },
      });
    } else {
      savedDept = await db.department.create({
        data: {
          tenantId,
          name: trimmedName,
          headId: resolvedHeadId,
          isActive: true,
        },
        include: {
          head: { include: { user: true, role: true } },
          _count: { select: { members: true } },
        },
      });
    }

    await recordAuditEvent(session, {
      action: existing ? "department.updated" : "department.created",
      entityType: "department",
      entityId: savedDept.id,
      before: existing ? { name: existing.name, headId: existing.headId, isActive: existing.isActive } : undefined,
      after: { name: savedDept.name, headId: savedDept.headId, isActive: savedDept.isActive },
    });

    return NextResponse.json({
      ok: true,
      message: `Department "${savedDept.name}" created successfully.`,
      department: {
        id: savedDept.id,
        name: savedDept.name,
        headId: savedDept.headId,
        head: savedDept.head?.user.displayName ?? "Unassigned",
        headRole: savedDept.head?.role?.name ?? savedDept.head?.designation ?? "Unassigned",
        employeeCount: savedDept._count.members,
        isActive: savedDept.isActive,
        createdAt: savedDept.createdAt.toISOString(),
      },
    });
  } catch (err: unknown) {
    console.error("[api/v1/departments POST]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't save that department. Try again." },
      { status: 500 }
    );
  }
}

/**
 * Deactivate, not delete (lib/departments/actions.ts): people point at
 * departments, and past records keep saying which one someone was in.
 */
export async function DELETE(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, GUARD);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const id = req.nextUrl.searchParams.get("id");

    if (!id || !isUuid(id)) {
      return NextResponse.json({ ok: false, error: "Department ID is required." }, { status: 400 });
    }

    const dept = await db.department.findFirst({
      where: { id, tenantId },
      include: { _count: { select: { members: true } } },
    });

    if (!dept) {
      return NextResponse.json({ ok: false, error: "Department not found." }, { status: 404 });
    }

    await db.department.update({
      where: { id: dept.id },
      data: { isActive: false },
    });

    await recordAuditEvent(session, {
      action: "department.deactivated",
      entityType: "department",
      entityId: dept.id,
      metadata: { membersAffected: dept._count.members },
    });

    return NextResponse.json({
      ok: true,
      message:
        dept._count.members > 0
          ? `Department "${dept.name}" deactivated (${dept._count.members} assigned members preserved).`
          : `Department "${dept.name}" switched off.`,
    });
  } catch (err: unknown) {
    console.error("[api/v1/departments DELETE]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't remove that department. Try again." },
      { status: 500 }
    );
  }
}
