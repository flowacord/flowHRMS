import { z } from "zod";
import { optionalIsoDate, optionalText, recordId } from "./primitives";

/**
 * Tasks: assigning one, sending proof, and reviewing that proof.
 */

export const TASK_PRIORITIES = ["HIGH", "MEDIUM", "LOW"] as const;
export const PROOF_REQUIREMENTS = ["NONE", "PHOTO", "FILE"] as const;
export const PROOF_DECISIONS = ["APPROVED", "REJECTED", "DETAILS_REQUESTED"] as const;

/**
 * What the task says and when it is due. The app (POST /api/v1/tasks)
 * checks these, then picks the assignee, priority and proof type its own
 * way (it may name the assignee by email or name).
 */
export const taskDetailsSchema = z.object({
  title: z
    .string({ error: "Give the task a title." })
    .trim()
    .min(1, "Give the task a title.")
    .max(200, "Keep the title to 200 characters or fewer."),
  description: optionalText("the description", 2000),
  dueDate: optionalIsoDate,
});

/** Assign a task on the website (createTaskAction). */
export const createTaskSchema = taskDetailsSchema.extend({
  assigneeId: recordId("Choose who this is for."),
  priority: z.enum(TASK_PRIORITIES),
  proofRequirement: z.enum(PROOF_REQUIREMENTS),
});
export type CreateTaskInput = z.input<typeof createTaskSchema>;

/** The note sent with proof, website and app alike. */
export const proofNote = optionalText("the note", 1000);

/** Review the latest proof on a task (reviewProofAction, PATCH /api/v1/tasks). */
export const proofReviewSchema = z.object({
  taskId: z.uuid(),
  decision: z.enum(PROOF_DECISIONS),
  reason: optionalText("the reason", 500),
});
export type ProofReviewInput = z.input<typeof proofReviewSchema>;
