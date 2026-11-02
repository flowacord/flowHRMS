import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { emailConfigured, sendMail } from "@/lib/email/send";
import { passwordChangedEmail } from "@/lib/email/templates";
import { mediaExists, mediaUrl, removeMedia } from "@/lib/media/urls";
import { mediaPathOk } from "@/lib/media/bucket";
import {
  cloudinaryRefForRecord,
  explainCloudinaryRefMismatch,
  parseOurCloudinaryUrl,
} from "@/lib/cloudinary/ref";
import { uploadLog } from "@/lib/cloudinary/log";
import { recordAuditEvent } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { fieldErrors, ownProfileSchema } from "@flowhrms/validation";
import { describeClash } from "@/lib/invites/policy";
import {
  PasswordAttemptLimiter,
  describeRetryWait,
  validatePasswordChange,
} from "@/lib/account/policy";

export const dynamic = "force-dynamic";

/** Wrong current-password guesses, counted per person (lib/account/actions.ts). */
const limiter = new PasswordAttemptLimiter();

/**
 * Helper to resolve the authenticated user and tenant
 */
import { resolveApiAuth, apiAuthError, type ApiAuthFailure, type ApiAuthSuccess } from "@/lib/auth/api-auth";

async function resolveUserContext(req: NextRequest) {
  const auth = await resolveApiAuth(req);
  if (!auth.ok) {
    return { auth: null, db: null, dbUser: null, activeMembership: null, tenantId: null, authError: auth as ApiAuthFailure };
  }
  const fullUser = await auth.db.user.findUnique({
    where: { id: auth.user.id },
  });
  const fullMembership = await auth.db.tenantMembership.findUnique({
    where: { id: auth.membership.id },
    include: { tenant: true, role: true, department: true, designationRef: true, branch: true },
  });
  return {
    auth: auth as ApiAuthSuccess,
    db: auth.db,
    dbUser: fullUser,
    activeMembership: fullMembership,
    tenantId: auth.session.tenant.id,
    authError: null,
  };
}

/**
 * Mobile Account & Security API (GET /api/v1/account)
 * Returns live profile details, role, department, designation, and security metadata.
 */
export async function GET(req: NextRequest) {
  try {
    const { auth, db, dbUser, activeMembership, tenantId, authError } = await resolveUserContext(req);
    if (authError) return apiAuthError(authError);

    if (!auth || !db || !dbUser || !tenantId) {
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
          timeZone: auth.session.tenant.timezone,
        })
      : "Not changed recently";

    // Only a short-lived link, and only for a file in this company's folder.
    const storedPhoto = activeMembership?.photoPath;
    const photoUrl =
      storedPhoto && mediaPathOk(storedPhoto, tenantId, "photos") ? await mediaUrl(storedPhoto) : null;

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
        mfaEnabled: false,
        lastPasswordChange: formattedLastChange,
        joinedAt: activeMembership?.joinedOn ? new Date(activeMembership.joinedOn).toISOString() : null,
      },
    });
  } catch (err: unknown) {
    console.error("[api/v1/account GET]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't load your account. Try again." },
      { status: 500 }
    );
  }
}

/**
 * Mobile Account & Security API (PUT /api/v1/account)
 * Handles change-password requests with proof-of-current-password verification,
 * photo updates, Supabase auth synchronization, and audit logging.
 */
export async function PUT(req: NextRequest) {
  try {
    const { auth, db, dbUser, activeMembership, tenantId, authError } = await resolveUserContext(req);
    if (authError) return apiAuthError(authError);
    if (!auth || !db || !dbUser || !tenantId) {
      return NextResponse.json(
        { ok: false, error: "Authenticated user could not be resolved." },
        { status: 401 }
      );
    }
    const session = auth.session;
    const body = await req.json().catch(() => ({}));
    const { action, currentPassword, newPassword, confirmPassword, photoPath } = body;

    if (action === "update-photo") {
      if (!activeMembership) {
        return NextResponse.json({ ok: false, error: "Membership not found." }, { status: 404 });
      }
      const path: string | null = typeof photoPath === "string" && photoPath ? photoPath : null;
      // The photo is later signed with the service-role key, so only a file
      // in this company's photo folder is ever recorded (as on the web) — and
      // a Cloudinary photo only from this person's own profile folder.
      const ownFolder =
        !path ||
        !/^https?:\/\//.test(path) ||
        cloudinaryRefForRecord(path, tenantId, "profiles", activeMembership.id);
      if (path && (!ownFolder || !mediaPathOk(path, tenantId, "photos") || !(await mediaExists(path)))) {
        uploadLog("warn", "save:refused", {
          route: "account/photo",
          company: tenantId,
          member: activeMembership.id,
          why: /^https?:\/\//.test(path)
            ? explainCloudinaryRefMismatch(path, tenantId, "profiles", activeMembership.id)
            : "not a file in this company's photos folder, or the file isn't there",
        });
        return NextResponse.json(
          { ok: false, error: "The photo didn't upload properly. Try again." },
          { status: 400 }
        );
      }
      await db.tenantMembership.update({
        where: { id: activeMembership.id },
        data: { photoPath: path },
      });
      if (activeMembership.photoPath && activeMembership.photoPath !== path) {
        await removeMedia([activeMembership.photoPath]);
      }
      await recordAuditEvent(session, {
        action: path ? "employee.photo_set" : "employee.photo_removed",
        entityType: "tenant_membership",
        entityId: activeMembership.id,
        metadata: { employee: dbUser.displayName, own: true },
      });
      const photoUrl = path ? await mediaUrl(path) : null;
      if (path) {
        uploadLog(photoUrl ? "info" : "warn", "save:ok", {
          route: "account/photo",
          company: tenantId,
          member: activeMembership.id,
          publicId: parseOurCloudinaryUrl(path)?.publicId ?? path,
          viewLink: photoUrl ? "made" : "could not be made (photo saved, but won't show)",
        });
      }
      return NextResponse.json({
        ok: true,
        message: path ? "Profile avatar successfully updated." : "Profile photo removed.",
        photoUrl,
      });
    }

    if (action === "change-password") {
      const email = dbUser.email;
      if (!email || !dbUser.authUserId) {
        return NextResponse.json(
          { ok: false, error: "This account has no email address, so its password can't be changed. Ask your admin to add one." },
          { status: 400 }
        );
      }

      const current = typeof currentPassword === "string" ? currentPassword : "";
      const next = typeof newPassword === "string" ? newPassword : "";
      const problem = validatePasswordChange({
        currentPassword: current,
        newPassword: next,
        // The app may not send a confirmation; the new password then confirms itself.
        confirmPassword: typeof confirmPassword === "string" && confirmPassword ? confirmPassword : next,
      });
      if (problem) {
        return NextResponse.json({ ok: false, error: problem.message, field: problem.field }, { status: 422 });
      }

      const wait = limiter.retryAfterSeconds(dbUser.id);
      if (wait > 0) {
        return NextResponse.json({ ok: false, error: describeRetryWait(wait) }, { status: 429 });
      }

      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
      const admin = getSupabaseAdmin();
      if (!url || !key || !admin) {
        return NextResponse.json(
          { ok: false, error: "Sign-in isn't connected yet. Ask your admin." },
          { status: 503 }
        );
      }

      // Prove the current password with a client that keeps nothing.
      const probe = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const check = await probe.auth.signInWithPassword({ email, password: current });
      if (check.error || check.data.user?.id !== dbUser.authUserId) {
        limiter.recordFailure(dbUser.id);
        const nowWait = limiter.retryAfterSeconds(dbUser.id);
        return NextResponse.json(
          {
            ok: false,
            field: "currentPassword",
            error: nowWait > 0 ? describeRetryWait(nowWait) : "The current password you entered is incorrect.",
          },
          { status: 401 }
        );
      }
      await probe.auth.signOut({ scope: "local" }).catch(() => undefined);
      limiter.clear(dbUser.id);

      const updated = await admin.auth.admin.updateUserById(dbUser.authUserId, { password: next });
      if (updated.error) {
        console.error("[api/v1/account PUT] password update", updated.error);
        return NextResponse.json(
          { ok: false, field: "newPassword", error: "The password couldn't be saved. Try again." },
          { status: 500 }
        );
      }

      const at = new Date();
      await recordAuditEvent(session, {
        action: "account.password_changed",
        entityType: "user",
        entityId: dbUser.id,
        metadata: { signedOutOthers: false, via: "mobile" },
      });
      await notify.passwordChanged(session, at);

      if (emailConfigured()) {
        // Best effort: the password IS changed, and the audit row says so.
        try {
          const emailBody = passwordChangedEmail({
            name: dbUser.displayName || "there",
            at,
            timeZone: session.tenant.timezone,
            signedOutOthers: false,
          });
          await sendMail({ to: email, ...emailBody });
        } catch (mailErr) {
          console.error("[api/v1/account PUT] password-changed mail", mailErr);
        }
      }

      return NextResponse.json({
        ok: true,
        message: "Password updated successfully. Your session remains securely authenticated.",
      });
    }

    // Handle personal info update (displayName, phone)
    // The shared rules (@flowhrms/validation ownProfileSchema): a name of
    // 2–120 characters, and an Indian mobile stored as +91XXXXXXXXXX. The
    // number already saved — or the "+91 (Not set)" GET shows for none —
    // may come back unchanged even if it predates the Indian-only rule; it
    // is then simply kept.
    const sentPhone = typeof body.phone === "string" ? body.phone.trim() : body.phone;
    const shownBack = sentPhone && sentPhone === (dbUser.phone || "+91 (Not set)");
    const parsed = ownProfileSchema.safeParse({
      name: typeof body.name === "string" ? body.name : undefined,
      phone: shownBack ? undefined : sentPhone,
    });
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Check your details.",
          fieldErrors: fieldErrors(parsed.error),
        },
        { status: 400 }
      );
    }

    const updateData: { displayName?: string; phone?: string | null; phoneVerifiedAt?: null } = {};
    if (parsed.data.name) {
      updateData.displayName = parsed.data.name;
    }
    if (parsed.data.phone !== undefined) {
      const nextPhone = parsed.data.phone;
      if (nextPhone !== dbUser.phone) {
        if (nextPhone) {
          const holder = await db.user.findFirst({
            where: { phone: nextPhone, id: { not: dbUser.id } },
            select: { id: true },
          });
          if (holder) {
            return NextResponse.json(
              { ok: false, error: describeClash({ inThisTenant: false, heldElsewhere: true, field: "mobile" }) },
              { status: 409 }
            );
          }
        }
        updateData.phone = nextPhone;
        // A new number has not been proven by a code.
        updateData.phoneVerifiedAt = null;
      }
    }

    if (Object.keys(updateData).length > 0) {
      const updatedUser = await db.user.update({
        where: { id: dbUser.id },
        data: updateData,
      });

      await recordAuditEvent(session, {
        action: "account.profile_updated",
        entityType: "user",
        entityId: dbUser.id,
        metadata: {
          nameChanged: updateData.displayName !== undefined,
          phoneChanged: updateData.phone !== undefined,
          via: "mobile",
        },
      });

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
      message: "Nothing to update.",
    });
  } catch (err: unknown) {
    console.error("[api/v1/account PUT]", err);
    return NextResponse.json(
      { ok: false, error: "We couldn't update your account. Try again." },
      { status: 500 }
    );
  }
}
