import { overtimeAmount } from "@/lib/overtime/policy";

/**
 * Overtime in payroll — pure, no I/O (spec 2026-12-05-overtime-design
 * §6.13). The preview reads the period's requests and hands them here:
 *
 * - APPROVED requests with their minutes are paid. The amount is what the
 *   approval recorded; when it is missing it is worked out from the
 *   approved minutes and the rate snapshotted at approval. Overtime
 *   switched off later does not unpay an approval.
 * - PENDING requests block approval, and so does an approval given while
 *   the overtime still ran (its minutes are counted when it ends).
 * - REJECTED requests are ignored.
 *
 * Decimals from the database arrive as Prisma Decimals or strings; they
 * are read with Number, and null means missing.
 */

export interface PayrollOvertimeRequest {
  membershipId: string;
  status: string;
  approvedMinutes: number | null;
  ratePerHour: unknown;
  amount: unknown;
}

function toNumber(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Approved minutes and rupees per person; only approvals whose minutes are known. */
export function approvedOvertime(
  requests: readonly PayrollOvertimeRequest[],
): Map<string, { minutes: number; amount: number }> {
  const sums = new Map<string, { minutes: number; amount: number }>();
  for (const r of requests) {
    if (r.status !== "APPROVED" || r.approvedMinutes == null) continue;
    const amount =
      toNumber(r.amount) ?? overtimeAmount(r.approvedMinutes, toNumber(r.ratePerHour) ?? 0);
    const sum = sums.get(r.membershipId) ?? { minutes: 0, amount: 0 };
    sum.minutes += r.approvedMinutes;
    sum.amount += amount;
    sums.set(r.membershipId, sum);
  }
  return sums;
}

/**
 * The run-level blocker for overtime not yet payable, e.g.
 * "2 overtime requests are waiting for a decision." Null when none is.
 */
export function overtimeBlocker(requests: readonly PayrollOvertimeRequest[]): string | null {
  const pending = requests.filter((r) => r.status === "PENDING").length;
  const running = requests.filter(
    (r) => r.status === "APPROVED" && r.approvedMinutes == null,
  ).length;
  const count = pending + running;
  if (count === 0) return null;
  const subject = count === 1 ? "1 overtime request is" : `${count} overtime requests are`;
  return running > 0
    ? `${subject} waiting for a decision or still running.`
    : `${subject} waiting for a decision.`;
}
