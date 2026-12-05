"use server";

import type { z } from "zod";
import { acceptInviteSchema, PASSWORD_RULE } from "@flowhrms/validation";
import { randomUUID } from "crypto";
import { cookies } from "next/headers";
import { getDb } from "@/lib/db";
import { recordSystemAuditEvent } from "@/lib/audit";
import { getSupabaseAdmin, ADMIN_KEY_MISSING } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ACTIVE_TENANT_COOKIE } from "@/lib/auth/session";
import { hashInviteToken } from "./token";
import { hiddenSignInAddress } from "@/lib/auth/sign-in-identifier";
import { isInviteRedeemable, normaliseEmail } from "./policy";
import { CURRENT_DOCUMENTS, type DocumentKey } from "@/lib/consent/documents";
import { choicesFor, requiredNoticeKeys, type PurposeChoice } from "@/lib/consent/chain";
import {
  appendConsents,
  consentStandings,
  NoticeNotPublished,
  requestMeta,
} from "@/lib/consent/record";

/**
 * Accepting an invitation.
 *
 * Called by someone accepting an invitation. The token is the secret credential:
 *
 * - Looked up by SHA-256 hash. The raw token never reaches the database.
 * - Every failure returns the SAME shape and reveals nothing about whether
 *   a token exists — a wrong token and an expired token are both "this
 *   link doesn't work", so the page cannot be used to probe for live invitations.
 * - Single use and lease-fenced. Acceptance uses an interactive PostgreSQL transaction
 *   guarded by a unique claimToken to prevent split-brain worker races.
 * - Recipient-bound: The acceptance target email is bound to the immutable sentToEmail.
 *   Missing or mismatched recipients fail closed.
 * - Revalidated preconditions: The interactive transaction strictly revalidates that
 *   the membership and user are NOT deactivated, and that the invite is not revoked.
 * - Durable provisioning tracking: Cross-system operations between Supabase Auth and
 *   PostgreSQL are tracked via IdentityProvisioningOperation. We do not delete
 *   identities directly in the request error handler; failed operations are flagged
 *   for durable reconciliation.
 * - Existing identity protection: If an account already exists in Supabase,
 *   its password is NEVER overwritten. The user must authenticate with their
 *   verified existing account to accept and link.
 *
 * The audit event is recorded as SYSTEM: the acting party is the invitee,
 * who has no session yet (or a newly established session), and attributing it
 * to the admin who sent the invitation would be incorrect.
 */

export interface InvitePreview {
  ok: boolean;
  /** Shown to the person so they know which company this is. */
  companyName?: string;
  employeeName?: string;
  email?: string;
  reason?: string;
  /** Notices this person must accept on this page (none if already given). */
  consentKeys?: DocumentKey[];
}

/**
 * The notices an invitee still has to accept: the employee notice for
 * staff; the account notice and company terms for an owner the Flowacord
 * team registered. An owner who signed up at /start has already consented.
 */
async function outstandingFor(
  roleKey: string,
  userId: string,
): Promise<DocumentKey[]> {
  const keys = requiredNoticeKeys({ isOwner: roleKey === "OWNER" });
  const standings = await consentStandings(userId, keys);
  return standings.filter((s) => s.status.state !== "current").map((s) => s.key);
}

const DEAD_LINK =
  "This link doesn't work. It may have expired or already been used. Ask your admin to send a new one.";

const SIGN_IN_SETUP_FAILED =
  "Your sign-in couldn't be set up. Try again, or ask your admin to send the invitation again.";

const EMAIL_NOT_VERIFIED =
  "Your email address has not been verified yet. Please verify your email before accepting this invitation.";

type SupabaseAdmin = NonNullable<ReturnType<typeof getSupabaseAdmin>>;

function emailConfirmed(user: { email_confirmed_at?: string | null; confirmed_at?: string | null }) {
  return Boolean(user.email_confirmed_at || user.confirmed_at);
}

/**
 * Is this the sign-in account our own invitation created, still unused?
 *
 * Inviting someone (lib/invites/actions.ts) creates their Supabase account
 * up front with a random password nobody ever sees, and the employee record
 * stays INVITED until they accept. Such an account has never been signed in
 * to, so nobody but the invitation link can be its rightful holder: setting
 * the password through the link is how that person gets in. An account that
 * HAS been used belongs to someone who knows its password, and is never
 * changed here — they sign in with it instead.
 */
async function isUnusedInviteAccount(
  admin: SupabaseAdmin,
  authUserId: string,
  targetEmail: string,
  userStatus: string,
): Promise<boolean> {
  if (userStatus !== "INVITED") return false;
  const { data, error } = await admin.auth.admin.getUserById(authUserId);
  if (error || !data.user) return false;
  return !data.user.last_sign_in_at && normaliseEmail(data.user.email ?? "") === targetEmail;
}

/**
 * An invitation for someone with no email: a LINK invitation, no recipient
 * address, and a person whose record has no email either. They are bound to
 * the person (the token is the proof), and sign in with their mobile through
 * a hidden address (lib/auth/sign-in-identifier.ts) that is never shown.
 */
function isLinkOnlyInvite(invite: {
  channel: string;
  sentToEmail: string | null;
  membership: { user: { email: string | null } };
}): boolean {
  return (
    invite.channel === "LINK" &&
    !invite.sentToEmail?.trim() &&
    !invite.membership.user.email?.trim()
  );
}

async function findInvite(token: string) {
  if (!token || token.length < 20) return null;
  const db = getDb();
  return db.employeeInvite.findUnique({
    where: { tokenHash: hashInviteToken(token) },
    include: {
      tenant: true,
      membership: { include: { user: true, role: true } },
    },
  });
}

/** What the page shows before a password is typed. */
export async function previewInviteAction(token: string): Promise<InvitePreview> {
  const invite = await findInvite(token);
  if (!invite) return { ok: false, reason: DEAD_LINK };

  const redeemable = isInviteRedeemable(
    { status: invite.status, expiresAt: invite.expiresAt },
    new Date(),
  );
  if (!redeemable.ok) return { ok: false, reason: redeemable.reason };

  if (invite.membership.status === "DEACTIVATED" || invite.membership.user.status === "DEACTIVATED") {
    return {
      ok: false,
      reason:
        "This account has been closed. If that's a mistake, speak to your admin.",
    };
  }

  if (isLinkOnlyInvite(invite)) {
    return {
      ok: true,
      companyName: invite.tenant.name,
      employeeName: invite.membership.user.displayName,
      consentKeys: await outstandingFor(invite.membership.role.key, invite.membership.userId),
    };
  }

  // Verify recipient binding: sentToEmail must be present and match current profile email
  if (!invite.sentToEmail || !invite.sentToEmail.trim()) {
    return {
      ok: false,
      reason:
        "This invitation has no recorded recipient email. Ask your admin to reissue the invitation.",
    };
  }

  if (
    !invite.membership.user.email ||
    normaliseEmail(invite.sentToEmail) !== normaliseEmail(invite.membership.user.email)
  ) {
    return {
      ok: false,
      reason:
        "This invitation link does not match the employee's current email. Ask your admin to send a new one.",
    };
  }

  return {
    ok: true,
    companyName: invite.tenant.name,
    employeeName: invite.membership.user.displayName,
    email: invite.sentToEmail,
    consentKeys: await outstandingFor(invite.membership.role.key, invite.membership.userId),
  };
}

// The token, the new-password rule and the consent shape live in
// @flowhrms/validation (auth.ts): acceptInviteSchema.

export type AcceptResult =
  | { ok: true; redirectTo: string }
  | { ok: false; error: string };

export interface AcceptInviteOptions {
  /** Test seam to deterministically trigger transitions right before the final transaction */
  beforeTransaction?: () => Promise<void>;
}

export async function acceptInviteAction(
  input: z.input<typeof acceptInviteSchema>,
  options?: AcceptInviteOptions,
): Promise<AcceptResult> {
  const parsed = acceptInviteSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? DEAD_LINK };
  }

  const invite = await findInvite(parsed.data.token);
  if (!invite) return { ok: false, error: DEAD_LINK };

  const redeemable = isInviteRedeemable(
    { status: invite.status, expiresAt: invite.expiresAt },
    new Date(),
  );
  if (!redeemable.ok) return { ok: false, error: redeemable.reason };

  if (
    invite.membership.status === "DEACTIVATED" ||
    invite.membership.status === "SUSPENDED" ||
    invite.membership.user.status === "DEACTIVATED" ||
    invite.membership.user.status === "SUSPENDED"
  ) {
    return { ok: false, error: "This account has been closed. Speak to your admin." };
  }

  // 1. Recipient Binding: Acceptance is strictly bound to the immutable sentToEmail.
  // The one exception is a person with no email at all (see isLinkOnlyInvite):
  // their sign-in address is the hidden one made from their user id.
  const linkOnly = isLinkOnlyInvite(invite);
  if (!linkOnly && (!invite.sentToEmail || !invite.sentToEmail.trim())) {
    return {
      ok: false,
      error:
        "This invitation has no recorded recipient email. Ask your admin to reissue the invitation.",
    };
  }

  const targetEmail = linkOnly
    ? hiddenSignInAddress(invite.membership.userId)
    : normaliseEmail(invite.sentToEmail!);

  // If the profile email was changed after the invite was issued or is missing, reject the old invite!
  if (
    !linkOnly &&
    (!invite.membership.user.email ||
      !invite.membership.user.email.trim() ||
      targetEmail !== normaliseEmail(invite.membership.user.email))
  ) {
    return {
      ok: false,
      error:
        "This invitation was sent to a different email address than the current employee profile. Ask your admin to issue a new invitation.",
    };
  }

  // Consent before anything is written (DPDP Act s.6): every notice this
  // person still owes, with every required box ticked by them.
  const owed = await outstandingFor(invite.membership.role.key, invite.membership.userId);
  const consentChoices: Array<{ key: DocumentKey; choices: PurposeChoice[] }> = [];
  for (const key of owed) {
    const result = choicesFor(CURRENT_DOCUMENTS[key], parsed.data.consents?.[key] ?? []);
    if (!result.ok) {
      return {
        ok: false,
        error: "Please read the notice above and tick every box marked Required.",
      };
    }
    consentChoices.push({ key, choices: result.choices });
  }

  const admin = getSupabaseAdmin();
  if (!admin) return { ok: false, error: ADMIN_KEY_MISSING };

  const db = getDb();
  const claimTime = new Date();

  // 2. Concurrency Control: Lease fencing using a unique claimToken.
  // Guard against concurrent claims: atomically lease the invitation into PROCESSING state.
  // Requires: status = PENDING (or stale PROCESSING past 2-min lease), AND expiresAt > claimTime.
  const claimToken = randomUUID();
  const leaseExpiry = new Date(Date.now() - 120_000); // 2 minute crash recovery lease

  const claimed = await db.employeeInvite.updateMany({
    where: {
      id: invite.id,
      expiresAt: { gt: claimTime },
      OR: [
        { status: "PENDING" },
        { status: "PROCESSING", claimedAt: { lt: leaseExpiry } },
      ],
    },
    data: {
      status: "PROCESSING",
      claimToken,
      claimedAt: claimTime,
    },
  });

  if (claimed.count === 0) {
    return { ok: false, error: DEAD_LINK };
  }

  // Rollback helper is strictly fenced by claimToken: Worker A cannot undo Worker B's lease!
  const rollbackInviteClaim = async () => {
    try {
      const res = await db.employeeInvite.updateMany({
        where: {
          id: invite.id,
          status: "PROCESSING",
          claimToken,
        },
        data: {
          status: "PENDING",
          claimToken: null,
          claimedAt: null,
        },
      });
      if (res.count === 0) {
        console.warn(`[INVITE_ROLLBACK_WARN] Invite ${invite.id} could not be reverted; claimToken lease was no longer owned.`);
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(`[INVITE_ROLLBACK_FAILURE] Failed to rollback invite ${invite.id} claim:`, errMsg);
    }
  };

  const refuse = async (error: string): Promise<AcceptResult> => {
    await rollbackInviteClaim();
    return { ok: false, error };
  };
  // When sent, the schema has already held it to the new-password rule.
  const passwordOk = Boolean(parsed.data.password);

  // 3. Identity resolution & existing-account protection. Decided before
  // anything else is written, so a refusal leaves nothing behind.
  const supabase = await createSupabaseServerClient();
  const sessionUser = (await supabase?.auth.getUser().catch(() => null))?.data?.user;

  let authUserId = invite.membership.user.authUserId;
  let isNewlyCreatedAuthUser = false;
  /** Set the invitee's password on the unused account their invitation created. */
  let setInviteAccountPassword = false;

  if (authUserId) {
    if (sessionUser && sessionUser.id === authUserId) {
      // Signed in as exactly this account: link it, password untouched.
      if (!emailConfirmed(sessionUser)) return refuse(EMAIL_NOT_VERIFIED);
    } else if (
      await isUnusedInviteAccount(admin, authUserId, targetEmail, invite.membership.user.status)
    ) {
      if (!passwordOk) return refuse(`Choose a password. ${PASSWORD_RULE}`);
      setInviteAccountPassword = true;
    } else {
      // A real, used account: NEVER change its password here.
      return refuse(
        "An account for this email already exists. Sign in with it, then open this link again.",
      );
    }
  } else if (sessionUser && normaliseEmail(sessionUser.email ?? "") === targetEmail) {
    // Unlinked employee record, and the caller is signed in with the invited
    // email: link to that verified identity without touching its password.
    if (!emailConfirmed(sessionUser)) return refuse(EMAIL_NOT_VERIFIED);
    authUserId = sessionUser.id;
  } else if (!passwordOk) {
    return refuse(`Choose a password. ${PASSWORD_RULE}`);
  }

  // 4. Durable provisioning record — only once the request is going ahead.
  const operationId = randomUUID();
  try {
    await db.identityProvisioningOperation.create({
      data: {
        id: operationId,
        inviteId: invite.id,
        userId: invite.membership.userId,
        claimToken,
        status: "PENDING",
      },
    });
  } catch {
    return refuse("Could not start setting up your account. Please try again.");
  }

  try {
    if (setInviteAccountPassword) {
      const updated = await admin.auth.admin.updateUserById(authUserId!, {
        password: parsed.data.password!,
        email_confirm: true,
      });
      if (updated.error) throw updated.error;
    } else if (!authUserId) {
      // New account creation flow.
      const created = await admin.auth.admin.createUser({
        email: targetEmail,
        email_confirm: true,
        password: parsed.data.password!,
      });

      if (created.error) {
        const msg = created.error.message.toLowerCase();
        await rollbackInviteClaim();
        try {
          await db.identityProvisioningOperation.updateMany({
            where: {
              id: operationId,
              status: { in: ["PENDING", "AUTH_CREATED"] },
            },
            data: {
              status: "RECONCILIATION_REQUIRED",
              errorDetails: created.error.message,
            },
          });
        } catch {
          console.error(
            `[AUTH_SETUP_RECOVERY_PERSISTENCE_FAILED] Failed to record error for operation ${operationId}.`
          );
        }

        if (/already|registered|exists/i.test(msg)) {
          // If the user identity already exists in Supabase, DO NOT silently overwrite their password.
          // Require them to sign in or use an authenticated session.
          return {
            ok: false,
            error: "An account with this email address already exists. Please sign in to link your workspace to your existing account.",
          };
        }
        console.error(`[INVITE_AUTH_CREATE_FAILED] Operation ${operationId}: ${created.error.message}`);
        return { ok: false, error: SIGN_IN_SETUP_FAILED };
      } else if (created.data.user) {
        authUserId = created.data.user.id;
        isNewlyCreatedAuthUser = true;

        // Durable tracking: record that Auth identity was created
        try {
          await db.identityProvisioningOperation.updateMany({
            where: {
              id: operationId,
              status: { in: ["PENDING", "AUTH_CREATED"] },
            },
            data: { authUserId, status: "AUTH_CREATED" },
          });
        } catch {
          console.error(
            `[AUTH_SETUP_RECOVERY_PERSISTENCE_FAILED] Failed to record AUTH_CREATED for operation ${operationId}.`
          );
        }
      }
    }

    // Persist known authUserId onto identityProvisioningOperation before the transaction
    if (authUserId) {
      try {
        await db.identityProvisioningOperation.updateMany({
          where: {
            id: operationId,
            status: { in: ["PENDING", "AUTH_CREATED"] },
          },
          data: {
            authUserId,
            status: isNewlyCreatedAuthUser ? "AUTH_CREATED" : "PENDING",
          },
        });
      } catch {
        console.error(
          `[AUTH_SETUP_RECOVERY_PERSISTENCE_FAILED] Failed to persist authUserId for operation ${operationId}.`
        );
      }
    }
  } catch (authErr: unknown) {
    await rollbackInviteClaim();
    const authErrMsg = authErr instanceof Error ? authErr.message : "Authentication setup failed";
    try {
      await db.identityProvisioningOperation.updateMany({
        where: {
          id: operationId,
          status: { in: ["PENDING", "AUTH_CREATED"] },
        },
        data: {
          status: "RECONCILIATION_REQUIRED",
          ...(authUserId ? { authUserId } : {}),
          errorDetails: authErrMsg,
        },
      });
    } catch {
      console.error(
        `[AUTH_SETUP_RECOVERY_PERSISTENCE_FAILED] Failed to record RECONCILIATION_REQUIRED for operation ${operationId}.`
      );
    }
    console.error(`[INVITE_AUTH_SETUP_FAILED] Operation ${operationId}: ${authErrMsg}`);
    return { ok: false, error: SIGN_IN_SETUP_FAILED };
  }

  if (!authUserId) {
    await rollbackInviteClaim();
    return { ok: false, error: "Identity resolution failed. Please try again." };
  }

  if (options?.beforeTransaction) {
    await options.beforeTransaction();
  }

  // 5. Interactive Transaction: Atomically verify lease ownership, revalidate membership
  // and user active eligibility, enforce identity-linking preconditions, activate user & membership,
  // update provisioning operation, and finalize invite.
  // Consent (DPDP Act s.6) is written INSIDE the transaction below, so the
  // membership never becomes active without its consent record.
  const meta = await requestMeta();
  const consentEntries = consentChoices.map(({ key, choices }) => ({
    noticeKey: key,
    subject: key === "employee" ? ("EMPLOYEE" as const) : ("ACCOUNT_HOLDER" as const),
    action: "GRANTED" as const,
    purposes: choices,
    userId: invite.membership.userId,
    // The hidden address is never written to a record; consent is tied to the user id.
    email: linkOnly ? "" : targetEmail,
    tenantId: invite.tenantId,
    tenantName: invite.tenant.name,
    method: "checkbox+submit:/invite",
    withDocuments: key === "customer_terms" ? (["terms", "privacy"] as DocumentKey[]) : undefined,
    ...meta,
  }));

  let acceptedAt: Date = new Date();
  try {
    await db.$transaction(async (tx) => {
      const txNow = new Date();

      // 5a. Verify lease ownership with the unique claimToken and check revocation
      const currentInvite = await tx.employeeInvite.findUnique({
        where: { id: invite.id },
      });

      if (
        !currentInvite ||
        currentInvite.status !== "PROCESSING" ||
        currentInvite.claimToken !== claimToken
      ) {
        throw new Error("LEASE_LOST: Invitation lease expired or was reclaimed by another worker.");
      }

      if (currentInvite.revokedAt !== null) {
        throw new Error("INVITE_REVOKED: This invitation has been revoked.");
      }

      // 4. Recheck expiry in the final transaction using a fresh timestamp
      if (currentInvite.expiresAt <= txNow) {
        throw new Error("INVITE_EXPIRED: Invitation has expired.");
      }

      if (
        currentInvite.tenantId !== invite.tenantId ||
        currentInvite.membershipId !== invite.membershipId
      ) {
        throw new Error("INVITE_CORRUPTED: Invitation metadata does not match current membership/tenant.");
      }

      // 1. Fail-closed recipient validation inside the final transaction
      // Reject currentInvite.sentToEmail when it is null, empty, or whitespace-only
      // (a person with no email has none by design: they must have none still).
      if (linkOnly) {
        if (currentInvite.channel !== "LINK" || currentInvite.sentToEmail?.trim()) {
          throw new Error("RECIPIENT_MISMATCH: Invitation recipient mismatch.");
        }
      } else {
        if (!currentInvite.sentToEmail || !currentInvite.sentToEmail.trim()) {
          throw new Error("RECIPIENT_MISSING: Invitation has no valid recipient recorded.");
        }

        if (normaliseEmail(currentInvite.sentToEmail) !== targetEmail) {
          throw new Error("RECIPIENT_MISMATCH: Invitation recipient mismatch.");
        }
      }

      // 5b. Revalidate CURRENT membership status inside transaction (prevent deactivation races)
      const currentMembership = await tx.tenantMembership.findUnique({
        where: { id: invite.membershipId },
      });

      if (!currentMembership) {
        throw new Error("MEMBERSHIP_NOT_FOUND: Membership record not found.");
      }

      // 3. Prevent unintended reactivation: reject ineligible membership statuses
      if (currentMembership.status === "DEACTIVATED") {
        throw new Error("MEMBERSHIP_DEACTIVATED: This membership has been deactivated.");
      }
      if (currentMembership.status === "SUSPENDED") {
        throw new Error("MEMBERSHIP_SUSPENDED: This membership has been suspended.");
      }
      if (currentMembership.status !== "INVITED" && currentMembership.status !== "ACTIVE") {
        throw new Error("MEMBERSHIP_INELIGIBLE: Membership is not eligible for acceptance.");
      }

      // 5c. Revalidate CURRENT user status & email inside transaction
      const currentUser = await tx.user.findUnique({
        where: { id: invite.membership.userId },
      });

      if (!currentUser) {
        throw new Error("USER_NOT_FOUND: Invited user record not found.");
      }

      if (currentMembership.tenantId !== currentInvite.tenantId || currentMembership.userId !== currentUser.id) {
        throw new Error("MEMBERSHIP_TENANT_MISMATCH: Membership does not belong to the invitation tenant or intended user.");
      }

      // 3. Prevent unintended reactivation: reject ineligible user statuses
      if (currentUser.status === "DEACTIVATED") {
        throw new Error("USER_DEACTIVATED: This user account has been deactivated.");
      }
      if (currentUser.status === "SUSPENDED") {
        throw new Error("USER_SUSPENDED: This user account has been suspended.");
      }
      if (currentUser.status !== "INVITED" && currentUser.status !== "ACTIVE") {
        throw new Error("USER_INELIGIBLE: User account is not eligible for acceptance.");
      }

      // 2. Fail-closed user-email validation
      // Reject currentUser.email when it is null, empty, or whitespace-only.
      // For a person with no email it must STILL be empty: an email added
      // since the invitation was issued means the invitation is stale.
      if (linkOnly) {
        // TODO(mobile-identity): no email-add feature exists yet. When one does, it must
        // swap this person's Supabase address from hiddenSignInAddress(user.id) to the
        // real email (and re-issue the invitation as EMAIL); until then an email added
        // after a LINK invitation makes that invitation stale, as below.
        if (currentUser.email && currentUser.email.trim()) {
          throw new Error("USER_EMAIL_CHANGED: Employee email was modified after invitation was issued.");
        }
      } else {
        if (!currentUser.email || !currentUser.email.trim()) {
          throw new Error("USER_EMAIL_MISSING: User record has no valid email address.");
        }

        if (normaliseEmail(currentUser.email) !== targetEmail) {
          throw new Error("USER_EMAIL_CHANGED: Employee email was modified after invitation was issued.");
        }
      }

      // Enforce identity-linking preconditions on user:
      // Must not overwrite a conflicting authUserId assigned to another identity.
      if (currentUser.authUserId && currentUser.authUserId !== authUserId) {
        throw new Error(
          `IDENTITY_CONFLICT: User ${currentUser.id} is already linked to authUserId ${currentUser.authUserId}; refusing to overwrite with ${authUserId}.`
        );
      }

      // Also ensure this authUserId is not already bound to a DIFFERENT user record
      const conflictingUser = await tx.user.findFirst({
        where: {
          authUserId,
          id: { not: currentUser.id },
        },
      });

      if (conflictingUser) {
        throw new Error(
          `IDENTITY_CONFLICT: authUserId ${authUserId} is already bound to user ${conflictingUser.id}.`
        );
      }

      // 5d. Perform conditional atomic linking
      // Closure condition: two independent operations attempting to link different Auth identities
      // to the same HRMS user cannot overwrite one another.
      // Do not reactivate a suspended or deactivated account; status must be INVITED or ACTIVE.
      const linkResult = await tx.user.updateMany({
        where: {
          id: currentUser.id,
          status: { in: ["INVITED", "ACTIVE"] },
          OR: [
            { authUserId: null },
            { authUserId },
          ],
        },
        data: {
          authUserId,
          status: "ACTIVE",
        },
      });

      if (linkResult.count !== 1) {
        throw new Error(
          "IDENTITY_CONFLICT: User was linked by another operation or account status is ineligible."
        );
      }

      // Conditional activation: only activate if membership has not been deactivated or suspended concurrently
      const membershipActivation = await tx.tenantMembership.updateMany({
        where: {
          id: invite.membershipId,
          status: { in: ["INVITED", "ACTIVE"] },
        },
        data: { status: "ACTIVE" },
      });

      if (membershipActivation.count === 0) {
        throw new Error("MEMBERSHIP_INELIGIBLE: Membership was deactivated or suspended concurrently.");
      }

      // Conditional finalization: ensure claimToken matches AND invitation has not expired
      const finalizedInvite = await tx.employeeInvite.updateMany({
        where: {
          id: invite.id,
          status: "PROCESSING",
          claimToken,
          expiresAt: { gt: txNow },
        },
        data: {
          status: "ACCEPTED",
          acceptedAt: txNow,
          claimToken: null,
        },
      });

      if (finalizedInvite.count === 0) {
        const recheck = await tx.employeeInvite.findUnique({
          where: { id: invite.id },
          select: { expiresAt: true, status: true, claimToken: true },
        });
        if (recheck && recheck.expiresAt <= new Date()) {
          throw new Error("INVITE_EXPIRED: Invitation expired before finalization.");
        }
        throw new Error("LEASE_LOST: Failed to finalize invite; claim lease lost.");
      }

      acceptedAt = txNow;

      // Mark provisioning operation as completed atomically inside the final transaction
      const opResult = await tx.identityProvisioningOperation.updateMany({
        where: { id: operationId, status: { in: ["PENDING", "AUTH_CREATED"] } },
        data: { status: "COMPLETED", authUserId },
      });

      if (opResult.count !== 1) {
        throw new Error("OPERATION_STATE_CONFLICT: Provisioning operation is not in an active transition state.");
      }

      // Resolve chase request for this invite if one exists
      await tx.actionRequest.updateMany({
        where: {
          tenantId: invite.tenantId,
          subjectType: "employee_invite",
          subjectId: invite.membershipId,
          status: { in: ["PENDING", "SNOOZED"] },
        },
        data: { status: "RESOLVED", resolvedAt: txNow, resolution: "accepted" },
      });

      if (consentEntries.length > 0) {
        await appendConsents(tx, consentEntries);
      }
    }, { timeout: 15_000, maxWait: 10_000 });
  } catch (txErr: unknown) {
    // Compensating action: revert claim if we still hold the lease
    await rollbackInviteClaim();

    const message = txErr instanceof Error ? txErr.message : String(txErr ?? "");

    // Durable reconciliation tracking: record operation failure.
    // Invariant: Never set COMPLETED from the transaction's error handler!
    // A failed transaction must ALWAYS remain in RECONCILIATION_REQUIRED.
    if (operationId) {
      await db.identityProvisioningOperation.updateMany({
        where: {
          id: operationId,
          status: { in: ["PENDING", "AUTH_CREATED"] },
        },
        data: {
          status: "RECONCILIATION_REQUIRED",
          authUserId: authUserId ?? undefined,
          errorDetails: message || "Transaction aborted",
        },
      }).catch((err: unknown) => {
        console.error(`[PROVISIONING_TRACKING_FAILURE] Failed to record RECONCILIATION_REQUIRED for operation ${operationId}:`, err instanceof Error ? err.message : err);
      });

      console.warn(
        `[INVITE_PROVISIONING_FAILED] Operation ${operationId} (invite: ${invite.id}, authUserId: ${authUserId}) retained in RECONCILIATION_REQUIRED. Reason: ${message || "unknown"}`
      );
    }
    if (txErr instanceof NoticeNotPublished) {
      return {
        ok: false,
        error: "We couldn't record your consent just now. Please try again in a few minutes.",
      };
    }
    if (message.includes("LEASE_LOST") || message.includes("INVITE_EXPIRED")) {
      return { ok: false, error: DEAD_LINK };
    }
    if (message.includes("INVITE_REVOKED")) {
      return {
        ok: false,
        error: "This invitation was withdrawn. Ask your admin to send a new one.",
      };
    }
    if (
      message.includes("MEMBERSHIP_DEACTIVATED") ||
      message.includes("USER_DEACTIVATED") ||
      message.includes("MEMBERSHIP_SUSPENDED") ||
      message.includes("USER_SUSPENDED") ||
      message.includes("MEMBERSHIP_INELIGIBLE") ||
      message.includes("USER_INELIGIBLE")
    ) {
      return {
        ok: false,
        error: "This account has been closed. Speak to your admin.",
      };
    }
    if (message.includes("IDENTITY_CONFLICT")) {
      return {
        ok: false,
        error: "Account linking conflict detected. Please contact your administrator.",
      };
    }
    if (
      message.includes("RECIPIENT_MISMATCH") ||
      message.includes("RECIPIENT_MISSING") ||
      message.includes("USER_EMAIL_CHANGED") ||
      message.includes("USER_EMAIL_MISSING") ||
      message.includes("MEMBERSHIP_TENANT_MISMATCH") ||
      message.includes("INVITE_CORRUPTED")
    ) {
      return {
        ok: false,
        error: "The employee profile was modified while this invitation was pending. Ask your admin for a new invitation.",
      };
    }
    return { ok: false, error: "Database error during activation. Please try again." };
  }

  await recordSystemAuditEvent(invite.tenantId, {
    action: "employee.invite_accepted",
    entityType: "membership",
    entityId: invite.membershipId,
    metadata: {
      ...(linkOnly ? {} : { email: targetEmail }),
      role: invite.membership.role.name,
      invitedAt: invite.createdAt.toISOString(),
      acceptedAt: acceptedAt.toISOString(),
    },
  });

  // Signed in as someone else while setting this account's password: send
  // them to sign in as the account they just joined with.
  if (sessionUser && sessionUser.id !== authUserId) {
    return { ok: true, redirectTo: "/sign-in?joined=1" };
  }

  // 7. Automatic sign-in if password was provided and not already signed in
  if (!sessionUser && parsed.data.password) {
    const supabaseClient = await createSupabaseServerClient();
    if (supabaseClient) {
      const { error } = await supabaseClient.auth.signInWithPassword({
        email: targetEmail,
        password: parsed.data.password,
      });
      if (error) {
        return { ok: true, redirectTo: "/sign-in?joined=1" };
      }
    }
  }

  // Set the active tenant cookie so the user enters the newly joined workspace immediately
  try {
    const cookieStore = await cookies();
    cookieStore.set(ACTIVE_TENANT_COOKIE, invite.tenantId, {
      path: "/",
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 30 * 24 * 60 * 60,
    });
  } catch {}

  return { ok: true, redirectTo: "/" };
}
