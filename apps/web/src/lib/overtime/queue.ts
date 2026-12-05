import "server-only";

import { getDb } from "@/lib/db";
import type { AppSession } from "@/lib/auth/types";
import { seesWholeCompany } from "@/lib/authz/scope";
import type { OvertimeQueueItem } from "@/app/(admin)/admin/attendance/overtime/OvertimeQueue";
import { effectiveRate, type WorkPolicy } from "./policy";
import { overtimeDayLabel, overtimeLastedMinutes, overtimeTimeRange } from "./screens";
import type { OvertimeView } from "./service";

/**
 * The approval cards for the rows this session can decide, for the admin
 * Overtime page and the Team overtime section of the Attendance page
 * alike. What approving would pay — the person's own rate, else the
 * company's — is shown to company-wide roles only. Tenant-scoped.
 */
export async function overtimeQueueItems(
  session: AppSession,
  rows: readonly OvertimeView[],
  policy: WorkPolicy | null,
): Promise<OvertimeQueueItem[]> {
  const decide = rows.filter((r) => r.canDecide);
  const rates = new Map<string, number>();
  if (seesWholeCompany(session.membership.roleKey) && policy && decide.length > 0) {
    const members = await getDb().tenantMembership.findMany({
      where: { tenantId: session.tenant.id, id: { in: [...new Set(decide.map((r) => r.membershipId))] } },
      select: { id: true, overtimeRatePerHour: true },
    });
    for (const m of members) {
      const own = m.overtimeRatePerHour == null ? null : Number(m.overtimeRatePerHour);
      rates.set(m.id, effectiveRate(policy, Number.isFinite(own) ? own : null));
    }
  }
  const tz = session.tenant.timezone;
  return decide.map((r) => ({
    id: r.id,
    name: r.name,
    date: overtimeDayLabel(r.workDate),
    timeRange: overtimeTimeRange(r, tz),
    running: r.running,
    insideMinutes: r.insideMinutes,
    outsideMinutes: r.outsideMinutes,
    unknownMinutes: r.unknownMinutes,
    lastedMinutes: overtimeLastedMinutes(r),
    ratePerHour: rates.get(r.membershipId) ?? null,
  }));
}
