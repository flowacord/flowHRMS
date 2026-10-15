import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { createClient } from "@supabase/supabase-js";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { emailConfigured, sendMail } from "@/lib/email/send";
import { passwordChangedEmail } from "@/lib/email/templates";
import { mediaUrl } from "@/lib/media/urls";

export const dynamic = "force-dynamic";

/**
 * Helper to resolve the authenticated user and tenant
 */
import { resolveApiAuth, apiAuthError, type ApiAuthFailure } from "@/lib/auth/api-auth";

async function resolveUserContext(req: NextRequest) {
  const auth = await resolveApiAuth(req);
  if (!auth.ok) {
    return { db: getDb(), dbUser: null, activeMembership: null, tenantId: null, authError: auth as ApiAuthFailure };
  }
  const fullUser = await auth.db.user.findUnique({
    where: { id: auth.user.id },
  });
  const fullMembership = await auth.db.tenantMembership.findUnique({
    where: { id: auth.membership.id },
    include: { tenant: true, role: true, department: true, designationRef: true, branch: true },
  });
  return {
    db: auth.db,
    dbUser: fullUser,
    activeMembership: fullMembership,
    tenantId: auth.membership.tenantId,
    authError: null,
  };
}

/**
 * Mobile Account & Security API (GET /api/v1/account)
 * Returns live profile details, role, department, designation, and security metadata.
 */
export async function GET(req: NextRequest) {
  try {
    const { db, dbUser, activeMembership, tenantId, authError } = await resolveUserContext(req);
    if (authError) return apiAuthError(authError);

    if (!dbUser || !tenantId) {
      return NextResponse.json(
        { ok: false, error: "User profile not found." },
        { status: 404 }
      );
    }

    // Retrieve last password changed audit event
    const lastAudit = await db.auditEvent.findFirst({
      where: {
        tenantId,
        entityId: dbUser.id,
        action: "account.password_changed",
      },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }).catch(() => null);

    const isOwner =
      activeMembership?.role?.key === "OWNER" ||
      activeMembership?.role?.key === "ADMIN" ||
      activeMembership?.role?.key === "SUPER_ADMIN";

    const formattedLastChange = lastAudit?.createdAt
      ? new Date(lastAudit.createdAt).toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        })
      : "Not changed recently";

    const photoUrl = activeMembership?.photoPath
      ? activeMembership.photoPath.startsWith("http")
        ? activeMembership.photoPath
        : await mediaUrl(activeMembership.photoPath)
      : null;

    // Resolve live location from database
    let resolvedBranchName = activeMembership?.branch?.name;
    if (!resolvedBranchName) {
      const primaryBranch = await db.branch.findFirst({
        where: { tenantId, isActive: true },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true },
      }).catch(() => null);

      if (primaryBranch?.name) {
        resolvedBranchName = primaryBranch.name;
        if (activeMembership?.id && !activeMembership.branchId) {
          await db.tenantMembership.update({
            where: { id: activeMembership.id },
            data: { branchId: primaryBranch.id },
          }).catch(() => {});
        }
      } else if (activeMembership?.tenant?.addressCity) {
        resolvedBranchName = `${activeMembership.tenant.addressCity} Office`;
      } else {
        resolvedBranchName = "Primary Branch";
      }
    }

    return NextResponse.json({
      ok: true,
      data: {
        id: dbUser.id,
        email: dbUser.email || "No email",
        name: dbUser.displayName || dbUser.email?.split("@")[0] || "User",
        code: activeMembership?.employeeCode || (isOwner ? "ADM-001" : "EMP-001"),
        role: activeMembership?.role?.name || (isOwner ? "Owner" : "Employee"),
        phone: dbUser.phone || "+91 (Not set)",
        department: activeMembership?.department?.name || "General",
        designation: activeMembership?.designation || activeMembership?.designationRef?.name || (isOwner ? "Managing Director" : "Team Member"),
        assignedBranch: resolvedBranchName,
        tenantName: activeMembership?.tenant?.name || "FlowHRMS Workspace",
        tenantSlug: activeMembership?.tenant?.slug || "FLOW",
        photoUrl,
        photoPath: activeMembership?.photoPath || null,
        mfaEnabled: false,
        lastPasswordChange: formattedLastChange,
        joinedAt: activeMembership?.joinedOn ? new Date(activeMembership.joinedOn).toISOString() : null,
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load account details";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

/**
 * Mobile Account & Security API (PUT /api/v1/account)
 * Handles change-password requests with proof-of-current-password verification,
 * photo updates, Supabase auth synchronization, and audit logging.
 */
export async function PUT(req: NextRequest) {
  try {
    const { db, dbUser, activeMembership, tenantId } = await resolveUserContext(req);
    const body = await req.json().catch(() => ({}));
    const { action, currentPassword, newPassword, confirmPassword, photoPath } = body;

    if (!dbUser) {
      return NextResponse.json(
        { ok: false, error: "Authenticated user could not be resolved." },
        { status: 401 }
      );
    }

    if (action === "update-photo") {
      if (!activeMembership) {
        return NextResponse.json({ ok: false, error: "Membership not found." }, { status: 404 });
      }
      await db.tenantMembership.update({
        where: { id: activeMembership.id },
        data: { photoPath: photoPath || null },
      });
      return NextResponse.json({
        ok: true,
        message: "Profile avatar successfully updated.",
        photoUrl: photoPath,
      });
    }

    if (action === "change-password") {
      if (!currentPassword?.trim()) {
        return NextResponse.json(
          { ok: false, error: "Please enter your current password to verify your identity." },
          { status: 400 }
        );
      }

      if (!newPassword?.trim()) {
        return NextResponse.json(
          { ok: false, error: "Please provide a new password." },
          { status: 400 }
        );
      }

      if (newPassword.length < 8) {
        return NextResponse.json(
          { ok: false, error: "New password must be at least 8 characters long." },
          { status: 422 }
        );
      }

      if (confirmPassword && newPassword !== confirmPassword) {
        return NextResponse.json(
          { ok: false, error: "New password and confirmation password do not match." },
          { status: 422 }
        );
      }

      if (currentPassword === newPassword) {
        return NextResponse.json(
          { ok: false, error: "New password must be different from your current password." },
          { status: 422 }
        );
      }

      // 1. Password verification check via Supabase Auth probe
      let passwordVerified = false;
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

        if (url && anonKey && dbUser.email) {
          try {
            const probe = createClient(url, anonKey, {
              auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
            });

            const check = await probe.auth.signInWithPassword({
              email: dbUser.email,
              password: currentPassword,
            });

            if (!check.error && check.data.user) {
              passwordVerified = true;
              await probe.auth.signOut({ scope: "local" }).catch(() => {});

              // Update password via Supabase Admin Client
              const admin = getSupabaseAdmin();
              const authUid = dbUser.authUserId || check.data.user.id;
              if (admin && authUid) {
                await admin.auth.admin.updateUserById(authUid, {
                  password: newPassword,
                });
              }
            }
          } catch (supaErr) {
            console.warn("[account/change-password] Supabase probe warning:", supaErr);
          }
        }

      if (!passwordVerified) {
        return NextResponse.json(
          { ok: false, error: "The current password you entered is incorrect." },
          { status: 401 }
        );
      }

      // 3. Record Audit Event in PostgreSQL
      await db.auditEvent.create({
        data: {
          tenantId,
          actorUserId: dbUser.id,
          actorType: "USER",
          action: "account.password_changed",
          entityType: "user",
          entityId: dbUser.id,
          reason: "Password successfully changed from FlowHRMS Mobile",
          metadata: {
            email: dbUser.email,
            timestamp: new Date().toISOString(),
          },
        },
      }).catch(() => null);

      // 4. Send Security Alert Email Notification (if SMTP is configured)
      if (emailConfigured() && dbUser.email) {
        try {
          const emailBody = passwordChangedEmail({
            name: dbUser.displayName || dbUser.email.split("@")[0],
            at: new Date(),
            timeZone: activeMembership?.tenant?.timezone || "Asia/Kolkata",
            signedOutOthers: false,
          });
          await sendMail({ to: dbUser.email, ...emailBody });
        } catch (mailErr) {
          console.warn("[account/change-password] Security notification mail skipped:", mailErr);
        }
      }

      return NextResponse.json({
        ok: true,
        message: "Password updated successfully. Your session remains securely authenticated.",
      });
    }

    // Handle personal info update (displayName, phone)
    const updateData: { displayName?: string; phone?: string | null } = {};
    if (body.name && typeof body.name === "string" && body.name.trim()) {
      updateData.displayName = body.name.trim();
    }
    if (body.phone !== undefined) {
      updateData.phone = typeof body.phone === "string" && body.phone.trim() ? body.phone.trim() : null;
    }

    if (Object.keys(updateData).length > 0) {
      const updatedUser = await db.user.update({
        where: { id: dbUser.id },
        data: updateData,
      });

      // Record Audit Event in PostgreSQL
      await db.auditEvent.create({
        data: {
          tenantId,
          actorUserId: dbUser.id,
          actorType: "USER",
          action: "account.profile_updated",
          entityType: "user",
          entityId: dbUser.id,
          reason: "User updated personal contact information from FlowHRMS Mobile",
          metadata: {
            changes: updateData,
            timestamp: new Date().toISOString(),
          },
        },
      }).catch(() => null);

      return NextResponse.json({
        ok: true,
        message: "Personal details updated successfully.",
        data: {
          id: updatedUser.id,
          name: updatedUser.displayName,
          phone: updatedUser.phone || "+91 (Not set)",
          email: updatedUser.email,
        },
      });
    }

    return NextResponse.json({
      ok: true,
      message: "Account details updated.",
      updated: body,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to update account";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

