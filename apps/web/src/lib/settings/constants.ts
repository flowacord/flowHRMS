/**
 * Settings constants shared with client components.
 *
 * These live OUTSIDE `actions.ts` for a reason that cost a production
 * error: a `"use server"` module may only export async functions.
 * Exporting a value from one and importing it into a client component does
 * not fail to compile — `tsc` sees a perfectly good array, lint does not
 * model the boundary, and the build succeeds. It fails when the page
 * renders, with `TypeError: x.map is not a function`, because what crosses
 * the boundary is a server reference rather than the value.
 *
 * Rule: anything a client component reads belongs here. Only async actions
 * belong in actions.ts.
 *
 * The keys below are persisted in TenantPolicy rows. Renaming one silently
 * resets that setting for every tenant — change labels freely, keys never.
 */

/** Timezones a tenant may choose. Storage is always UTC. Defined in
 * @flowhrms/validation, which checks them for the app and the API too. */
export { TIMEZONES } from "@flowhrms/validation";

/** Notification settings (screen A18): event × channel, plus quiet hours. */
export const NOTIFICATION_EVENTS = [
  { key: "attendance_exception", label: "Attendance needs review" },
  { key: "leave_request", label: "Leave requested" },
  { key: "leave_decision", label: "Leave approved or rejected" },
  { key: "task_assigned", label: "Task assigned" },
  { key: "proof_submitted", label: "Proof submitted for review" },
  { key: "proof_decision", label: "Proof reviewed" },
  { key: "overtime_requested", label: "Overtime started" },
  { key: "overtime_decided", label: "Overtime approved or rejected" },
  { key: "overtime_reminder", label: "Reminder to start overtime" },
  // Not listed: "payslip_ready". Nothing tells anyone a payslip is ready —
  // there is no notify() call for it — so an always-on in-app tick against
  // it claimed a notice nobody gets. The key stays reserved for when there
  // is one; saved policies may hold it.
] as const;

/**
 * `defaultOn`: ticked for an event until the company unticks it. Push is,
 * so a company that never opens these settings still has phones buzz.
 */
export const NOTIFICATION_CHANNELS = [
  { key: "in_app", label: "In-app", alwaysOn: true, defaultOn: true },
  { key: "push", label: "Push", alwaysOn: false, defaultOn: true },
  { key: "email", label: "Email", alwaysOn: false, defaultOn: false },
  { key: "whatsapp", label: "WhatsApp", alwaysOn: false, defaultOn: false },
  { key: "sms", label: "SMS", alwaysOn: false, defaultOn: false },
] as const;

export type NotificationEventKey = (typeof NOTIFICATION_EVENTS)[number]["key"];

/** Quiet hours until a company saves its own: 9 pm to 7 am. */
export const DEFAULT_QUIET_HOURS: NotificationPolicy["quietHours"] = {
  enabled: true,
  fromMinutes: 21 * 60,
  toMinutes: 7 * 60,
};

export interface NotificationPolicy {
  /** "event.channel" → enabled. Absent means the channel's `defaultOn`. */
  matrix: Record<string, boolean>;
  quietHours: { enabled: boolean; fromMinutes: number; toMinutes: number };
}
