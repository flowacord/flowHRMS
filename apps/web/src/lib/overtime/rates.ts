import type { AppSession } from "@/lib/auth/types";
import { getDb } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { OVERTIME_RATE_MAX } from "./policy";

export const MAX_RATE_ROWS = 500;

export interface RateRow {
  membershipId: string;
  /** Rupees per hour; null goes back to the company rate. */
  ratePerHour: number | null;
}

export type RatesResult = { ok: true; message: string } | { ok: false; error: string };

/** Checks the rows; returns a plain message when they can't be saved. */
const MEMBERSHIP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_IN_COMPANY = "One of these people isn't in your company.";

export function rateRowsRefusal(rows: unknown): string | null {
  if (!Array.isArray(rows)) return "Send a list of rates.";
  if (rows.length > MAX_RATE_ROWS) return `Up to ${MAX_RATE_ROWS} people can be saved at a time.`;
  const seen = new Set<string>();
  for (const row of rows) {
    const r = row as Partial<RateRow> | null;
    if (!r || typeof r.membershipId !== "string" || !r.membershipId) return "Check the list of people.";
    // Not an id at all: nobody in the company (the database would refuse
    // the lookup outright, a 500, rather than find no one).
    if (!MEMBERSHIP_ID.test(r.membershipId)) return NOT_IN_COMPANY;
    if (seen.has(r.membershipId)) return "A person is listed twice.";
    seen.add(r.membershipId);
    if (r.ratePerHour === null) continue;
    if (typeof r.ratePerHour !== "number" || !Number.isFinite(r.ratePerHour)) {
      return "A rate must be a number of rupees, or empty for the company rate.";
    }
    if (r.ratePerHour < 0 || r.ratePerHour > OVERTIME_RATE_MAX) {
      return `A rate must be between 0 and ${OVERTIME_RATE_MAX} rupees an hour.`;
    }
  }
  return null;
}

/**
 * Saves per-person overtime rates for the session's company. The caller has
 * already checked `policy.edit`. Everyone listed must belong to the company;
 * otherwise nothing is saved.
 */
export async function saveOvertimeRates(session: AppSession, rows: RateRow[]): Promise<RatesResult> {
  const refusal = rateRowsRefusal(rows);
  if (refusal) return { ok: false, error: refusal };
  if (rows.length === 0) return { ok: true, message: "No changes to save." };

  const db = getDb();
  const tenantId = session.tenant.id;
  const existing = await db.tenantMembership.findMany({
    where: { tenantId, id: { in: rows.map((r) => r.membershipId) } },
    select: { id: true, overtimeRatePerHour: true },
  });
  if (existing.length !== rows.length) {
    return { ok: false, error: NOT_IN_COMPANY };
  }

  await db.$transaction(
    rows.map((r) =>
      db.tenantMembership.updateMany({
        where: { id: r.membershipId, tenantId },
        data: { overtimeRatePerHour: r.ratePerHour },
      }),
    ),
  );

  const before = Object.fromEntries(
    existing.map((m) => [m.id, m.overtimeRatePerHour == null ? null : Number(m.overtimeRatePerHour)]),
  );
  await recordAuditEvent(session, {
    action: "policy.overtime_rates_changed",
    entityType: "tenant_policy",
    entityId: tenantId,
    before,
    after: Object.fromEntries(rows.map((r) => [r.membershipId, r.ratePerHour])),
    metadata: { people: rows.length },
  });

  return { ok: true, message: `Saved rates for ${rows.length} ${rows.length === 1 ? "person" : "people"}.` };
}
