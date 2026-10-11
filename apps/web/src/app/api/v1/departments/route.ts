import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Mobile Departments API (GET, POST, DELETE /api/v1/departments)
 * Connected directly to live PostgreSQL database (departments & tenant_memberships).
 */
export async function GET(req: NextRequest) {
  try {
    const db = getDb();
    const headerEmail = req.headers.get("x-user-email");
    const headerUserId = req.headers.get("x-user-id");
    const headerTenantId = req.headers.get("x-tenant-id");

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    let tenantId: string | null = isUuid(headerTenantId) ? headerTenantId : null;

    if (!tenantId && (headerEmail || headerUserId)) {
      const user = await db.user.findFirst({
        where: headerEmail
          ? { email: { equals: headerEmail, mode: "insensitive" } }
          : isUuid(headerUserId)
            ? { id: headerUserId! }
            : undefined,
        include: { memberships: { take: 1 } },
      }).catch(() => null);
      tenantId = user?.memberships?.[0]?.tenantId ?? null;
    }

    if (!tenantId) {
      tenantId = "19cc363d-f16f-4f4d-a6ea-102e336e24d9";
    }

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

    // 2. Fetch active candidate heads in this tenant
    const activeMembers = await db.tenantMembership.findMany({
      where: { tenantId, status: "ACTIVE" },
      include: {
        user: true,
        role: true,
      },
      orderBy: { createdAt: "asc" },
    });

    const candidates = activeMembers.map((m) => ({
      id: m.id,
      name: m.user.displayName,
      email: m.user.email,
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
      headEmail: d.head?.user.email ?? null,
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
    const message = err instanceof Error ? err.message : "Failed to load departments";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const db = getDb();
    const headerEmail = req.headers.get("x-user-email");
    const headerUserId = req.headers.get("x-user-id");
    const headerTenantId = req.headers.get("x-tenant-id");

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    let tenantId: string | null = isUuid(headerTenantId) ? headerTenantId : null;

    if (!tenantId && (headerEmail || headerUserId)) {
      const user = await db.user.findFirst({
        where: headerEmail
          ? { email: { equals: headerEmail, mode: "insensitive" } }
          : isUuid(headerUserId)
            ? { id: headerUserId! }
            : undefined,
        include: { memberships: { take: 1 } },
      }).catch(() => null);
      tenantId = user?.memberships?.[0]?.tenantId ?? null;
    }

    if (!tenantId) {
      tenantId = "19cc363d-f16f-4f4d-a6ea-102e336e24d9";
    }

    const body = await req.json().catch(() => ({}));
    const { name, headId, lead } = body;

    const trimmedName = typeof name === "string" ? name.trim() : "";
    if (!trimmedName) {
      return NextResponse.json(
        { ok: false, error: "Department name is required." },
        { status: 400 }
      );
    }

    // Resolve headId if candidate name was provided
    let resolvedHeadId: string | null = isUuid(headId) ? headId : null;
    if (!resolvedHeadId && lead && typeof lead === "string" && lead !== "Unassigned") {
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
    const message = err instanceof Error ? err.message : "Failed to create department";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const db = getDb();
    const id = req.nextUrl.searchParams.get("id");

    if (!id) {
      return NextResponse.json({ ok: false, error: "Department ID is required." }, { status: 400 });
    }

    const headerEmail = req.headers.get("x-user-email");
    const headerUserId = req.headers.get("x-user-id");
    const headerTenantId = req.headers.get("x-tenant-id");

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    let tenantId: string | null = isUuid(headerTenantId) ? headerTenantId : null;

    if (!tenantId && (headerEmail || headerUserId)) {
      const user = await db.user.findFirst({
        where: headerEmail
          ? { email: { equals: headerEmail, mode: "insensitive" } }
          : isUuid(headerUserId)
            ? { id: headerUserId! }
            : undefined,
        include: { memberships: { take: 1 } },
      }).catch(() => null);
      tenantId = user?.memberships?.[0]?.tenantId ?? null;
    }

    if (!tenantId) {
      tenantId = "19cc363d-f16f-4f4d-a6ea-102e336e24d9";
    }

    const dept = await db.department.findFirst({
      where: { id, tenantId },
      include: { _count: { select: { members: true } } },
    });

    if (!dept) {
      return NextResponse.json({ ok: false, error: "Department not found." }, { status: 404 });
    }

    // If members are attached, deactivate so history is preserved
    if (dept._count.members > 0) {
      await db.department.update({
        where: { id: dept.id },
        data: { isActive: false },
      });
      return NextResponse.json({
        ok: true,
        message: `Department "${dept.name}" deactivated (${dept._count.members} assigned members preserved).`,
      });
    }

    // If no members, completely remove
    await db.department.delete({
      where: { id: dept.id },
    });

    return NextResponse.json({
      ok: true,
      message: `Department "${dept.name}" deleted successfully.`,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to delete department";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
