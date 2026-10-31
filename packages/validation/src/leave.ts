import { z } from "zod";
import { isoDate } from "./primitives";

/**
 * Leave: asking for days off, and deciding on a request.
 *
 * The website and the app send a request in different shapes (the app
 * names a category and a half-day flag), so there are two request
 * schemas — built from the same date, reason and order rules.
 */

export const LEAVE_TYPES = ["FULL_DAY", "HALF_DAY", "EMERGENCY"] as const;
export const LEAVE_DECISIONS = ["APPROVED", "REJECTED", "DETAILS_REQUESTED"] as const;

const REASON_MAX = 500;
const reasonTooLong = `Keep the reason to ${REASON_MAX} characters or fewer.`;

const leaveReason = z
  .string({ error: "Tell your manager why you need these days." })
  .trim()
  .min(1, "Tell your manager why you need these days.")
  .max(REASON_MAX, reasonTooLong);

/** The last day cannot come before the first. */
const datesInOrder = <T extends { startDate: string; endDate: string }>(v: T) => v.endDate >= v.startDate;
const DATES_OUT_OF_ORDER = {
  message: "The end date cannot be before the start date.",
  path: ["endDate"],
};

/** Ask for leave on the website (requestLeaveAction, and the offline queue). */
export const leaveRequestSchema = z
  .object({
    type: z.enum(LEAVE_TYPES),
    startDate: isoDate,
    endDate: isoDate,
    halfDayPart: z.enum(["FIRST_HALF", "SECOND_HALF"]).optional(),
    reason: leaveReason,
    /** Idempotency key + original time for requests queued offline. */
    clientRequestId: z.uuid().optional(),
    clientCapturedAt: z.iso.datetime().optional(),
  })
  .refine(datesInOrder, DATES_OUT_OF_ORDER);
export type LeaveRequestInput = z.input<typeof leaveRequestSchema>;

/**
 * Ask for leave from the app (POST /api/v1/leave). The app names the leave
 * type and category in words; the route maps them. A reason is optional
 * there — the route records "Applied via FlowHRMS Mobile" without one.
 */
export const appLeaveRequestSchema = z
  .object({
    leaveType: z.string().trim().max(40).nullish(),
    leaveCategory: z.string().trim().max(60, "Choose a leave category from the list.").nullish(),
    startDate: isoDate,
    endDate: isoDate,
    reason: z.string().trim().max(REASON_MAX, reasonTooLong).nullish(),
    isHalfDay: z.boolean().nullish(),
  })
  .refine(datesInOrder, DATES_OUT_OF_ORDER);
export type AppLeaveRequestInput = z.input<typeof appLeaveRequestSchema>;

/**
 * Approve, reject or ask about a request — website (decideLeaveAction) and
 * app (PATCH /api/v1/leave). Whether a reason is required depends on the
 * decision, and is checked where the decision is made.
 */
export const leaveDecisionSchema = z.object({
  requestId: z.uuid("Choose a leave request."),
  decision: z.enum(LEAVE_DECISIONS, { error: "Choose approve, reject or ask for details." }),
  /** Required on approval: paid or unpaid is an explicit choice. */
  paid: z.boolean().optional(),
  reason: z.string().trim().max(REASON_MAX, reasonTooLong).optional(),
});
export type LeaveDecisionInput = z.input<typeof leaveDecisionSchema>;
