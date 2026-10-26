import { getDb } from "@/lib/db";
import { normaliseEmail } from "./policy";

export interface ReconcileResult {
  inspected: number;
  completed: number;
  ambiguousConflict: number;
  inFlightLease: number;
  orphansIdentified: number;
  unresolvedMissingAuth: number;
  stateChangeConflicts: number;
}

/**
 * Reconciles identity provisioning operations that were interrupted, aborted, or pending.
 *
 * Security & Ownership Invariants:
 * 1. Automatic Deletion Disabled:
 *    - Cross-system Supabase Auth deletion is strictly disabled in background reconciliation.
 *      Unlinked Auth identities are preserved and flagged as ORPHAN_CANDIDATE for operator review.
 * 2. Unconfirmed Auth State Safety:
 *    - An operation without authUserId is NEVER marked CLEANED_UP blindly. External Auth
 *      creation could have succeeded before an application failure; unresolved operations remain
 *      in RECONCILIATION_REQUIRED.
 * 3. Strict Completion Decision:
 *    - An operation is ONLY marked COMPLETED when ALL invariants hold:
 *      a) op.authUserId exists and matches the intended user's authUserId,
 *      b) op.userId matches the active HRMS user record,
 *      c) The associated invitation exists and is in ACCEPTED status,
 *      d) The user's tenant membership exists and is in ACTIVE status,
 *      e) No conflicting or ambiguous mapping exists.
 * 4. Cross-Identity Conflict Isolation:
 *    - If authUserId is linked to a DIFFERENT user in the database, the reconciler flags
 *      the operation as AMBIGUOUS_CONFLICT, logs a high-severity security alert, and preserves
 *      both the identity and audit trail.
 * 5. In-flight Lease Protection:
 *    - Operations whose associated invitation is actively PROCESSING are left untouched
 *      to prevent race conditions with executing acceptance workers.
 * 6. Conditional Terminal Transitions:
 *    - All database updates are conditional on the expected status to prevent overwriting
 *      newer states written by active workers.
 */
export async function reconcileProvisioningOperations(): Promise<ReconcileResult> {
  const db = getDb();
  const safeAgeThreshold = new Date(Date.now() - 15 * 60 * 1000); // 15 mins past active leases

  const pendingOps = await db.identityProvisioningOperation.findMany({
    where: {
      status: { in: ["RECONCILIATION_REQUIRED", "PENDING", "AUTH_CREATED"] },
      createdAt: { lt: safeAgeThreshold },
    },
    include: {
      invite: {
        include: {
          membership: {
            include: { user: true },
          },
        },
      },
      user: true,
    },
  });

  const result: ReconcileResult = {
    inspected: pendingOps.length,
    completed: 0,
    ambiguousConflict: 0,
    inFlightLease: 0,
    orphansIdentified: 0,
    unresolvedMissingAuth: 0,
    stateChangeConflicts: 0,
  };

  for (const op of pendingOps) {
    // Check 1: In-flight lease protection
    // Check if invitation is actively PROCESSING under a valid lease window (< 2 minutes).
    // Stale leases (> 2 minutes) are NOT skipped; they are inspected for recovery.
    if (op.invite) {
      const freshInvite = await db.employeeInvite.findUnique({
        where: { id: op.invite.id },
      });
      if (freshInvite && freshInvite.status === "PROCESSING") {
        const leaseExpiryThreshold = new Date(Date.now() - 2 * 60 * 1000);
        if (freshInvite.claimedAt && freshInvite.claimedAt > leaseExpiryThreshold) {
          result.inFlightLease++;
          continue;
        }
        // Stale lease: proceed to reconcile without overriding an active claim
      }
    }

    // Check 2: Missing authUserId branch
    // A missing authUserId does NOT mean no Auth user was created. External creation could have
    // succeeded before an application crash.
    if (!op.authUserId) {
      // If parent records are missing or invitation is not cleanly closed, retain for reconciliation
      if (!op.invite || !op.user) {
        const updateRes = await db.identityProvisioningOperation.updateMany({
          where: { id: op.id, status: op.status },
          data: {
            status: "RECONCILIATION_REQUIRED",
            errorDetails: "MISSING_PARENT_RECORD: Invitation or user record was deleted while authUserId was unconfirmed.",
          },
        });
        if (updateRes.count === 1) result.unresolvedMissingAuth++;
        else result.stateChangeConflicts++;
        continue;
      }

      // Check if the user record itself ended up linked to an auth identity by this invite's email
      if (op.user.authUserId) {
        // The user was linked, but this operation didn't record it
        const updateRes = await db.identityProvisioningOperation.updateMany({
          where: { id: op.id, status: op.status },
          data: {
            status: "AMBIGUOUS_CONFLICT",
            errorDetails: `UNCONFIRMED_AUTH_LINK: User ${op.user.id} is linked to ${op.user.authUserId}, but operation ${op.id} recorded no authUserId.`,
          },
        });
        if (updateRes.count === 1) result.ambiguousConflict++;
        else result.stateChangeConflicts++;
        continue;
      }

      // If invitation is terminal (EXPIRED, REVOKED, or PENDING past lease) and user has no authUserId:
      // We keep it in RECONCILIATION_REQUIRED with explicit audit notes. Never blindly mark CLEANED_UP!
      const updateRes = await db.identityProvisioningOperation.updateMany({
        where: { id: op.id, status: op.status },
        data: {
          status: "RECONCILIATION_REQUIRED",
          errorDetails: `UNCONFIRMED_AUTH_STATE: Operation ${op.id} has no authUserId recorded. External creation cannot be disproven without manual audit.`,
        },
      });
      if (updateRes.count === 1) result.unresolvedMissingAuth++;
      else result.stateChangeConflicts++;
      continue;
    }

    // op.authUserId is present.
    // Check 3: Check whether authUserId is linked to any HRMS user in PostgreSQL
    const linkedUser = await db.user.findFirst({
      where: { authUserId: op.authUserId },
    });

    if (linkedUser) {
      // Check 3a: Intended user verification
      // If linked to a DIFFERENT user -> AMBIGUOUS_CONFLICT!
      if (!op.userId || linkedUser.id !== op.userId) {
        console.error(
          `[SECURITY_ALERT_IDENTITY_CONFLICT] Reconciler detected cross-identity conflict for operation ${op.id}: ` +
          `authUserId ${op.authUserId} is linked to user ${linkedUser.id} (${linkedUser.email}), ` +
          `but operation was intended for user ${op.userId}. Preserving identity and flagging for investigation.`
        );
        const updateRes = await db.identityProvisioningOperation.updateMany({
          where: { id: op.id, status: op.status },
          data: {
            status: "AMBIGUOUS_CONFLICT",
            errorDetails: `IDENTITY_CONFLICT: authUserId ${op.authUserId} linked to unexpected user ${linkedUser.id} instead of intended user ${op.userId}.`,
          },
        });
        if (updateRes.count === 1) result.ambiguousConflict++;
        else result.stateChangeConflicts++;
        continue;
      }

      // Check 3b: Linked to the INTENDED user. Now verify the complete completion invariant:
      // 1. That exact HRMS user has authUserId === op.authUserId and status ACTIVE
      // 2. Associated invitation exists and is ACCEPTED
      // 3. Invitation recipient (sentToEmail) matches intended user email
      // 4. Required company membership exists and is ACTIVE
      // 5. User and membership are not suspended, revoked, deactivated, or ineligible
      if (!op.invite) {
        // Invitation was deleted (SetNull)
        const updateRes = await db.identityProvisioningOperation.updateMany({
          where: { id: op.id, status: op.status },
          data: {
            status: "RECONCILIATION_REQUIRED",
            errorDetails: "MISSING_INVITE: Intended user is linked, but associated invitation record is missing.",
          },
        });
        if (updateRes.count === 1) result.ambiguousConflict++;
        else result.stateChangeConflicts++;
        continue;
      }

      if (op.invite.status !== "ACCEPTED") {
        // Intended user is linked, but invitation is NOT ACCEPTED (e.g. pending, revoked, expired)
        console.warn(
          `[RECONCILE_INCOMPLETE_INVITE] Operation ${op.id}: user ${linkedUser.id} is linked to ${op.authUserId}, ` +
          `but invite ${op.invite.id} status is ${op.invite.status} (not ACCEPTED). Flagging for reconciliation.`
        );
        const updateRes = await db.identityProvisioningOperation.updateMany({
          where: { id: op.id, status: op.status },
          data: {
            status: "RECONCILIATION_REQUIRED",
            errorDetails: `INCOMPLETE_INVITATION_LIFECYCLE: User linked, but invitation status is ${op.invite.status} rather than ACCEPTED.`,
          },
        });
        if (updateRes.count === 1) result.ambiguousConflict++;
        else result.stateChangeConflicts++;
        continue;
      }

      // Invariant 3: Normalized invitation recipient must match intended user email
      if (
        !op.invite.sentToEmail ||
        !linkedUser.email ||
        normaliseEmail(op.invite.sentToEmail) !== normaliseEmail(linkedUser.email)
      ) {
        const updateRes = await db.identityProvisioningOperation.updateMany({
          where: { id: op.id, status: op.status },
          data: {
            status: "RECONCILIATION_REQUIRED",
            errorDetails: `RECIPIENT_MISMATCH: Invitation recipient (${op.invite.sentToEmail}) does not match linked user email (${linkedUser.email}).`,
          },
        });
        if (updateRes.count === 1) result.ambiguousConflict++;
        else result.stateChangeConflicts++;
        continue;
      }

      const membership = op.invite.membership;
      if (!membership || membership.status !== "ACTIVE" || membership.userId !== linkedUser.id) {
        const updateRes = await db.identityProvisioningOperation.updateMany({
          where: { id: op.id, status: op.status },
          data: {
            status: "RECONCILIATION_REQUIRED",
            errorDetails: `INVALID_MEMBERSHIP_STATE: Membership ${membership?.id} status is ${membership?.status} (expected ACTIVE for user ${linkedUser.id}).`,
          },
        });
        if (updateRes.count === 1) result.ambiguousConflict++;
        else result.stateChangeConflicts++;
        continue;
      }

      // Invariant 4: Invitation tenant must match membership tenant
      if (op.invite.tenantId !== membership.tenantId) {
        const updateRes = await db.identityProvisioningOperation.updateMany({
          where: { id: op.id, status: op.status },
          data: {
            status: "RECONCILIATION_REQUIRED",
            errorDetails: `TENANT_MISMATCH: Invitation tenant ${op.invite.tenantId} does not match membership tenant ${membership.tenantId}.`,
          },
        });
        if (updateRes.count === 1) result.ambiguousConflict++;
        else result.stateChangeConflicts++;
        continue;
      }

      if (linkedUser.status !== "ACTIVE") {
        const updateRes = await db.identityProvisioningOperation.updateMany({
          where: { id: op.id, status: op.status },
          data: {
            status: "RECONCILIATION_REQUIRED",
            errorDetails: `INACTIVE_USER: User ${linkedUser.id} status is ${linkedUser.status} (expected ACTIVE).`,
          },
        });
        if (updateRes.count === 1) result.ambiguousConflict++;
        else result.stateChangeConflicts++;
        continue;
      }

      // All invariants verified! Mark COMPLETED conditionally
      const updateRes = await db.identityProvisioningOperation.updateMany({
        where: { id: op.id, status: op.status },
        data: {
          status: "COMPLETED",
          errorDetails: null,
        },
      });

      if (updateRes.count === 1) {
        result.completed++;
      } else {
        result.stateChangeConflicts++;
      }
      continue;
    }

    // Check 4: Unlinked identity (authUserId exists, but zero users in HRMS link to it)
    // Automatic deletion is STRICTLY DISABLED.
    // Flag as orphan candidate for operator review. NEVER delete automatically.
    result.orphansIdentified++;

    const updateRes = await db.identityProvisioningOperation.updateMany({
      where: { id: op.id, status: op.status },
      data: {
        status: "RECONCILIATION_REQUIRED",
        errorDetails: `ORPHAN_CANDIDATE: Auth identity ${op.authUserId} has no corresponding HRMS user link. Flagged for operator review (automatic deletion disabled).`,
      },
    });

    if (updateRes.count !== 1) {
      result.stateChangeConflicts++;
    }
  }

  return result;
}
