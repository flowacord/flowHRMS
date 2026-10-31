import { NextRequest, NextResponse } from "next/server";
import { fieldErrors, proofNote, taskDetailsSchema } from "@flowhrms/validation";
import { resolveApiAuth, apiAuthError, isUuid } from "@/lib/auth/api-auth";
import type { AppSession } from "@/lib/auth/types";
import { recordAuditEvent } from "@/lib/audit";
import { notify } from "@/lib/notifications";
import { clearActionRequest, raiseTaskProof, SUBJECT } from "@/lib/actions/raise";
import { ALREADY_DECIDED } from "@/lib/authz/approvals";
import { canSee, visibleIds, OUTSIDE_TEAM, type RecordScope } from "@/lib/authz/scope";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { loadEntitlements } from "@/lib/authz/entitlements";
import { evaluateAccess } from "@/lib/authz/flags";
import { awardForTaskCompletion } from "@/lib/performance/award";
import { proofPathOk } from "@/lib/storage/paths";
import { signPrivateFile } from "@/lib/storage/sign";
import {
  cloudinaryDeliveryUrl,
  cloudinaryRefForRecord,
  explainCloudinaryRefMismatch,
  parseOurCloudinaryUrl,
} from "@/lib/cloudinary/server";
import { uploadLog } from "@/lib/cloudinary/log";
import { PROOF_BUCKET } from "@/lib/tasks/bucket";
import { proofReviewRefusal, REVIEWABLE_PROOF_DECISIONS } from "@/lib/tasks/review";

export const dynamic = "force-dynamic";

type TaskStatusEnum = "NOT_STARTED" | "IN_PROGRESS" | "SUBMITTED_FOR_REVIEW" | "COMPLETED";
type TaskPriorityEnum = "HIGH" | "MEDIUM" | "LOW";
type ProofRequirementEnum = "NONE" | "PHOTO" | "FILE";
type ReviewDecision = "APPROVED" | "REJECTED" | "DETAILS_REQUESTED";

/** Same lifetime as the web's signed proof links (lib/tasks/proof-access.ts). */
// Long enough to stay valid while the task list is on screen.
const PROOF_URL_TTL_SECONDS = 10 * 60;
const BAD_PHOTO = "That photo can't be used. Upload it again.";

/**
 * Normalizes DB TaskStatus to mobile UI status
 */
function toMobileStatus(status: TaskStatusEnum): "pending" | "in_progress" | "in_review" | "completed" {
  switch (status) {
    case "IN_PROGRESS":
      return "in_progress";
    case "SUBMITTED_FOR_REVIEW":
      return "in_review";
    case "COMPLETED":
      return "completed";
    case "NOT_STARTED":
    default:
      return "pending";
  }
}

/** A feature switch, evaluated exactly as the web does (lib/authz/flags.ts). */
async function featureOn(session: AppSession, feature: string): Promise<boolean> {
  const entitlements = await loadEntitlements(session.tenant.id, session.user.id);
  return evaluateAccess({ session, entitlements, module: "TASKS", feature }).allowed;
}

/**
 * Who may open a task's proof — the rule of getProofFileUrl
 * (lib/tasks/proof-access.ts): the assignee, the task's creator, or anyone
 * with tasks.manage who has the assignee in their scope.
 */
function mayViewProof(
  session: AppSession,
  scope: RecordScope,
  task: { assigneeId: string; createdById: string },
): boolean {
  const me = session.membership.id;
  if (task.assigneeId === me || task.createdById === me) return true;
  return session.permissions.has("tasks.manage") && canSee(scope, me, task.assigneeId);
}

/**
 * A short-lived link to a stored proof file — never the stored URL itself,
 * and never anything pulled out of free-text notes.
 */
async function proofFileLink(
  path: string,
  tenantId: string,
  taskId: string,
): Promise<string | null> {
  if (path.startsWith("http://") || path.startsWith("https://")) {
    return cloudinaryRefForRecord(path, tenantId, "task-proofs", taskId)
      ? cloudinaryDeliveryUrl(path, PROOF_URL_TTL_SECONDS)
      : null;
  }
  if (!proofPathOk(path, tenantId, taskId)) return null;
  const signed = await signPrivateFile(PROOF_BUCKET, path, PROOF_URL_TTL_SECONDS);
  return signed.ok ? signed.url : null;
}

/** Links typed or stamped into a note are not shown; the proof file is. */
function withoutLinks(note: string | null | undefined): string | null {
  if (!note) return null;
  return note.replace(/https?:\/\/\S+/gi, "[link removed]");
}

/**
 * GET /api/v1/tasks
 * The caller's own tasks; with tasks.view, also their team's and the ones
 * they set — the web's task list (app/(admin)/admin/tasks/page.tsx).
 */
export async function GET(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "TASKS" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const membership = auth.membership;
    const me = session.membership.id;
    const scope = await loadRecordScope(session);

    let where: Record<string, unknown> = { tenantId: session.tenant.id, assigneeId: me };
    if (session.permissions.has("tasks.view")) {
      const visible = visibleIds(scope, me);
      where = {
        tenantId: session.tenant.id,
        ...(visible
          ? { OR: [{ assigneeId: { in: visible } }, { createdById: me }] }
          : {}),
      };
    }

    const tasksToDisplay = await db.task.findMany({
      where,
      include: {
        createdBy: {
          include: { user: { select: { displayName: true } } },
        },
        assignee: {
          include: { user: { select: { displayName: true } } },
        },
        proofs: {
          orderBy: { submittedAt: "desc" },
          take: 1,
          include: {
            files: true,
          },
        },
      },
      orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
      take: 50,
    });

    const formattedTasks = await Promise.all(tasksToDisplay.map(async (t) => {
      const mobileStatus = toMobileStatus(t.status as TaskStatusEnum);
      const dueDateStr = t.dueDate ? t.dueDate.toISOString().split("T")[0] : null;
      const dueTimeStr = t.dueMinutes != null
        ? `${Math.floor(t.dueMinutes / 60).toString().padStart(2, "0")}:${(t.dueMinutes % 60).toString().padStart(2, "0")}`
        : "05:00 PM";

      const assignedToName = t.assignee?.user?.displayName || "Employee";

      const latestProof = t.proofs?.[0];
      const canViewProof = mayViewProof(session, scope, t);
      const storedPath = latestProof?.files?.[0]?.path;
      const proofPhotoUrl =
        canViewProof && storedPath
          ? await proofFileLink(storedPath, session.tenant.id, t.id)
          : null;

      return {
        id: t.id,
        title: t.title,
        description: t.description || "",
        location: membership.tenant?.name || "Main Workplace",
        dueDate: dueDateStr,
        dueTime: dueTimeStr,
        priority: t.priority,
        rawStatus: t.status,
        status: mobileStatus,
        category: t.proofRequirement === "PHOTO" ? "inspection" : t.proofRequirement === "FILE" ? "audit" : "delivery",
        proofRequirement: t.proofRequirement,
        assignedBy: t.createdBy?.user?.displayName || "Manager",
        assignedTo: assignedToName,
        hasSubmittedProof: (t.proofs?.length ?? 0) > 0,
        proofPhotoUrl,
        proofNote: canViewProof ? withoutLinks(latestProof?.note) : null,
        createdAt: t.createdAt.toISOString(),
      };
    }));

    return NextResponse.json(
      {
        ok: true,
        data: formattedTasks,
        counts: {
          all: formattedTasks.length,
          pending: formattedTasks.filter((t) => t.status === "pending" || t.status === "in_progress").length,
          completed: formattedTasks.filter((t) => t.status === "completed" || t.status === "in_review").length,
        },
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
          Pragma: "no-cache",
          Expires: "0",
        },
      }
    );
  } catch (err: unknown) {
    console.error("[API_V1_TASKS_GET]", err);
    return NextResponse.json(
      { ok: false, error: "Tasks could not be loaded. Try again." },
      { status: 500 }
    );
  }
}

/**
 * POST /api/v1/tasks
 * Assign a task — the web's createTaskAction (lib/tasks/actions.ts):
 * tasks.manage, proof type must be switched on, assignee active in this
 * company and inside the caller's scope (or the caller themselves).
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "TASKS", requiredPermission: "tasks.manage" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const membership = auth.membership;
    const body = await req.json().catch(() => ({}));
    const { title, description, priority, dueDate, proofRequirement, assigneeId, assignedTo, location } = body;

    // Title, description and due date by the web's rules
    // (@flowhrms/validation taskDetailsSchema, part of createTaskSchema).
    const details = taskDetailsSchema.safeParse({ title, description, dueDate });
    if (!details.success) {
      return NextResponse.json(
        {
          ok: false,
          error: details.error.issues[0]?.message ?? "Check the task details.",
          fieldErrors: fieldErrors(details.error),
        },
        { status: 400 }
      );
    }
    const cleanTitle = details.data.title;
    const cleanDescription = details.data.description ?? "";

    const upperPriority = typeof priority === "string" ? priority.toUpperCase() : "";
    const validPriority: TaskPriorityEnum =
      upperPriority === "HIGH" || upperPriority === "LOW" ? upperPriority : "MEDIUM";

    const upperProof = typeof proofRequirement === "string" ? proofRequirement.toUpperCase() : "";
    const validProof: ProofRequirementEnum =
      upperProof === "PHOTO" || upperProof === "FILE" ? upperProof : "NONE";

    // Proof type must be an enabled feature (flags are enforced server-side).
    if (validProof !== "NONE") {
      const on = await featureOn(session, validProof === "PHOTO" ? "proof_photo" : "proof_file");
      if (!on) {
        return NextResponse.json(
          { ok: false, error: "That proof type is turned off for your company." },
          { status: 403 }
        );
      }
    }

    // The assignee must be an active member of this company. The app sends
    // a membership id, an email or a display name; a name that more than one
    // person shares is refused rather than guessed.
    const target = typeof (assigneeId || assignedTo) === "string" ? String(assigneeId || assignedTo).trim() : "";
    let assignee;
    if (!target) {
      assignee = await db.tenantMembership.findFirst({
        where: { id: session.membership.id, tenantId: session.tenant.id },
        include: { user: true },
      });
    } else {
      const matches = await db.tenantMembership.findMany({
        where: {
          tenantId: session.tenant.id,
          status: "ACTIVE",
          OR: [
            ...(isUuid(target) ? [{ id: target }] : []),
            { user: { email: { equals: target, mode: "insensitive" as const } } },
            { user: { displayName: { equals: target, mode: "insensitive" as const } } },
          ],
        },
        include: { user: true },
        take: 2,
      });
      if (matches.length > 1) {
        return NextResponse.json(
          { ok: false, error: "More than one person has that name. Choose them from the list again." },
          { status: 409 }
        );
      }
      assignee = matches[0];
    }
    if (!assignee) {
      return NextResponse.json({ ok: false, error: "That employee is no longer available." }, { status: 404 });
    }
    // A Manager assigns within their team, or to themselves.
    if (!canSee(await loadRecordScope(session), session.membership.id, assignee.id)) {
      return NextResponse.json({ ok: false, error: OUTSIDE_TEAM }, { status: 403 });
    }

    const created = await db.task.create({
      data: {
        tenantId: session.tenant.id,
        createdById: session.membership.id,
        assigneeId: assignee.id,
        title: cleanTitle,
        description: cleanDescription || null,
        priority: validPriority,
        dueDate: details.data.dueDate ? new Date(`${details.data.dueDate}T00:00:00.000Z`) : null,
        proofRequirement: validProof,
        status: "NOT_STARTED",
      },
      include: {
        createdBy: {
          include: { user: { select: { displayName: true } } },
        },
      },
    });

    await recordAuditEvent(session, {
      action: "task.created",
      entityType: "task",
      entityId: created.id,
      after: {
        title: created.title,
        assignee: assignee.user.displayName,
        priority: created.priority,
        proofRequirement: created.proofRequirement,
      },
    });

    await notify.taskAssigned(session, assignee.userId, created.title, created.id);

    return NextResponse.json({
      ok: true,
      message: `Task assigned to ${assignee.user.displayName}.`,
      task: {
        id: created.id,
        title: created.title,
        description: created.description || "",
        location: location || membership.tenant?.name || "Main Workplace",
        dueDate: created.dueDate ? created.dueDate.toISOString().split("T")[0] : null,
        dueTime: "05:00 PM",
        priority: created.priority,
        rawStatus: created.status,
        status: "pending",
        category: validProof === "PHOTO" ? "inspection" : "delivery",
        proofRequirement: created.proofRequirement,
        assignedBy: created.createdBy?.user?.displayName || "Manager",
      },
    });
  } catch (err: unknown) {
    console.error("[API_V1_TASKS_POST]", err);
    return NextResponse.json(
      { ok: false, error: "The task could not be created. Try again." },
      { status: 500 }
    );
  }
}

function updatedResponse(message: string, task: { id: string; status: string }) {
  return NextResponse.json({
    ok: true,
    message,
    updated: {
      id: task.id,
      rawStatus: task.status,
      status: toMobileStatus(task.status as TaskStatusEnum),
    },
  });
}

/**
 * PATCH /api/v1/tasks
 * One of three things, each with the web's rules (lib/tasks/actions.ts):
 * - status in_progress: the assignee starts their task (startTaskAction);
 * - status submitted_for_review / note: the assignee sends proof
 *   (submitProofAction);
 * - status completed/approved/rejected or a decision: a reviewer decides
 *   the latest proof (reviewProofAction + lib/tasks/review.ts).
 */
export async function PATCH(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { module: "TASKS" });
    if (!auth.ok) return apiAuthError(auth);

    const db = auth.db;
    const session = auth.session;
    const body = await req.json().catch(() => ({}));
    const { id, status, note, decision, photoUrl, photoName } = body;

    if (!isUuid(id)) {
      return NextResponse.json({ ok: false, error: "Task ID is required." }, { status: 400 });
    }

    const task = await db.task.findFirst({
      where: { id, tenantId: session.tenant.id },
      include: {
        createdBy: true,
        assignee: { include: { user: true } },
        proofs: { orderBy: { submittedAt: "desc" }, take: 1 },
      },
    });
    if (!task) {
      return NextResponse.json({ ok: false, error: "That task is no longer available." }, { status: 404 });
    }

    const lowerStatus = typeof status === "string" ? status.toLowerCase() : "";
    const upperDecision = typeof decision === "string" ? decision.toUpperCase() : "";
    const cleanNote = typeof note === "string" ? note.trim() : "";

    let review: ReviewDecision | null = null;
    if (upperDecision === "APPROVED" || upperDecision === "REJECTED" || upperDecision === "DETAILS_REQUESTED") {
      review = upperDecision;
    } else if (lowerStatus === "completed" || lowerStatus === "approved") {
      review = "APPROVED";
    } else if (lowerStatus === "rejected") {
      review = "REJECTED";
    }

    // ---- Review the latest proof -----------------------------------------
    if (review) {
      if (!session.permissions.has("tasks.manage")) {
        return NextResponse.json(
          { ok: false, error: "You don't have access to this. Ask your company owner if you need it." },
          { status: 403 }
        );
      }
      const reason = (typeof body.reason === "string" ? body.reason.trim() : cleanNote).slice(0, 500) || undefined;
      if (review === "REJECTED" && !reason) {
        return NextResponse.json({ ok: false, error: "Rejecting proof needs a reason." }, { status: 400 });
      }

      const refused = proofReviewRefusal({
        actor: { membershipId: session.membership.id, roleKey: session.membership.roleKey },
        scope: await loadRecordScope(session),
        assigneeId: task.assigneeId,
      });
      if (refused) return NextResponse.json({ ok: false, error: refused }, { status: 403 });

      const proof = task.proofs[0];
      if (!proof) {
        return NextResponse.json({ ok: false, error: "There is no proof to review yet." }, { status: 409 });
      }
      if (!(REVIEWABLE_PROOF_DECISIONS as readonly string[]).includes(proof.decision)) {
        return NextResponse.json({ ok: false, error: ALREADY_DECIDED }, { status: 409 });
      }

      const nextStatus = review === "APPROVED" ? "COMPLETED" : "IN_PROGRESS";
      // First decision wins: the proof write is conditional on it still
      // waiting, and the task moves in the same transaction.
      const decided = await db.$transaction(async (tx) => {
        const written = await tx.taskProof.updateMany({
          where: {
            id: proof.id,
            tenantId: session.tenant.id,
            decision: { in: [...REVIEWABLE_PROOF_DECISIONS] },
          },
          data: {
            decision: review,
            decidedById: session.membership.id,
            decidedAt: new Date(),
            decisionReason: reason,
          },
        });
        if (written.count === 0) return false;
        await tx.task.update({
          where: { id: task.id },
          data: {
            status: nextStatus,
            completedAt: nextStatus === "COMPLETED" ? new Date() : null,
          },
        });
        return true;
      });
      if (!decided) return NextResponse.json({ ok: false, error: ALREADY_DECIDED }, { status: 409 });

      await recordAuditEvent(session, {
        action: `task.proof_${review.toLowerCase()}`,
        entityType: "task",
        entityId: task.id,
        reason,
        before: { status: task.status },
        after: { status: nextStatus, decision: review },
      });
      await clearActionRequest(session, SUBJECT.taskProof, task.id, review);

      if (review === "APPROVED") {
        const detailRounds = await db.taskProof.count({
          where: { taskId: task.id, tenantId: session.tenant.id, decision: "DETAILS_REQUESTED" },
        });
        await awardForTaskCompletion({
          session,
          assigneeMembershipId: task.assigneeId,
          taskId: task.id,
          completedAt: new Date(),
          dueDate: task.dueDate,
          dueMinutes: task.dueMinutes,
          priority: task.priority,
          proof: { firstTimeRight: detailRounds === 0 },
        });
      }

      await notify.proofDecision(session, task.assignee.userId, task.title, task.id, review, reason);

      const name = task.assignee.user.displayName;
      const message =
        review === "APPROVED"
          ? "Approved. The task is marked Completed."
          : review === "REJECTED"
            ? `Rejected. ${name} has been told why.`
            : `Details requested from ${name}.`;
      return updatedResponse(message, { id: task.id, status: nextStatus });
    }

    // Starting and sending proof are the assignee's alone.
    if (task.assigneeId !== session.membership.id) {
      return NextResponse.json({ ok: false, error: "That task is no longer available." }, { status: 404 });
    }

    // ---- Start ------------------------------------------------------------
    if (lowerStatus === "in_progress") {
      if (task.status !== "NOT_STARTED") {
        return updatedResponse("This task is already started.", task);
      }
      await db.task.update({
        where: { id: task.id },
        data: { status: "IN_PROGRESS", startedAt: new Date() },
      });
      await recordAuditEvent(session, {
        action: "task.started",
        entityType: "task",
        entityId: task.id,
        before: { status: task.status },
        after: { status: "IN_PROGRESS" },
      });
      return updatedResponse("Task started.", { id: task.id, status: "IN_PROGRESS" });
    }

    // ---- Send proof -------------------------------------------------------
    if (lowerStatus === "submitted_for_review" || lowerStatus === "in_review" || cleanNote) {
      const noteCheck = proofNote.safeParse(cleanNote);
      if (!noteCheck.success) {
        return NextResponse.json(
          { ok: false, error: noteCheck.error.issues[0]?.message, fieldErrors: { note: noteCheck.error.issues[0]?.message } },
          { status: 400 }
        );
      }
      // The app uploaded the photo itself, so the link is untrusted: it must
      // be a file on our Cloudinary account, in this company's task-proof
      // folder for this task.
      let photo: string | null = null;
      if (photoUrl !== undefined && photoUrl !== null && photoUrl !== "") {
        if (
          typeof photoUrl !== "string" ||
          !cloudinaryRefForRecord(photoUrl, session.tenant.id, "task-proofs", task.id)
        ) {
          uploadLog("warn", "save:refused", {
            route: "tasks",
            company: session.tenant.id,
            member: session.membership.id,
            task: task.id,
            why: explainCloudinaryRefMismatch(photoUrl, session.tenant.id, "task-proofs", task.id),
          });
          return NextResponse.json({ ok: false, error: BAD_PHOTO }, { status: 400 });
        }
        photo = photoUrl;
      }

      // A task requiring proof cannot be sent without proof on file.
      if (task.proofRequirement !== "NONE" && !photo) {
        uploadLog("warn", "save:refused", {
          route: "tasks",
          company: session.tenant.id,
          member: session.membership.id,
          task: task.id,
          why: `proof required (${task.proofRequirement}) but no file link sent`,
        });
        return NextResponse.json(
          {
            ok: false,
            error:
              task.proofRequirement === "PHOTO"
                ? "Add a photo before sending this for review."
                : "Add a file before sending this for review.",
          },
          { status: 400 }
        );
      }

      const fileName =
        typeof photoName === "string" && photoName.trim()
          ? photoName.trim().slice(0, 100)
          : "photo_proof.jpg";

      const proof = await db.taskProof.create({
        data: {
          tenantId: session.tenant.id,
          taskId: task.id,
          submittedById: session.membership.id,
          note: cleanNote || null,
          files: photo
            ? {
                create: [
                  {
                    tenantId: session.tenant.id,
                    path: photo,
                    name: fileName,
                    mime: "image/jpeg",
                    sizeBytes: 1024,
                  },
                ],
              }
            : undefined,
        },
      });

      if (photo) {
        uploadLog("info", "save:ok", {
          route: "tasks",
          company: session.tenant.id,
          member: session.membership.id,
          task: task.id,
          proof: proof.id,
          publicId: parseOurCloudinaryUrl(photo)?.publicId ?? null,
        });
      }

      // No proof requirement and no file: completing directly is allowed.
      const nextStatus = task.proofRequirement === "NONE" && !photo ? "COMPLETED" : "SUBMITTED_FOR_REVIEW";
      await db.task.update({
        where: { id: task.id },
        data: {
          status: nextStatus,
          completedAt: nextStatus === "COMPLETED" ? new Date() : null,
        },
      });

      await recordAuditEvent(session, {
        action: "task.proof_submitted",
        entityType: "task",
        entityId: task.id,
        after: { proofId: proof.id, files: photo ? 1 : 0, status: nextStatus },
      });

      if (task.createdById !== session.membership.id) {
        await notify.proofSubmitted(session, task.createdBy.userId, task.title, task.id);
      }
      if (nextStatus === "SUBMITTED_FOR_REVIEW") {
        await raiseTaskProof(session, task.id, session.membership.id, session.user.displayName, task.title);
      } else {
        await awardForTaskCompletion({
          session,
          assigneeMembershipId: session.membership.id,
          taskId: task.id,
          completedAt: new Date(),
          dueDate: task.dueDate,
          dueMinutes: task.dueMinutes,
          priority: task.priority,
        });
      }

      return updatedResponse(
        nextStatus === "COMPLETED" ? "Task marked complete." : "Proof sent for review.",
        { id: task.id, status: nextStatus }
      );
    }

    return NextResponse.json(
      { ok: false, error: "Status must be in_progress, submitted_for_review, completed or rejected." },
      { status: 400 }
    );
  } catch (err: unknown) {
    console.error("[API_V1_TASKS_PATCH]", err);
    return NextResponse.json(
      { ok: false, error: "The task could not be updated. Try again." },
      { status: 500 }
    );
  }
}
