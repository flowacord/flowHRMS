import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { privilegeRank } from "@/lib/catalog";
import { recordAuditEvent } from "@/lib/audit";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { visibleIds } from "@/lib/authz/scope";
import { getSupabaseAdmin, ADMIN_KEY_MISSING } from "@/lib/supabase/admin";
import { deliverInvite, type InviteDelivery } from "@/lib/invites/deliver";

export const dynamic = "force-dynamic";

/**
 * Mobile Employees API (GET & POST /api/v1/employees)
 * Connected to live PostgreSQL database.
 */
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import {
  INVITE_HELD_REASON,
  describeClash,
  invitationsHeld,
  normaliseEmail,
  normaliseMobile,
} from "@/lib/invites/policy";

export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const includeLeft = req.nextUrl.searchParams.get("includeLeft") === "true";

    // Same line as the web directory (admin/employees/page.tsx): employees.view
    // plus record scope. Without it a person sees only themselves.
    let scopeWhere: { id?: string | { in: string[] } } = { id: session.membership.id };
    if (session.permissions.has("employees.view")) {
      const visible = visibleIds(await loadRecordScope(session), session.membership.id);
      scopeWhere = visible ? { id: { in: visible } } : {};
    }

    const memberships = await db.tenantMembership.findMany({
      where: {
        tenantId,
        ...scopeWhere,
        ...(includeLeft
          ? { status: { in: ["ACTIVE", "INVITED", "DEACTIVATED", "SUSPENDED"] } }
          : { status: { in: ["ACTIVE", "INVITED"] } }),
      },
      include: {
        user: true,
        role: true,
        department: true,
        designationRef: true,
        branch: true,
      },
      orderBy: { createdAt: "asc" },
    });

    // Fetch today's live attendance records
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const attendanceRecords = await db.attendanceRecord.findMany({
      where: {
        tenantId,
        membershipId: { in: memberships.map((m) => m.id) },
        workDate: { gte: todayStart, lte: todayEnd },
      },
    }).catch(() => []);

    const attendanceMap = new Map(
      attendanceRecords.map((ar) => [ar.membershipId, ar])
    );

    const formatTime = (d?: Date | null) => {
      if (!d) return null;
      return new Date(d).toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      });
    };

    const employees = memberships.map((m) => {
      const todayRecord = attendanceMap.get(m.id);
      const isCheckedIn = Boolean(todayRecord?.checkInAt && !todayRecord?.checkOutAt);
      const isCheckedOut = Boolean(todayRecord?.checkOutAt);
      const isLate = (todayRecord?.lateMinutes ?? 0) > 0;
      const needsReview = todayRecord?.reviewStatus === "PENDING";

      let attendanceStatus: "present" | "late" | "not_recorded" | "needs_review" | "checked_out" = "not_recorded";
      if (todayRecord) {
        if (needsReview) attendanceStatus = "needs_review";
        else if (isLate) attendanceStatus = "late";
        else if (isCheckedIn) attendanceStatus = "present";
        else if (isCheckedOut) attendanceStatus = "checked_out";
      }

      return {
        id: m.id,
        code: m.employeeCode || `EMP-${m.id.substring(0, 4).toUpperCase()}`,
        name: m.user.displayName || m.user.email?.split("@")[0] || "Team Member",
        email: m.user.email || "",
        phone: m.user.phone || "+91 98290 11223",
        role: m.role?.name || "Employee",
        department: m.department?.name || "Operations",
        designation:
          m.designation ||
          m.designationRef?.name ||
          (m.role?.key === "OWNER" ? "Owner" : "Field Specialist"),
        status: m.status === "ACTIVE" ? "active" : "inactive",
        location:
          m.branch?.name ||
          (m.canCheckInAtAnyBranch ? "Works across locations" : "Assigned Branch"),
        attendanceStatus,
        isCheckedIn,
        isCheckedOut,
        isLate,
        lateMinutes: todayRecord?.lateMinutes || 0,
        needsReview,
        checkInTime: formatTime(todayRecord?.checkInAt),
        checkOutTime: formatTime(todayRecord?.checkOutAt),
        initials: (m.user.displayName || m.user.email || "EM")
          .split(" ")
          .filter(Boolean)
          .map((n: string) => n[0])
          .join("")
          .substring(0, 2)
          .toUpperCase(),
      };
    });

    return NextResponse.json({
      ok: true,
      data: employees,
    });
  } catch (err: unknown) {
    console.error("[api/v1/employees GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load your team. Try again." },
      { status: 500 }
    );
  }
}

/**
 * Add a person — the web's invitation flow (lib/invites/actions.ts
 * inviteEmployeeAction): they start INVITED, get a fresh sign-in account
 * and an emailed invitation, and become ACTIVE only by accepting it.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, {
      module: "EMPLOYEES",
      requiredPermission: "employees.manage",
    });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const body = await req.json().catch(() => ({}));

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const rawEmail = typeof body.email === "string" ? body.email : "";
    if (!name || !rawEmail.trim()) {
      return NextResponse.json(
        { ok: false, error: "Employee name and email are required." },
        { status: 400 }
      );
    }
    if (name.length > 120) {
      return NextResponse.json({ ok: false, error: "That name is too long." }, { status: 400 });
    }
    const email = normaliseEmail(rawEmail);
    if (email.length > 200 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return NextResponse.json(
        { ok: false, error: "That email address doesn't look right." },
        { status: 400 }
      );
    }
    let phone: string | null = null;
    if (typeof body.mobile === "string" && body.mobile.trim()) {
      const mobile = normaliseMobile(body.mobile);
      if (!mobile.ok) return NextResponse.json({ ok: false, error: mobile.error }, { status: 400 });
      phone = mobile.value;
    }

    // The access level: as on the web, a designation decides it. Without a
    // matching designation the role is picked by its key, never by name.
    const designationName =
      typeof body.designation === "string" ? body.designation.trim().slice(0, 120) : "";
    const designation = designationName
      ? await db.designation.findFirst({
          where: { tenantId, isActive: true, name: { equals: designationName, mode: "insensitive" } },
          include: { role: true },
        })
      : null;
    const roleKey =
      typeof body.role === "string" && body.role.trim()
        ? body.role.trim().toUpperCase().replace(/[\s-]+/g, "_")
        : "EMPLOYEE";
    const role = designation?.role ?? (await db.role.findFirst({ where: { tenantId, key: roleKey } }));
    if (!role) {
      return NextResponse.json(
        { ok: false, error: "That access level isn't available in this company." },
        { status: 400 }
      );
    }
    // Nobody may add a person with more access than they have themselves.
    if (privilegeRank(role.key) > privilegeRank(session.membership.roleKey)) {
      return NextResponse.json(
        { ok: false, error: `You can't add someone with more access than your own. ${role.name} is above you.` },
        { status: 403 }
      );
    }

    let departmentId: string | null = null;
    if (typeof body.department === "string" && body.department.trim()) {
      const dept = await db.department.findFirst({
        where: {
          tenantId,
          name: { equals: body.department.trim(), mode: "insensitive" },
        },
      });
      departmentId = dept?.id ?? null;
    }

    // Duplicates: an existing account is never attached here. In this
    // company we may name the colleague; elsewhere we may not say anything.
    for (const [field, value] of [
      ["email", email],
      ["mobile", phone],
    ] as const) {
      if (!value) continue;
      const holder = await db.user.findFirst({
        where: field === "email" ? { email: value } : { phone: value },
        include: { memberships: { where: { tenantId } } },
      });
      if (!holder) continue;
      const here = holder.memberships[0];
      const message = describeClash({
        inThisTenant: Boolean(here),
        heldElsewhere: true,
        field,
        holderName: here ? holder.displayName : undefined,
      });
      if (message) return NextResponse.json({ ok: false, error: message }, { status: 409 });
    }

    const admin = getSupabaseAdmin();
    if (!admin) {
      return NextResponse.json({ ok: false, error: ADMIN_KEY_MISSING }, { status: 503 });
    }
    const created = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      // Unguessable and never shown. Replaced when they accept.
      password: randomBytes(24).toString("base64url"),
      user_metadata: { invited_by: session.user.displayName, tenant: session.tenant.name },
    });
    if (created.error) {
      if (/already|registered|exists/i.test(created.error.message ?? "")) {
        return NextResponse.json(
          { ok: false, error: "This email address can't be used here. Use a different one for this person." },
          { status: 409 }
        );
      }
      console.error("[api/v1/employees POST] auth account", created.error);
      return NextResponse.json(
        { ok: false, error: "The sign-in account couldn't be created. Try again." },
        { status: 500 }
      );
    }
    const authUserId = created.data.user?.id ?? null;

    const membership = await db.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { authUserId, email, phone, displayName: name, status: "INVITED" },
      });
      return tx.tenantMembership.create({
        data: {
          tenantId,
          userId: user.id,
          roleId: role.id,
          status: "INVITED",
          departmentId,
          designation: designation?.name ?? (designationName || null),
          designationId: designation?.id ?? null,
        },
        include: { user: true, role: true, department: true },
      });
    });

    await recordAuditEvent(session, {
      action: "employee.invited",
      entityType: "membership",
      entityId: membership.id,
      after: {
        name,
        role: role.name,
        designation: membership.designation,
        employeeCode: null,
        hasEmail: true,
      },
      metadata: { channel: "EMAIL", authAccount: Boolean(authUserId), via: "mobile" },
    });

    // issueInvite (lib/invites/actions.ts): held until a self-serve owner
    // confirms their email, otherwise sent now.
    let delivery: InviteDelivery;
    try {
      const tenant = await db.tenant.findUnique({
        where: { id: tenantId },
        select: { selfSignup: true, ownerEmailVerifiedAt: true },
      });
      delivery =
        tenant && invitationsHeld(tenant)
          ? { sent: false, link: null, reason: INVITE_HELD_REASON }
          : await deliverInvite(
              {
                tenantId,
                companyName: session.tenant.name,
                timeZone: session.tenant.timezone,
                invitedByUserId: session.user.id,
                invitedByName: session.user.displayName,
              },
              { membershipId: membership.id, employeeName: name, email, isResend: false }
            );
    } catch (err) {
      console.error("[api/v1/employees POST] invite delivery", err);
      delivery = {
        sent: false,
        link: null,
        reason: "The invitation email couldn't be sent. Send it again from their profile.",
      };
    }

    const code = membership.employeeCode || `EMP-${membership.id.substring(0, 4).toUpperCase()}`;
    return NextResponse.json({
      ok: true,
      message: delivery.sent
        ? `${name} is on your team. An invitation is on its way to ${email}.`
        : `${name} is on your team. ${delivery.reason ?? "The invitation hasn't been sent yet."}`,
      employee: {
        id: membership.id,
        code,
        name,
        email,
        phone: phone ?? "",
        department: membership.department?.name || "Operations",
        designation: membership.designation || "Field Specialist",
        role: membership.role?.name || "Employee",
        status: "inactive",
        location: "Assigned Branch",
        attendanceStatus: "not_recorded",
        initials: name
          .split(" ")
          .filter(Boolean)
          .map((n: string) => n[0])
          .join("")
          .substring(0, 2)
          .toUpperCase(),
      },
    });
  } catch (err: unknown) {
    console.error("[api/v1/employees POST]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't add this person. Try again." },
      { status: 500 }
    );
  }
}
