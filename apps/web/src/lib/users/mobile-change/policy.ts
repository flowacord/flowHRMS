import { normaliseIndianMobile } from "@flowhrms/validation";
import { seesWholeCompany } from "@/lib/authz/scope";
import { privilegeRank } from "@/lib/catalog";
import type { RankFn } from "@/lib/roles/rank";

/**
 * Number-change requests — the pure rules (spec 2026-12-05-mobile-number
 * §6.1–§6.4, §6.7). A person's locked mobile number changes only through an
 * approved request; the server side is ./service.ts.
 *
 * Who may raise one (§6.1): the person themselves, or someone above them —
 * an Owner, Super Admin, Admin or HR anywhere in the company, a Manager or
 * Team Leader only for someone in their reporting line — and, on someone
 * else's behalf, only with a role at least as senior as theirs
 * (PRIVILEGE_RANK, the same rule as deciding). Who decides is in
 * lib/authz/approvals.ts (mobileChangeDecisionRefusal).
 *
 * Nothing here ever echoes a full number back: messages name no number.
 */

export const MOBILE_CHANGE_INVALID = "That isn't a valid Indian mobile number.";
export const MOBILE_CHANGE_SAME = "That is already this person's number.";
export const MOBILE_CHANGE_TAKEN = "This number is already in use.";
export const MOBILE_CHANGE_OPEN = "There is already a request waiting for this person.";
export const MOBILE_CHANGE_NOT_ALLOWED = "You can't request a change for this person.";
export const MOBILE_CHANGE_TOO_MANY = "Too many number change requests. Try again in an hour.";
/** Raising a change: per person asking, website and phone app together. */
export const MOBILE_CHANGE_RAISE_LIMIT = { maxRequests: 10, windowSeconds: 60 * 60 } as const;

export const MOBILE_CHANGE_REASON_MIN = 5;
export const MOBILE_CHANGE_REASON_MAX = 300;
export const MOBILE_CHANGE_REASON_NEEDED = `Write a reason of ${MOBILE_CHANGE_REASON_MIN} to ${MOBILE_CHANGE_REASON_MAX} characters.`;

export const MOBILE_CHANGE_NOTE_MAX = 500;
export const MOBILE_CHANGE_NOTE_NEEDED = "Write a short note so they know why it was rejected.";

/** The ActionRequest subject type; the subject id is the request's id (one tile per company). */
export const MOBILE_CHANGE_SUBJECT = "mobile_change";

/** The approval permission (granted to Owner, Super Admin, Admin, HR, Manager, Team Leader). */
export const MOBILE_CHANGE_PERMISSION = "employees.mobile_change.approve" as const;

/** The reason written into the transaction allowance (lib/users/mobile-lock.ts). */
export function mobileChangeAllowanceReason(requestId: string): string {
  return `request:${requestId}`;
}

/**
 * Where a tile sends the person deciding. One place, so the screens built
 * for it (Task 8) can move it without touching the rules.
 */
export function mobileChangeHref(requestId: string): string {
  return `/mobile-changes?request=${requestId}`;
}

const TEAM_ROLES: ReadonlySet<string> = new Set(["MANAGER", "TEAM_LEADER"]);

/** "+91" and the ten digits, from whatever was typed, or null. */
export function toIndianMobileE164(raw: string): string | null {
  const digits = normaliseIndianMobile(raw);
  return digits ? `+91${digits}` : null;
}

/** The reason, trimmed, or null when it is missing, too short or too long. */
export function cleanReason(raw: string | null | undefined): string | null {
  const reason = (raw ?? "").trim();
  if (reason.length < MOBILE_CHANGE_REASON_MIN || reason.length > MOBILE_CHANGE_REASON_MAX) return null;
  return reason;
}

/**
 * Whether this person may ask for a change to the target's number at all
 * (§6.1), before the number itself is looked at: themselves, or someone above
 * them — company-wide roles anywhere, Managers and Team Leaders in their
 * reporting line — whose role is at least as senior. The phone app's
 * employees list uses it for its "Request number change" flag; the request
 * itself is checked in full by mobileChangeRefusal.
 */
export function mayRaiseMobileChange(input: {
  actorUserId: string;
  targetUserId: string;
  actorRoleKey: string;
  targetRoleKey: string;
  actorInReportingLine: boolean;
  /** Real ranks, custom roles included (lib/roles/rank.ts); built-ins only when left out. */
  rank?: RankFn;
}): boolean {
  const rank = input.rank ?? privilegeRank;
  if (input.actorUserId === input.targetUserId) return true;
  const above =
    seesWholeCompany(input.actorRoleKey) ||
    (TEAM_ROLES.has(input.actorRoleKey) && input.actorInReportingLine);
  return above && rank(input.actorRoleKey) >= rank(input.targetRoleKey);
}

/**
 * Why this request may not be raised, or null when it may. Checked in this
 * order: who is asking, the number itself, then the person's other requests
 * and whether someone else already has the number.
 */
export function mobileChangeRefusal(input: {
  actorUserId: string;
  targetUserId: string;
  actorRoleKey: string;
  /** The person's role in the actor's company: nobody raises for someone above them. */
  targetRoleKey: string;
  actorInReportingLine: boolean;
  hasOpenRequest: boolean;
  newPhone: string;
  currentPhone: string | null;
  newPhoneTaken: boolean;
  rank?: RankFn;
}): string | null {
  if (!mayRaiseMobileChange(input)) return MOBILE_CHANGE_NOT_ALLOWED;

  const phone = toIndianMobileE164(input.newPhone);
  if (!phone) return MOBILE_CHANGE_INVALID;
  if (phone === input.currentPhone) return MOBILE_CHANGE_SAME;
  if (input.hasOpenRequest) return MOBILE_CHANGE_OPEN;
  if (input.newPhoneTaken) return MOBILE_CHANGE_TAKEN;
  return null;
}
