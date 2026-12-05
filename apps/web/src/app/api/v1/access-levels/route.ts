import { NextRequest, NextResponse } from "next/server";
import { ROLE_PICKER_ORDER, isPermissionBuilt } from "@/lib/catalog";
import { rankLabel, rankOfRole, roleRankFn } from "@/lib/roles/rank";
import { recordAuditEvent } from "@/lib/audit";
import { matrixRequest, mergePermissions, roleEditRefusal } from "@/lib/roles/policy";

export const dynamic = "force-dynamic";

/**
 * Mobile Access Levels & Permissions API (GET & PATCH /api/v1/access-levels)
 * Connected directly to live PostgreSQL database (roles, permissions, role_permissions).
 *
 * Same guard as the web's Roles screen and save action (admin/roles/page.tsx,
 * lib/roles/actions.ts): EMPLOYEES module + roles.manage, and the rules in
 * lib/roles/policy.ts for which level and which permissions may move.
 */
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";

export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES", requiredPermission: "roles.manage" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const tenantId = auth.session.tenant.id;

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

    // 2. The permissions the matrix offers (catalog GRANTABLE_PERMISSIONS)
    const allPermissions = (
      await db.permission.findMany({
        orderBy: { key: "asc" },
      })
    ).filter((p) => isPermissionBuilt(p.key));

    // Sort roles in standard order of hierarchy
    const sortedRoles = [...roles].sort((a, b) => {
      const idxA = ROLE_PICKER_ORDER.indexOf(a.key);
      const idxB = ROLE_PICKER_ORDER.indexOf(b.key);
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
      rank: rankOfRole(r),
      // Custom levels only: the built-in level they rank like (shown where they are edited).
      ranksLike: r.isSystem ? null : rankLabel(rankOfRole(r)),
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
    console.error("[api/v1/access-levels GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load access levels. Try again." },
      { status: 500 }
    );
  }
}

/** Switch one permission on or off for one access level. */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES", requiredPermission: "roles.manage" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const body = await req.json().catch(() => ({}));
    const { roleId, permissionId, permissionKey, enable } = body;

    if (!roleId || !isUuid(roleId)) {
      return NextResponse.json({ ok: false, error: "Valid role ID is required." }, { status: 400 });
    }

    const role = await db.role.findFirst({
      where: { id: roleId, tenantId },
      include: { permissions: { include: { permission: true } } },
    });

    if (!role) {
      return NextResponse.json({ ok: false, error: "Role not found." }, { status: 404 });
    }

    // Owner role never; not your own level; nothing at or above you.
    const refusal = roleEditRefusal({
      actorRoleKey: session.membership.roleKey,
      actorRoleId: auth.membership.roleId,
      role: { id: role.id, key: role.key, name: role.name },
      rank: await roleRankFn(db, tenantId),
    });
    if (refusal) {
      return NextResponse.json({ ok: false, error: refusal }, { status: 403 });
    }

    // Resolve the permission key (the catalog is global, not per tenant).
    let key: string | null = typeof permissionKey === "string" ? permissionKey : null;
    if (!key && isUuid(permissionId)) {
      const p = await db.permission.findUnique({ where: { id: permissionId } });
      key = p?.key ?? null;
    }
    if (!key || !isPermissionBuilt(key)) {
      return NextResponse.json({ ok: false, error: "Valid permission is required." }, { status: 400 });
    }

    const before = role.permissions.map((rp) => rp.permission.key).sort();
    const wanted = enable ? [...before, key] : before.filter((k) => k !== key);
    // As on the web: only matrix permissions, and only ones you hold yourself.
    const merged = mergePermissions({
      current: before,
      requested: matrixRequest({ current: before, requested: wanted }),
      mine: session.permissions as ReadonlySet<string>,
    });

    const permissions = await db.permission.findMany({ where: { key: { in: merged } } });
    const after = permissions.map((p) => p.key).sort();
    if (after.join() === before.join()) {
      const held = session.permissions.has(key as never);
      return NextResponse.json(
        {
          ok: false,
          error: held ? "Nothing changed." : "You can only give or remove permissions you hold yourself.",
        },
        { status: held ? 400 : 403 }
      );
    }

    const affected = await db.tenantMembership.count({
      where: { tenantId, roleId: role.id, status: "ACTIVE" },
    });

    await db.$transaction([
      db.rolePermission.deleteMany({ where: { roleId: role.id } }),
      db.rolePermission.createMany({
        data: permissions.map((permission) => ({
          roleId: role.id,
          permissionId: permission.id,
        })),
      }),
    ]);

    await recordAuditEvent(session, {
      action: "role.permissions_changed",
      entityType: "role",
      entityId: role.id,
      before: { permissions: before },
      after: {
        permissions: after,
        added: after.filter((k) => !before.includes(k)),
        removed: before.filter((k) => !after.includes(k)),
        affectedUsers: affected,
      },
    });

    return NextResponse.json({
      ok: true,
      message: `Role permissions for "${role.name}" updated.`,
    });
  } catch (err: unknown) {
    console.error("[api/v1/access-levels PATCH]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't update that access level. Try again." },
      { status: 500 }
    );
  }
}
