import type { Prisma } from "@/generated/prisma/client";
import type { MembershipSnapshot, PersonSnapshot, StoredFile } from "./deletion-plan";
import { fileBelongs } from "./file-owner";

/**
 * Everything one person's account holds, counted — the input to
 * buildDeletionPlan (deletion-plan.ts). Reads only. Shared by the dry run
 * (scripts/account-deletion-plan.ts, inside a READ ONLY transaction), by
 * closing an account and by the scheduled purge (account-closure.ts).
 *
 * No "server-only": the dry-run script imports it.
 */
type Tx = Prisma.TransactionClient;

export async function readPersonSnapshot(
  tx: Tx,
  who: { userId: string } | { email: string },
): Promise<PersonSnapshot> {
  const user = await tx.user.findFirst({
    where: "userId" in who ? { id: who.userId } : { email: { equals: who.email, mode: "insensitive" } },
  });
  if (!user) throw new Error("No FlowHRMS login found for that email or id.");

  const memberships = await tx.tenantMembership.findMany({
    where: { userId: user.id },
    include: { tenant: { select: { name: true } }, role: { select: { key: true } } },
  });

  const out: MembershipSnapshot[] = [];
  for (const m of memberships) {
    const mid = { membershipId: m.id };
    const tasks = await tx.task.findMany({ where: { assigneeId: m.id }, select: { id: true } });
    const taskIds = tasks.map((t) => t.id);
    const claims = await tx.expenseClaim.findMany({ where: mid, select: { id: true } });

    // Each file, and whether it really sits under its record (file-owner.ts).
    const files: StoredFile[] = [];
    const add = (f: Omit<StoredFile, "verified">, ownerId: string) =>
      files.push({ ...f, verified: fileBelongs(f, m.tenantId, ownerId) });
    if (m.photoPath) add({ kind: "profile photo", bucket: "company-media", path: m.photoPath, recordId: m.id }, m.id);
    for (const d of await tx.employeeDocument.findMany({ where: mid, select: { id: true, path: true } })) {
      add({ kind: "document", bucket: "employee-documents", path: d.path, recordId: d.id }, m.id);
    }
    for (const r of await tx.expenseReceipt.findMany({
      where: { claimId: { in: claims.map((c) => c.id) } },
      select: { id: true, path: true },
    })) {
      add({ kind: "receipt", bucket: "expense-receipts", path: r.path, recordId: r.id }, m.id);
    }
    for (const p of await tx.proofFile.findMany({
      where: { proof: { taskId: { in: taskIds } } },
      select: { id: true, path: true, proof: { select: { taskId: true } } },
    })) {
      add({ kind: "task proof", bucket: "task-proof", path: p.path, recordId: p.id }, p.proof.taskId);
    }
    for (const v of await tx.fieldVisit.findMany({
      where: { ...mid, photoPath: { not: null } },
      select: { id: true, photoPath: true },
    })) {
      add({ kind: "visit photo", bucket: "company-media", path: v.photoPath!, recordId: v.id }, m.id);
    }

    const otherActiveOwners = await tx.tenantMembership.count({
      where: { tenantId: m.tenantId, status: "ACTIVE", role: { key: "OWNER" }, id: { not: m.id } },
    });

    out.push({
      id: m.id,
      tenantId: m.tenantId,
      tenantName: m.tenant.name,
      roleKey: m.role.key,
      status: m.status,
      otherActiveOwners,
      profile: { photoPath: m.photoPath, bloodGroup: m.bloodGroup, fieldVehicleKey: m.fieldVehicleKey },
      counts: {
        attendance: await tx.attendanceRecord.count({ where: mid }),
        leave: await tx.leaveRequest.count({ where: mid }),
        tasks: taskIds.length,
        documents: await tx.employeeDocument.count({ where: mid }),
        expenseClaims: claims.length,
        payrollLines: await tx.payrollLine.count({ where: mid }),
        salaryStructures: await tx.salaryStructure.count({ where: mid }),
        fieldTrips: await tx.fieldTrip.count({ where: mid }),
        fieldVisits: await tx.fieldVisit.count({ where: mid }),
        fieldConveyances: await tx.fieldConveyance.count({ where: mid }),
        routePoints: await tx.routePoint.count({ where: mid }),
        routeSteps: await tx.routeStep.count({ where: mid }),
        routeSignals: await tx.routeSignal.count({ where: mid }),
        routeDays: await tx.routeDay.count({ where: mid }),
        performance:
          (await tx.performanceEvent.count({ where: mid })) +
          (await tx.employeeBadge.count({ where: mid })) +
          (await tx.rewardRedemption.count({ where: mid })) +
          (await tx.kudos.count({ where: { OR: [{ fromMembershipId: m.id }, { toMembershipId: m.id }] } })),
      },
      files,
    });
  }

  const signupTargets = [user.email, user.phone].filter((x): x is string => Boolean(x));
  // Supabase Auth's own table. Unreadable (another database role, a test
  // database): unknown, reported as not found — never a reason to act.
  const authRows = user.authUserId
    ? await tx.$queryRaw<Array<{ id: string }>>`SELECT id::text FROM auth.users WHERE id = ${user.authUserId}::uuid`.catch(
        () => [] as Array<{ id: string }>,
      )
    : [];

  return {
    user: {
      id: user.id,
      displayName: user.displayName,
      hasEmail: Boolean(user.email),
      hasPhone: Boolean(user.phone),
      authUserId: user.authUserId,
      status: user.status,
      isPlatformAdmin: user.isPlatformAdmin,
      closedAt: user.closedAt,
      purgedAt: user.purgedAt,
    },
    authUserExists: authRows.length > 0,
    memberships: out,
    personal: {
      pushDevices: await tx.pushDevice.count({ where: { userId: user.id } }),
      notifications: await tx.notification.count({ where: { userId: user.id } }),
      featureExceptions: await tx.userFeatureException.count({ where: { userId: user.id } }),
      emailVerifications: await tx.emailVerification.count({ where: { userId: user.id } }),
      signupVerifications: signupTargets.length
        ? await tx.signupVerification.count({
            where: { OR: signupTargets.map((t) => ({ target: { equals: t, mode: "insensitive" as const } })) },
          })
        : 0,
      identityOperations: await tx.identityProvisioningOperation.count({ where: { userId: user.id } }),
    },
    retained: {
      consentRecords: await tx.consentRecord.count({ where: { userId: user.id } }),
      dataRequests: await tx.dataRequest.count({ where: { userId: user.id } }),
      auditEvents: await tx.auditEvent.count({ where: { actorUserId: user.id } }),
    },
    openDeletionRequests: await tx.dataRequest.count({
      where: { userId: user.id, type: { in: ["ERASURE", "WITHDRAWAL"] }, status: { in: ["OPEN", "IN_PROGRESS"] } },
    }),
  };
}
