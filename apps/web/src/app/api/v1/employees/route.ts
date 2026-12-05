import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { GIVE_REFUSAL, inviteRoleRefusal, ROLE_RANK_SELECT, lacksRolePermissions, rankOfRole, roleRankFn } from "@/lib/roles/rank";
import { recordAuditEvent } from "@/lib/audit";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { visibleIds } from "@/lib/authz/scope";
import { workDateInTimezone } from "@/lib/attendance/policy";
import { getSupabaseAdmin, ADMIN_KEY_MISSING } from "@/lib/supabase/admin";
import { deliverInvite, issueLinkInvite, type InviteDelivery } from "@/lib/invites/deliver";
import { fromSession, gatedWhatsappUrl } from "@/lib/invites/whatsapp-service";
import { hiddenSignInAddress } from "@/lib/auth/sign-in-identifier";
import { canSearchByMobile, showMobileButton } from "@/lib/users/mobile-reveal";
import { mobileSearchConditions } from "@/lib/users/mobile-search";
import { resetPasswordRefusal } from "@/lib/auth/password-reset";
import { mayRaiseMobileChange } from "@/lib/users/mobile-change/policy";
import { logFailure } from "@/lib/security/log-failure";

export const dynamic = "force-dynamic";

/**
 * Mobile Employees API (GET & POST /api/v1/employees)
 * Connected to live PostgreSQL database.
 */
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { addEmployeeSchema, fieldErrors, maskMobile } from "@flowhrms/validation";
import { INVITE_HELD_REASON, describeClash, invitationsHeld } from "@/lib/invites/policy";

export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "EMPLOYEES" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const tenantId = session.tenant.id;
    const includeLeft = req.nextUrl.searchParams.get("includeLeft") === "true";
    // Search runs here, never on the phone: the phone only ever has masked
    // numbers. The same fields as the website's directory (admin/employees).
    // The number is searched only for someone who could Show everyone on
    // their list (canSearchByMobile); otherwise digit-by-digit searches would
    // rebuild numbers they may never see.
    const query = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 100);
    // Fuzzy number match (lib/users/mobile-search.ts): any format, partial,
    // the last two digits, or one digit off.
    const phoneConditions =
      query.length >= 2 && canSearchByMobile(session)
        ? await mobileSearchConditions(db, query, tenantId)
        : [];
    const searchWhere =
      query.length >= 2
        ? {
            OR: [
              { user: { displayName: { contains: query, mode: "insensitive" as const } } },
              ...phoneConditions.map((user) => ({ user })),
              { user: { email: { contains: query, mode: "insensitive" as const } } },
              { employeeCode: { contains: query, mode: "insensitive" as const } },
            ],
          }
        : {};

    // Same line as the web directory (admin/employees/page.tsx): employees.view
    // plus record scope. Without it a person sees only themselves.
    const scope = await loadRecordScope(session);
    let scopeWhere: { id?: string | { in: string[] } } = { id: session.membership.id };
    if (session.permissions.has("employees.view")) {
      const visible = visibleIds(scope, session.membership.id);
      scopeWhere = visible ? { id: { in: visible } } : {};
    }

    const memberships = await db.tenantMembership.findMany({
      where: {
        tenantId,
        ...scopeWhere,
        ...searchWhere,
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

    // Today's records: today on the company's clock, not the server's (UTC).
    const tz = session.tenant.timezone;
    const workDate = workDateInTimezone(new Date(), tz);

    const attendanceRecords = await db.attendanceRecord.findMany({
      where: {
        tenantId,
        membershipId: { in: memberships.map((m) => m.id) },
        workDate,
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
        timeZone: tz,
      });
    };

    // "Reset password" (lib/auth/password-reset.ts resetPasswordRefusal): its
    // rank rule looks at the person's role in every company. Loaded once for
    // the whole list, and only for someone who could pass the gate at all.
    const rank = await roleRankFn(db, tenantId);
    const mayReset = session.permissions.has("employees.manage") && memberships.length > 0;
    const ranksByUser = new Map<string, number[]>();
    if (mayReset) {
      const all = await db.tenantMembership.findMany({
        where: { userId: { in: [...new Set(memberships.map((m) => m.userId))] }, status: { not: "SUPPORT" } },
        select: { userId: true, role: { select: ROLE_RANK_SELECT } },
      });
      for (const row of all) {
        ranksByUser.set(row.userId, [...(ranksByUser.get(row.userId) ?? []), rankOfRole(row.role)]);
      }
    }
    const inLine = (membershipId: string) => scope === "all" || scope.has(membershipId);
    const support = Boolean(session.support || session.source === "support");
    const canResetFor = new Map<string, boolean>();
    for (const m of memberships) {
      canResetFor.set(
        m.id,
        mayReset && (await resetPasswordRefusal(session, m, scope, { rank, allRoleRanks: ranksByUser.get(m.userId) ?? [] })) === null,
      );
    }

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
        /** Whose number it is, for Show (POST /api/v1/users/[userId]/mobile/reveal) and number changes. */
        userId: m.userId,
        code: m.employeeCode || `EMP-${m.id.substring(0, 4).toUpperCase()}`,
        name: m.user.displayName || m.user.email?.split("@")[0] || "Team Member",
        email: m.user.email || "",
        phone: maskMobile(m.user.phone),
        // Worked out here with the reveal route's own rule; checked again on the press.
        canShowMobile: showMobileButton({
          session,
          targetUserId: m.userId,
          hasPhone: Boolean(m.user.phone),
          screen: "employee",
          sameCompany: true,
          inReportingLine: inLine(m.id),
        }),
        canResetPassword: canResetFor.get(m.id) ?? false,
        // "Send invitation on WhatsApp" (POST .../invite-whatsapp): still INVITED with no
        // email, and the viewer may invite AND see the number (the route checks again).
        canInviteOnWhatsApp:
          session.permissions.has("employees.manage") &&
          m.status === "INVITED" &&
          !m.user.email &&
          inviteRoleRefusal(rank, { roleKey: session.membership.roleKey, permissions: session.permissions }, m.role?.key ?? "EMPLOYEE") === null &&
          showMobileButton({
            session,
            targetUserId: m.userId,
            hasPhone: Boolean(m.user.phone),
            screen: "employee",
            sameCompany: true,
            inReportingLine: inLine(m.id),
          }),
        canRequestMobileChange:
          !support &&
          ["ACTIVE", "INVITED", "SUSPENDED"].includes(m.status) &&
          m.user.status !== "DELETED" &&
          mayRaiseMobileChange({
            rank,
            actorUserId: session.user.id,
            targetUserId: m.userId,
            actorRoleKey: session.membership.roleKey,
            targetRoleKey: m.role?.key ?? "EMPLOYEE",
            actorInReportingLine: inLine(m.id),
          }),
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
    logFailure("[api/v1/employees GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load your team. Try again." },
      { status: 500 }
    );
  }
}

/**
 * Add a person — the web's invitation flow (lib/invites/actions.ts
 * inviteEmployeeAction): they start INVITED, get a fresh sign-in account
 * and an invitation, and become ACTIVE only by accepting it.
 *
 * With an email the invitation is emailed. Without one (the same choice the
 * website has) they sign in with their mobile: nothing is emailed, a link
 * invitation is made and the WhatsApp address to open comes back — only for
 * a viewer who may see the number (the Show button's rule); anyone else
 * gets the link itself.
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

    // The shared rules (@flowhrms/validation addEmployeeSchema): a name and an
    // Indian mobile, and an email if they have one.
    const parsed = addEmployeeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: parsed.error.issues[0]?.message ?? "Check the details.", fieldErrors: fieldErrors(parsed.error) },
        { status: 400 }
      );
    }
    const { name, email } = parsed.data;
    const phone = parsed.data.mobile;

    // The access level: as on the web, a designation decides it. Without a
    // matching designation the role is picked by its key, never by name.
    const designationName = parsed.data.designation ?? "";
    const designation = designationName
      ? await db.designation.findFirst({
          where: { tenantId, isActive: true, name: { equals: designationName, mode: "insensitive" } },
          include: { role: true },
        })
      : null;
    const roleKey = parsed.data.role
      ? parsed.data.role.toUpperCase().replace(/[\s-]+/g, "_")
      : "EMPLOYEE";
    const role = designation?.role ?? (await db.role.findFirst({ where: { tenantId, key: roleKey } }));
    if (!role) {
      return NextResponse.json(
        { ok: false, error: "That access level isn't available in this company." },
        { status: 400 }
      );
    }
    // Nobody may add a person with more access than they have themselves.
    const rank = await roleRankFn(db, tenantId);
    if (lacksRolePermissions(rank, { roleKey: session.membership.roleKey, permissions: session.permissions }, role.key)) {
      return NextResponse.json({ ok: false, error: GIVE_REFUSAL }, { status: 403 });
    }
    if (rank(role.key) > rank(session.membership.roleKey)) {
      return NextResponse.json(
        { ok: false, error: `You can't add someone with more access than your own. ${role.name} is above you.` },
        { status: 403 }
      );
    }

    let departmentId: string | null = null;
    if (parsed.data.department) {
      const dept = await db.department.findFirst({
        where: {
          tenantId,
          name: { equals: parsed.data.department, mode: "insensitive" },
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

    // With an email the sign-in account is made up front. Without one the
    // mobile is their identity: the account is made inside the records'
    // transaction below under a hidden address nobody sees, so a failure
    // leaves nothing behind.
    const inviter = { invited_by: session.user.displayName, tenant: session.tenant.name };
    let authUserId: string | null = null;
    if (email) {
      const admin = getSupabaseAdmin();
      if (!admin) {
        return NextResponse.json({ ok: false, error: ADMIN_KEY_MISSING }, { status: 503 });
      }
      const created = await admin.auth.admin.createUser({
        email,
        email_confirm: true,
        // Unguessable and never shown. Replaced when they accept.
        password: randomBytes(24).toString("base64url"),
        user_metadata: inviter,
      });
      if (created.error) {
        if (/already|registered|exists/i.test(created.error.message ?? "")) {
          return NextResponse.json(
            { ok: false, error: "This email address can't be used here. Use a different one for this person." },
            { status: 409 }
          );
        }
        logFailure("[api/v1/employees POST] auth account", created.error);
        return NextResponse.json(
          { ok: false, error: "The sign-in account couldn't be created. Try again." },
          { status: 500 }
        );
      }
      authUserId = created.data.user?.id ?? null;
    }

    // Whichever sign-in account this call made, so a failure can delete it.
    const made: { authId: string | null } = { authId: authUserId };
    let membership;
    try {
      membership = await db.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { authUserId, email: email ?? null, phone, displayName: name, status: "INVITED" },
        });
        if (!email) {
          const admin = getSupabaseAdmin();
          if (!admin) throw new SignInSetupError(ADMIN_KEY_MISSING);
          const created = await admin.auth.admin.createUser({
            email: hiddenSignInAddress(user.id),
            email_confirm: true,
            password: randomBytes(24).toString("base64url"),
            user_metadata: inviter,
          });
          if (created.error || !created.data.user) {
            throw new SignInSetupError("The sign-in account couldn't be created. Try again.");
          }
          made.authId = created.data.user.id;
          await tx.user.update({ where: { id: user.id }, data: { authUserId: made.authId } });
        }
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
      }, { timeout: 15_000, maxWait: 10_000 });
    } catch (err) {
      // The rows rolled back; do not leave the sign-in account we just made.
      if (made.authId) {
        try {
          await getSupabaseAdmin()?.auth.admin.deleteUser(made.authId);
        } catch {
          console.error("[INVITE_AUTH_CLEANUP_FAILED] A sign-in account made for a failed invitation could not be deleted.");
        }
      }
      if (err instanceof SignInSetupError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: err.message === ADMIN_KEY_MISSING ? 503 : 500 });
      }
      throw err;
    }

    await recordAuditEvent(session, {
      action: "employee.invited",
      entityType: "membership",
      entityId: membership.id,
      after: {
        name,
        role: role.name,
        designation: membership.designation,
        employeeCode: null,
        hasEmail: Boolean(email),
      },
      metadata: { channel: email ? "EMAIL" : "LINK", authAccount: Boolean(authUserId), via: "mobile" },
    });

    const code = membership.employeeCode || `EMP-${membership.id.substring(0, 4).toUpperCase()}`;
    const employee = {
      id: membership.id,
      code,
      name,
      email: email ?? "",
      phone: maskMobile(phone),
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
    };

    if (!email) {
      // Nothing is emailed: the link goes on WhatsApp (or is passed on as it is).
      try {
        const issued = await issueLinkInvite(fromSession(session), {
          membershipId: membership.id,
          isResend: false,
        });
        // The token just issued is opened in WhatsApp as it is: no second one.
        const whatsappUrl = await gatedWhatsappUrl(session, await loadRecordScope(session), {
          membershipId: membership.id,
          userId: membership.userId,
          phone: membership.user.phone,
          name,
          link: issued.link,
          inviteId: issued.inviteId,
        });
        return NextResponse.json({
          ok: true,
          // The website's words (inviteEmployeeAction), so both say the same.
          message: `${name} is on your team. No email address, so nothing was emailed. Send them the invitation on WhatsApp, or copy the link. They'll sign in with their mobile number.`,
          whatsappUrl,
          inviteLink: issued.link,
          employee,
        }, { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        logFailure("[api/v1/employees POST] link invitation", err);
        return NextResponse.json({
          ok: true,
          message: `${name} is on your team. The invitation couldn't be made just now. Open their card and press Send invitation on WhatsApp.`,
          employee,
        });
      }
    }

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
      logFailure("[api/v1/employees POST] invite delivery", err);
      delivery = {
        sent: false,
        link: null,
        reason: "The invitation email couldn't be sent. Send it again from their profile.",
      };
    }

    return NextResponse.json({
      ok: true,
      message: delivery.sent
        ? `${name} is on your team. An invitation is on its way to ${email}.`
        : `${name} is on your team. ${delivery.reason ?? "The invitation hasn't been sent yet."}`,
      employee,
    });
  } catch (err: unknown) {
    logFailure("[api/v1/employees POST]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't add this person. Try again." },
      { status: 500 }
    );
  }
}

/** The hidden sign-in account step failed; its message is safe to show. */
class SignInSetupError extends Error {}
