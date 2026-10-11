import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { ROLE_PICKER_ORDER, privilegeRank } from "@/lib/catalog";

export const dynamic = "force-dynamic";

/**
 * Mobile Designations & Roles API (GET, POST, PATCH, DELETE /api/v1/designations)
 * Connected directly to live PostgreSQL database (designations & roles).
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

    // 1. Fetch all live designations with their assigned role and member counts
    const designations = await db.designation.findMany({
      where: { tenantId },
      include: {
        role: true,
        _count: {
          select: {
            memberships: {
              where: { status: { in: ["ACTIVE", "INVITED"] } },
            },
          },
        },
      },
      orderBy: [
        { isActive: "desc" },
        { name: "asc" },
      ],
    });

    // 2. Fetch all system and tenant roles (access levels)
    const roles = await db.role.findMany({
      where: { tenantId },
      orderBy: { createdAt: "asc" },
    });

    // Sort roles by standard privilege order
    const sortedRoles = [...roles].sort((a, b) => {
      const idxA = ROLE_PICKER_ORDER.indexOf(a.key as any);
      const idxB = ROLE_PICKER_ORDER.indexOf(b.key as any);
      const posA = idxA === -1 ? 99 : idxA;
      const posB = idxB === -1 ? 99 : idxB;
      return posA - posB;
    });

    const formattedDesignations = designations.map((d) => ({
      id: d.id,
      name: d.name,
      roleId: d.roleId,
      roleName: d.role.name,
      roleKey: d.role.key,
      roleDescription: d.role.description ?? "",
      count: d._count.memberships,
      headcount: d._count.memberships,
      enabled: d.isActive,
      isActive: d.isActive,
      createdAt: d.createdAt.toISOString(),
    }));

    const formattedRoles = sortedRoles.map((r) => ({
      id: r.id,
      name: r.name,
      key: r.key,
      description: r.description ?? "",
      rank: privilegeRank(r.key),
    }));

    return NextResponse.json({
      ok: true,
      data: formattedDesignations,
      designations: formattedDesignations,
      roles: formattedRoles,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load designations";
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
    const { id, name, title, roleId, accessLevel } = body;

    const trimmedName = typeof name === "string" ? name.trim() : typeof title === "string" ? title.trim() : "";
    if (!trimmedName) {
      return NextResponse.json(
        { ok: false, error: "Designation title is required." },
        { status: 400 }
      );
    }

    // Resolve roleId
    let resolvedRoleId = isUuid(roleId) ? roleId : null;
    if (!resolvedRoleId && accessLevel) {
      const cleanAccess = String(accessLevel).replace(" access", "").trim().toLowerCase();
      const matchedRole = await db.role.findFirst({
        where: {
          tenantId,
          OR: [
            { name: { equals: cleanAccess, mode: "insensitive" } },
            { key: { equals: cleanAccess.toUpperCase().replace(/\s+/g, "_") } },
          ],
        },
      });
      if (matchedRole) resolvedRoleId = matchedRole.id;
    }

    // Fallback to Employee role if not provided
    if (!resolvedRoleId) {
      const defaultRole = await db.role.findFirst({
        where: { tenantId, key: "EMPLOYEE" },
      });
      resolvedRoleId = defaultRole?.id ?? null;
    }

    if (!resolvedRoleId) {
      return NextResponse.json(
        { ok: false, error: "Valid access level / role is required." },
        { status: 400 }
      );
    }

    // If editing existing designation
    if (id && isUuid(id)) {
      const existing = await db.designation.findFirst({
        where: { id, tenantId },
      });
      if (!existing) {
        return NextResponse.json({ ok: false, error: "Designation not found." }, { status: 404 });
      }

      // Check name uniqueness if changed
      if (existing.name.toLowerCase() !== trimmedName.toLowerCase()) {
        const clash = await db.designation.findFirst({
          where: {
            tenantId,
            name: { equals: trimmedName, mode: "insensitive" },
            id: { not: id },
          },
        });
        if (clash) {
          return NextResponse.json(
            { ok: false, error: `You already have a designation called "${trimmedName}".` },
            { status: 409 }
          );
        }
      }

      const updated = await db.designation.update({
        where: { id },
        data: {
          name: trimmedName,
          roleId: resolvedRoleId,
        },
        include: {
          role: true,
          _count: { select: { memberships: { where: { status: { in: ["ACTIVE", "INVITED"] } } } } },
        },
      });

      return NextResponse.json({
        ok: true,
        message: `Designation "${updated.name}" updated.`,
        designation: {
          id: updated.id,
          name: updated.name,
          roleId: updated.roleId,
          roleName: updated.role.name,
          roleKey: updated.role.key,
          headcount: updated._count.memberships,
          enabled: updated.isActive,
          isActive: updated.isActive,
        },
      });
    }

    // Creating new designation
    const clash = await db.designation.findFirst({
      where: {
        tenantId,
        name: { equals: trimmedName, mode: "insensitive" },
      },
    });

    if (clash) {
      if (clash.isActive) {
        return NextResponse.json(
          { ok: false, error: `A designation called "${trimmedName}" already exists.` },
          { status: 409 }
        );
      }
      // Reactivate previously deactivated designation
      const reactivated = await db.designation.update({
        where: { id: clash.id },
        data: { isActive: true, roleId: resolvedRoleId },
        include: { role: true, _count: { select: { memberships: true } } },
      });
      return NextResponse.json({
        ok: true,
        message: `Designation "${reactivated.name}" restored with ${reactivated.role.name} access.`,
        designation: {
          id: reactivated.id,
          name: reactivated.name,
          roleId: reactivated.roleId,
          roleName: reactivated.role.name,
          roleKey: reactivated.role.key,
          headcount: reactivated._count.memberships,
          enabled: reactivated.isActive,
          isActive: reactivated.isActive,
        },
      });
    }

    const created = await db.designation.create({
      data: {
        tenantId,
        name: trimmedName,
        roleId: resolvedRoleId,
        isActive: true,
      },
      include: {
        role: true,
        _count: { select: { memberships: true } },
      },
    });

    return NextResponse.json({
      ok: true,
      message: `Designation "${created.name}" created with ${created.role.name} access.`,
      designation: {
        id: created.id,
        name: created.name,
        roleId: created.roleId,
        roleName: created.role.name,
        roleKey: created.role.key,
        headcount: created._count.memberships,
        enabled: created.isActive,
        isActive: created.isActive,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to save designation";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const db = getDb();
    const body = await req.json().catch(() => ({}));
    const { id, active, enabled } = body;

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    if (!id || !isUuid(id)) {
      return NextResponse.json({ ok: false, error: "Valid designation ID is required." }, { status: 400 });
    }

    const nextActive = typeof active === "boolean" ? active : typeof enabled === "boolean" ? enabled : true;

    const designation = await db.designation.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            memberships: {
              where: { status: { in: ["ACTIVE", "INVITED"] } },
            },
          },
        },
      },
    });

    if (!designation) {
      return NextResponse.json({ ok: false, error: "Designation not found." }, { status: 404 });
    }

    // Safety check: Cannot turn off a designation if employees currently hold it
    if (!nextActive && designation._count.memberships > 0) {
      return NextResponse.json(
        {
          ok: false,
          error: `${designation._count.memberships} ${
            designation._count.memberships === 1 ? "person has" : "people have"
          } this designation. Reassign them before turning it off.`,
        },
        { status: 400 }
      );
    }

    const updated = await db.designation.update({
      where: { id },
      data: { isActive: nextActive },
      include: { role: true },
    });

    return NextResponse.json({
      ok: true,
      message: `Designation "${updated.name}" is now ${nextActive ? "turned on" : "turned off"}.`,
      designation: {
        id: updated.id,
        name: updated.name,
        roleId: updated.roleId,
        roleName: updated.role.name,
        isActive: updated.isActive,
        enabled: updated.isActive,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to toggle designation";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const db = getDb();
    const id = req.nextUrl.searchParams.get("id");

    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    if (!id || !isUuid(id)) {
      return NextResponse.json({ ok: false, error: "Valid designation ID is required." }, { status: 400 });
    }

    const designation = await db.designation.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            memberships: {
              where: { status: { in: ["ACTIVE", "INVITED"] } },
            },
          },
        },
      },
    });

    if (!designation) {
      return NextResponse.json({ ok: false, error: "Designation not found." }, { status: 404 });
    }

    if (designation._count.memberships > 0) {
      // Soft-turn off rather than breaking foreign keys
      await db.designation.update({
        where: { id },
        data: { isActive: false },
      });
      return NextResponse.json({
        ok: true,
        message: `Designation "${designation.name}" deactivated (${designation._count.memberships} historical records preserved).`,
      });
    }

    await db.designation.delete({
      where: { id },
    });

    return NextResponse.json({
      ok: true,
      message: `Designation "${designation.name}" removed successfully.`,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to delete designation";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
