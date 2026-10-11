import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { ROLE_PICKER_ORDER, privilegeRank } from "@/lib/catalog";

export const dynamic = "force-dynamic";

/**
 * Mobile Access Levels & Permissions API (GET & PATCH /api/v1/access-levels)
 * Connected directly to live PostgreSQL database (roles, permissions, role_permissions).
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

    // 1. Fetch all roles with their permissions and member counts
    const roles = await db.role.findMany({
      where: { tenantId },
      include: {
        permissions: {
          include: { permission: true },
        },
        _count: {
          select: {
            memberships: {
              where: { status: { in: ["ACTIVE", "INVITED"] } },
            },
            designations: {
              where: { isActive: true },
            },
          },
        },
      },
    });

    // 2. Fetch all platform permissions
    const allPermissions = await db.permission.findMany({
      orderBy: { key: "asc" },
    });

    // Sort roles in standard order of hierarchy
    const sortedRoles = [...roles].sort((a, b) => {
      const idxA = ROLE_PICKER_ORDER.indexOf(a.key as any);
      const idxB = ROLE_PICKER_ORDER.indexOf(b.key as any);
      const posA = idxA === -1 ? 99 : idxA;
      const posB = idxB === -1 ? 99 : idxB;
      return posA - posB;
    });

    const getScope = (key: string) => {
      switch (key) {
        case "OWNER":
          return "Entire Workspace";
        case "SUPER_ADMIN":
          return "All Operations";
        case "ADMIN":
          return "Company Operations";
        case "HR":
          return "All Employees";
        case "MANAGER":
          return "Direct Reports";
        case "TEAM_LEADER":
          return "Assigned Shift";
        case "EMPLOYEE":
          return "Own Records";
        case "VIEWER":
          return "Read-Only Scope";
        default:
          return "Custom Scope";
      }
    };

    const formattedRoles = sortedRoles.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      description: r.description ?? "",
      scope: getScope(r.key),
      rank: privilegeRank(r.key),
      isSystem: r.isSystem,
      memberCount: r._count.memberships,
      designationCount: r._count.designations,
      permissionCount: r.permissions.length,
      permissions: r.permissions.map((rp) => ({
        id: rp.permission.id,
        key: rp.permission.key,
        name: rp.permission.name,
        description: rp.permission.description ?? "",
        isSensitive: rp.permission.isSensitive,
      })),
    }));

    return NextResponse.json({
      ok: true,
      data: {
        roles: formattedRoles,
        allPermissions: allPermissions.map((p) => ({
          id: p.id,
          key: p.key,
          name: p.name,
          description: p.description ?? "",
          isSensitive: p.isSensitive,
        })),
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load access levels";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const db = getDb();
    const body = await req.json().catch(() => ({}));
    const { roleId, permissionId, permissionKey, enable } = body;

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    if (!roleId || !isUuid(roleId)) {
      return NextResponse.json({ ok: false, error: "Valid role ID is required." }, { status: 400 });
    }

    const role = await db.role.findUnique({
      where: { id: roleId },
    });

    if (!role) {
      return NextResponse.json({ ok: false, error: "Role not found." }, { status: 404 });
    }

    if (role.key === "OWNER") {
      return NextResponse.json(
        { ok: false, error: "The Owner role holds all permissions and cannot be modified." },
        { status: 403 }
      );
    }

    // Resolve permission
    let permId = isUuid(permissionId) ? permissionId : null;
    if (!permId && permissionKey) {
      const p = await db.permission.findUnique({ where: { key: permissionKey } });
      if (p) permId = p.id;
    }

    if (!permId) {
      return NextResponse.json({ ok: false, error: "Valid permission is required." }, { status: 400 });
    }

    if (enable) {
      await db.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId,
            permissionId: permId,
          },
        },
        create: {
          roleId,
          permissionId: permId,
        },
        update: {},
      });
    } else {
      await db.rolePermission.deleteMany({
        where: {
          roleId,
          permissionId: permId,
        },
      });
    }

    return NextResponse.json({
      ok: true,
      message: `Role permissions for "${role.name}" updated.`,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to update role permissions";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
