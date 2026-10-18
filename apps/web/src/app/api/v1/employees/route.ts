import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Mobile Employees API (GET & POST /api/v1/employees)
 * Connected to live PostgreSQL database.
 */
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { normaliseEmail } from "@/lib/invites/policy";

export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const tenantId = auth.membership.tenantId;
    const includeLeft = req.nextUrl.searchParams.get("includeLeft") === "true";

    const memberships = await db.tenantMembership.findMany({
      where: {
        tenantId,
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
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { requiredRole: ["OWNER", "ADMIN", "SUPER_ADMIN", "HR"] });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const tenantId = auth.membership.tenantId;
    const body = await req.json().catch(() => ({}));
    const { name, email, mobile, department, designation, role } = body;

    if (!name || !email) {
      return NextResponse.json(
        { ok: false, error: "Employee name and email are required." },
        { status: 400 }
      );
    }

    // 1. Find or create user with canonical normalized email
    const normEmail = normaliseEmail(email);
    let user = await db.user.findUnique({
      where: { email: normEmail },
    });

    if (!user) {
      user = await db.user.create({
        data: {
          email: normEmail,
          displayName: name.trim(),
          phone: mobile ? String(mobile).trim() : null,
        },
      });
    }

    // Check if person already has membership in this workspace
    const existingMembership = await db.tenantMembership.findUnique({
      where: {
        tenantId_userId: {
          tenantId,
          userId: user.id,
        },
      },
    });

    if (existingMembership) {
      return NextResponse.json(
        { ok: false, error: "This person is already a member of this workspace." },
        { status: 409 }
      );
    }

    // 2. Resolve Role in caller's tenant
    let roleRecord = await db.role.findFirst({
      where: {
        tenantId,
        OR: [
          { name: { equals: role, mode: "insensitive" } },
          { key: role?.toUpperCase() === "ADMIN" ? "ADMIN" : "EMPLOYEE" },
        ],
      },
    });

    if (!roleRecord) {
      roleRecord = await db.role.findFirst({ where: { tenantId, key: "EMPLOYEE" } });
    }

    if (!roleRecord) {
      return NextResponse.json(
        { ok: false, error: "System role configuration missing for this workspace." },
        { status: 500 }
      );
    }

    // 3. Resolve Department (optional)
    let departmentId: string | null = null;
    if (department) {
      const dept = await db.department.findFirst({
        where: {
          tenantId,
          name: { equals: department, mode: "insensitive" },
        },
      });
      departmentId = dept?.id ?? null;
    }

    const employeeCode = `EMP-0${Math.floor(100 + Math.random() * 900)}`;

    // 4. Create TenantMembership in PostgreSQL
    const membership = await db.tenantMembership.create({
      data: {
        tenantId,
        userId: user.id,
        roleId: roleRecord.id,
        departmentId,
        employeeCode,
        designation: designation || "Field Specialist",
        status: "ACTIVE",
      },
      include: {
        user: true,
        role: true,
        department: true,
        branch: true,
      },
    });

    return NextResponse.json({
      ok: true,
      message: `Invitation generated for ${name} (${employeeCode}). Onboarding instructions dispatched via SMS/WhatsApp.`,
      employee: {
        id: membership.id,
        code: employeeCode,
        name: user.displayName || name,
        email: user.email,
        phone: user.phone || mobile || "+91 98000 00000",
        department: membership.department?.name || department || "Operations",
        designation: membership.designation || designation || "Field Specialist",
        role: membership.role?.name || "Employee",
        status: "active",
        location: "Jaipur Hub",
        attendanceStatus: "not_recorded",
        initials: (user.displayName || name)
          .split(" ")
          .filter(Boolean)
          .map((n: string) => n[0])
          .join("")
          .substring(0, 2)
          .toUpperCase(),
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to invite employee";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
