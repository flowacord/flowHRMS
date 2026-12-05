import { NextRequest, NextResponse } from "next/server";
import { designationSchema, fieldErrors } from "@flowhrms/validation";
import { ROLE_PICKER_ORDER } from "@/lib/catalog";
import { GIVE_REFUSAL, MANAGE_REFUSAL, lacksRolePermissions, rankOfRole, roleRankFn } from "@/lib/roles/rank";
import { recordAuditEvent } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * Mobile Designations & Roles API (GET, POST, PATCH, DELETE /api/v1/designations)
 * Connected directly to live PostgreSQL database (designations & roles).
 *
 * Same rules as the web (lib/designations/actions.ts): EMPLOYEES module +
 * employees.manage; never a designation with more access than your own;
 * changing the access of one people hold needs roles.manage, not yourself,
 * and never leaves the company without an owner.
 */
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";

const GUARD = { module: "EMPLOYEES", requiredPermission: "employees.manage" } as const;

export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, GUARD);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const tenantId = auth.session.tenant.id;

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
      include: { permissions: { select: { permission: { select: { key: true } } } } },
      orderBy: { createdAt: "asc" },
    });

    // Sort roles by standard privilege order
    const sortedRoles = [...roles].sort((a, b) => {
      const idxA = ROLE_PICKER_ORDER.indexOf(a.key);
      const idxB = ROLE_PICKER_ORDER.indexOf(b.key);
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
      rank: rankOfRole(r),
    }));

    return NextResponse.json({
      ok: true,
      data: formattedDesignations,
      designations: formattedDesignations,
      roles: formattedRoles,
    });
  } catch (err: unknown) {
    console.error("[api/v1/designations GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load designations. Try again." },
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
    const rank = await roleRankFn(db, tenantId);
    const myRank = rank(session.membership.roleKey);
    const me = { roleKey: session.membership.roleKey, permissions: session.permissions };

    const body = await req.json().catch(() => ({}));
    const { id, name, title, roleId, accessLevel } = body;

    // The web's name rule (@flowhrms/validation designationSchema); older
    // app builds send it as "title".
    const named = designationSchema
      .pick({ name: true })
      .safeParse({ name: typeof name === "string" ? name : title });
    if (!named.success) {
      return NextResponse.json(
        { ok: false, error: named.error.issues[0]?.message, fieldErrors: fieldErrors(named.error) },
        { status: 400 }
      );
    }
    const trimmedName = named.data.name;

    // Resolve the role — always within this company.
    let role = isUuid(roleId)
      ? await db.role.findFirst({ where: { id: roleId, tenantId } })
      : null;
    if (isUuid(roleId) && !role) {
      return NextResponse.json(
        { ok: false, error: "That access level is no longer available." },
        { status: 400 }
      );
    }
    if (!role && accessLevel) {
      const cleanAccess = String(accessLevel).replace(" access", "").trim().toLowerCase();
      role = await db.role.findFirst({
        where: {
          tenantId,
          OR: [
            { name: { equals: cleanAccess, mode: "insensitive" } },
            { key: { equals: cleanAccess.toUpperCase().replace(/\s+/g, "_") } },
          ],
        },
      });
    }
    // Fallback to Employee role if not provided
    if (!role) {
      role = await db.role.findFirst({ where: { tenantId, key: "EMPLOYEE" } });
    }
    if (!role) {
      return NextResponse.json(
        { ok: false, error: "Valid access level / role is required." },
        { status: 400 }
      );
    }
    if (lacksRolePermissions(rank, me, role.key)) {
      return NextResponse.json({ ok: false, error: GIVE_REFUSAL }, { status: 403 });
    }
    if (rank(role.key) > myRank) {
      return NextResponse.json(
        { ok: false, error: `You can't create a designation with more access than your own. ${role.name} is above you.` },
        { status: 403 }
      );
    }

    // If editing existing designation
    if (id && isUuid(id)) {
      const existing = await db.designation.findFirst({
        where: { id, tenantId },
        include: { role: true },
      });
      if (!existing) {
        return NextResponse.json({ ok: false, error: "Designation not found." }, { status: 404 });
      }
      if (lacksRolePermissions(rank, me, existing.role.key)) {
        return NextResponse.json({ ok: false, error: MANAGE_REFUSAL }, { status: 403 });
      }
      if (rank(existing.role.key) > myRank) {
        return NextResponse.json(
          { ok: false, error: `Only someone with ${existing.role.name} access or more can change ${existing.name}.` },
          { status: 403 }
        );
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

      const accessChanges = existing.roleId !== role.id;
      const holders = await db.tenantMembership.findMany({
        where: { tenantId, designationId: existing.id, status: { in: ["ACTIVE", "INVITED"] } },
        select: { id: true, userId: true },
      });

      if (accessChanges && holders.length > 0) {
        if (!session.permissions.has("roles.manage")) {
          return NextResponse.json(
            {
              ok: false,
              error: `${holders.length} ${holders.length === 1 ? "person has" : "people have"} this designation, so changing its access changes theirs. Only someone who manages access levels can do that.`,
            },
            { status: 403 }
          );
        }
        if (holders.some((h) => h.userId === session.user.id)) {
          return NextResponse.json(
            { ok: false, error: "You hold this designation, so you can't change its access. Ask another owner or admin." },
            { status: 403 }
          );
        }
        if (existing.role.key === "OWNER" && role.key !== "OWNER") {
          const otherOwners = await db.tenantMembership.count({
            where: {
              tenantId,
              status: "ACTIVE",
              role: { key: "OWNER" },
              id: { notIn: holders.map((h) => h.id) },
            },
          });
          if (otherOwners === 0) {
            return NextResponse.json(
              { ok: false, error: "That would leave the company with no owner. Make someone else an owner first." },
              { status: 409 }
            );
          }
        }
      }

      const newRoleId = role.id;
      await db.$transaction(async (tx) => {
        await tx.designation.update({ where: { id: existing.id }, data: { name: trimmedName, roleId: newRoleId } });
        await tx.tenantMembership.updateMany({
          where: { tenantId, designationId: existing.id },
          data: { designation: trimmedName, ...(accessChanges ? { roleId: newRoleId } : {}) },
        });
      });

      await recordAuditEvent(session, {
        action: accessChanges ? "designation.access_changed" : "designation.renamed",
        entityType: "designation",
        entityId: existing.id,
        before: { name: existing.name, access: existing.role.key },
        after: { name: trimmedName, access: role.key },
        metadata: { holders: holders.length },
      });

      return NextResponse.json({
        ok: true,
        message: `Designation "${trimmedName}" updated.`,
        designation: {
          id: existing.id,
          name: trimmedName,
          roleId: role.id,
          roleName: role.name,
          roleKey: role.key,
          headcount: holders.length,
          enabled: existing.isActive,
          isActive: existing.isActive,
        },
      });
    }

    // Creating new designation
    const clash = await db.designation.findFirst({
      where: {
        tenantId,
        name: { equals: trimmedName, mode: "insensitive" },
      },
      include: { role: true },
    });

    if (clash) {
      if (clash.isActive) {
        return NextResponse.json(
          { ok: false, error: `A designation called "${trimmedName}" already exists.` },
          { status: 409 }
        );
      }
      if (lacksRolePermissions(rank, me, clash.role.key)) {
        return NextResponse.json({ ok: false, error: MANAGE_REFUSAL }, { status: 403 });
      }
      if (rank(clash.role.key) > myRank) {
        return NextResponse.json(
          { ok: false, error: `Only someone with ${clash.role.name} access or more can change ${clash.name}.` },
          { status: 403 }
        );
      }
      // Reactivate previously deactivated designation
      const reactivated = await db.designation.update({
        where: { id: clash.id },
        data: { isActive: true, roleId: role.id },
        include: { role: true, _count: { select: { memberships: true } } },
      });
      await recordAuditEvent(session, {
        action: "designation.turned_on",
        entityType: "designation",
        entityId: reactivated.id,
        before: { access: clash.role.key, isActive: false },
        after: { name: reactivated.name, access: reactivated.role.key, isActive: true },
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
        roleId: role.id,
        isActive: true,
      },
      include: {
        role: true,
        _count: { select: { memberships: true } },
      },
    });

    await recordAuditEvent(session, {
      action: "designation.created",
      entityType: "designation",
      entityId: created.id,
      after: { name: created.name, access: created.role.key },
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
    console.error("[api/v1/designations POST]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't save that designation. Try again." },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, GUARD);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const body = await req.json().catch(() => ({}));
    const { id, active, enabled } = body;

    if (!id || !isUuid(id)) {
      return NextResponse.json({ ok: false, error: "Valid designation ID is required." }, { status: 400 });
    }

    const nextActive = typeof active === "boolean" ? active : typeof enabled === "boolean" ? enabled : true;

    const designation = await db.designation.findFirst({
      where: { id, tenantId },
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
      where: { id: designation.id },
      data: { isActive: nextActive },
      include: { role: true },
    });

    await recordAuditEvent(session, {
      action: nextActive ? "designation.turned_on" : "designation.turned_off",
      entityType: "designation",
      entityId: updated.id,
      after: { name: updated.name, isActive: nextActive },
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
    console.error("[api/v1/designations PATCH]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't change that designation. Try again." },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, GUARD);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const id = req.nextUrl.searchParams.get("id");

    if (!id || !isUuid(id)) {
      return NextResponse.json({ ok: false, error: "Valid designation ID is required." }, { status: 400 });
    }

    const designation = await db.designation.findFirst({
      where: { id, tenantId },
      include: {
        role: true,
        _count: {
          select: {
            memberships: true,
          },
        },
      },
    });

    if (!designation) {
      return NextResponse.json({ ok: false, error: "Designation not found." }, { status: 404 });
    }
    const rank = await roleRankFn(db, tenantId);
    if (
      lacksRolePermissions(rank, { roleKey: session.membership.roleKey, permissions: session.permissions }, designation.role.key)
    ) {
      return NextResponse.json({ ok: false, error: MANAGE_REFUSAL }, { status: 403 });
    }
    if (rank(designation.role.key) > rank(session.membership.roleKey)) {
      return NextResponse.json(
        { ok: false, error: `Only someone with ${designation.role.name} access or more can remove ${designation.name}.` },
        { status: 403 }
      );
    }

    // As on the web: only when nobody holds it.
    const holders = await db.tenantMembership.count({
      where: { tenantId, designationId: designation.id, status: { in: ["ACTIVE", "INVITED"] } },
    });
    if (holders > 0) {
      return NextResponse.json(
        {
          ok: false,
          error: `${holders} ${holders === 1 ? "person has" : "people have"} this designation. Give them another one first.`,
        },
        { status: 400 }
      );
    }

    if (designation._count.memberships > 0) {
      // People who have left still point at it: turn it off, keep their history.
      await db.designation.update({
        where: { id: designation.id },
        data: { isActive: false },
      });
      await recordAuditEvent(session, {
        action: "designation.turned_off",
        entityType: "designation",
        entityId: designation.id,
        after: { name: designation.name, isActive: false },
      });
      return NextResponse.json({
        ok: true,
        message: `Designation "${designation.name}" deactivated (${designation._count.memberships} historical records preserved).`,
      });
    }

    await db.designation.delete({
      where: { id: designation.id },
    });
    await recordAuditEvent(session, {
      action: "designation.deleted",
      entityType: "designation",
      entityId: designation.id,
      before: { name: designation.name, access: designation.role.key },
    });

    return NextResponse.json({
      ok: true,
      message: `Designation "${designation.name}" removed successfully.`,
    });
  } catch (err: unknown) {
    console.error("[api/v1/designations DELETE]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't remove that designation. Try again." },
      { status: 500 }
    );
  }
}
