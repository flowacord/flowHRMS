/**
 * Who may decide a leave request or an attendance exception, and while it
 * can still be decided — pure, so the actions, their queues and the
 * approval tiles all apply the same rules (Hardening batch 2).
 *
 * 1. Nobody decides their own request (USER-ROLES.md, Amendment 1). The
 *    Owner is the one exception: nobody sits above them, so refusing would
 *    leave their leave undecidable for ever.
 * 2. "Ask for details" is a question, not an ending. A request waiting on
 *    an answer can still be approved or rejected; only a final decision
 *    closes it.
 * 3. The first final decision wins. The actions make the write itself
 *    conditional on one of these statuses, so two approvers pressing at
 *    once cannot both succeed.
 */

import { privilegeRank } from "@/lib/catalog";
import type { RankFn } from "@/lib/roles/rank";
// scope.ts imports this file too; only functions cross, called at run time.
import { decisionScopeRefusal, type RecordScope } from "./scope";

/** Statuses a decision may still move a request out of. */
export const DECIDABLE_STATUSES = ["PENDING", "DETAILS_REQUESTED"] as const;

export type DecidableStatus = (typeof DECIDABLE_STATUSES)[number];

export function isDecidable(status: string): status is DecidableStatus {
  return (DECIDABLE_STATUSES as readonly string[]).includes(status);
}

/** Said to the approver who lost the race, or who opened a stale card. */
export const ALREADY_DECIDED =
  "Already decided. Open the activity log to see who decided.";

/**
 * Asking for details sends the employee the question word for word; an
 * empty one would leave them guessing what to add.
 */
export const QUESTION_NEEDED = "Write your question, so they know what to answer.";

/** The Owner has nobody above them, so they alone may decide their own. */
export function mayDecideOwn(roleKey: string): boolean {
  return roleKey === "OWNER";
}

export interface Decider {
  membershipId: string;
  roleKey: string;
}

const OWN: Record<"leave" | "attendance", string> = {
  leave: "You can't decide your own leave. Another approver has to.",
  attendance: "You can't review your own attendance. Another approver has to.",
};

/** Why `actor` may not decide this request themselves, or null if they may. */
export function selfDecisionRefusal(input: {
  actor: Decider;
  /** Whose request it is. */
  subjectMembershipId: string;
  kind: "leave" | "attendance";
}): string | null {
  if (input.subjectMembershipId !== input.actor.membershipId) return null;
  return mayDecideOwn(input.actor.roleKey) ? null : OWN[input.kind];
}

/**
 * Where-clause fragment that keeps someone's own requests out of the queue
 * they decide from — they would only be refused on pressing. Owners keep
 * theirs, because they may decide them.
 */
export function withoutOwn(actor: Decider): { membershipId?: { not: string } } {
  return mayDecideOwn(actor.roleKey) ? {} : { membershipId: { not: actor.membershipId } };
}

/* ------------------------------------------------------------------------
 * Number-change requests (spec 2026-12-05-mobile-number §6.2–§6.3)
 * --------------------------------------------------------------------- */

export const MOBILE_CHANGE_OWN = "You can't decide a change to your own number.";
export const MOBILE_CHANGE_RAISER =
  "You asked for this change, so someone else has to decide it.";
export const MOBILE_CHANGE_NO_PERMISSION = "You can't decide this request.";
export const MOBILE_CHANGE_BELOW = "Only someone above them can decide a change to their number.";

/**
 * Why `decider` may not decide a change to `target`'s number in this
 * company, or null if they may. The same rule picks the tile's audience
 * (lib/users/mobile-change/service.ts), so a tile never reaches someone who
 * would be refused on pressing.
 *
 * - The person whose number it is, and whoever raised the request, never
 *   decide it — Owners included, and whatever permission they hold.
 * - The decider needs `employees.mobile_change.approve`.
 * - "Someone above them" (§6.2–§6.3): the decider's role carries at least
 *   the person's authority (PRIVILEGE_RANK). So an Owner's number goes to
 *   the other Owners, and a lone Admin's to nobody in the company — both
 *   then go to Flowacord. A number decides who can sign in as someone, so
 *   a lower role must never move a higher one's.
 * - Managers and Team Leaders decide only for people in their reporting
 *   line, direct or indirect (decisionScopeRefusal, record scope).
 */
export function mobileChangeDecisionRefusal(input: {
  decider: { userId: string; membershipId: string; roleKey: string };
  hasPermission: boolean;
  target: { userId: string; membershipId: string; roleKey: string };
  raisedById: string;
  /** The decider's record scope (lib/authz/record-scope.ts). */
  scope: RecordScope;
  /** Real ranks, custom roles included (lib/roles/rank.ts); built-ins only when left out. */
  rank?: RankFn;
}): string | null {
  const rank = input.rank ?? privilegeRank;
  if (input.decider.userId === input.target.userId) return MOBILE_CHANGE_OWN;
  if (input.decider.userId === input.raisedById) return MOBILE_CHANGE_RAISER;
  if (!input.hasPermission) return MOBILE_CHANGE_NO_PERMISSION;
  if (rank(input.decider.roleKey) < rank(input.target.roleKey)) {
    return MOBILE_CHANGE_BELOW;
  }
  return decisionScopeRefusal(input.scope, input.decider.membershipId, input.target.membershipId);
}
