import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { checkAccess } from "@/lib/authz/guard";
import { seesWholeCompany } from "@/lib/authz/scope";
import { getDb } from "@/lib/db";
import { devFixtureOffline } from "@/lib/auth/fixture";
import { Alert } from "@/components/ui/Alert";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatusChip } from "@/components/ui/StatusChip";
import { Table } from "@/components/ui/Table";
import { ParamSelect } from "@/components/filters/ParamSelect";
import { AttendanceTabs } from "@/components/attendance/AttendanceTabs";
import { formatDuration } from "@/lib/attendance/policy";
import { formatRupees } from "@/lib/payroll/engine";
import { effectiveRate } from "@/lib/overtime/policy";
import {
  listOvertime,
  loadWorkPolicy,
  overtimeMonthSummary,
  type OvertimeView,
} from "@/lib/overtime/service";
import {
  monthLabel,
  monthOptions,
  overtimeLastedMinutes,
  overtimeStatusChip,
  overtimeTimeRange,
  resolveMonth,
} from "@/lib/overtime/screens";
import { OvertimeQueue } from "./OvertimeQueue";

export const metadata: Metadata = { title: "Overtime" };

/** "Fri, 4 Dec" for a stored work date (date-only, so read in UTC). */
function dayLabel(workDate: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${workDate}T00:00:00.000Z`));
}

const money = (value: number | null) => (value == null ? "—" : formatRupees(value));

/**
 * Attendance → Overtime (spec 2026-12-05-overtime-design §6.12): the
 * requests waiting for a decision, the ones already decided this month,
 * and — for company-wide roles — the month per person with the CSV.
 * Who may decide whose overtime is the service's rule (manager,
 * department head, HR, admins; never your own), so the list here is
 * exactly what `listOvertime` returns for the team view.
 */
export default async function AdminOvertimePage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string | string[] }>;
}) {
  const { session, decision } = await checkAccess({ module: "ATTENDANCE" });
  if (!decision.allowed) redirect("/unauthorized");

  const tz = session.tenant.timezone;
  const now = new Date();
  const params = await searchParams;
  const month = resolveMonth(params.month, now, tz);
  const current = resolveMonth(undefined, now, tz);
  const wide = seesWholeCompany(session.membership.roleKey);

  const offline = devFixtureOffline();
  const [policy, team, summary] = offline
    ? [null, [] as OvertimeView[], { rows: [], totalAmount: 0 }]
    : await Promise.all([
        loadWorkPolicy(session.tenant.id),
        listOvertime(session, { view: "team", month }),
        overtimeMonthSummary(session, month),
      ]);

  const waiting = team.filter((r) => r.canDecide);
  const decided = team.filter((r) => !r.canDecide);

  // What approving would pay: the rate approving uses (the person's own,
  // else the company's). Money is shown to company-wide roles only.
  const rates = new Map<string, number>();
  if (wide && policy && waiting.length > 0) {
    const members = await getDb().tenantMembership.findMany({
      where: { tenantId: session.tenant.id, id: { in: [...new Set(waiting.map((r) => r.membershipId))] } },
      select: { id: true, overtimeRatePerHour: true },
    });
    for (const m of members) {
      const own = m.overtimeRatePerHour == null ? null : Number(m.overtimeRatePerHour);
      rates.set(m.id, effectiveRate(policy, Number.isFinite(own) ? own : null));
    }
  }

  const label = monthLabel(month);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="font-heading text-h1 text-text-primary">Attendance</h1>
        <ParamSelect param="month" label="Month" options={monthOptions(current, month)} selected={month} />
      </div>

      <AttendanceTabs current="overtime" />

      {policy && !policy.overtimeEnabled && (
        <Alert variant="info" title="Overtime is switched off.">
          Nobody can start overtime now. Requests already made can still be decided here.
        </Alert>
      )}

      <section aria-labelledby="overtime-waiting">
        <h2 id="overtime-waiting" className="mb-3 font-heading text-h2 text-text-primary">
          To decide ({waiting.length})
        </h2>
        {waiting.length === 0 ? (
          <Card flush>
            <EmptyState
              title={`No overtime to decide for ${label}.`}
              body="New requests appear here as soon as someone starts overtime."
            />
          </Card>
        ) : (
          <OvertimeQueue
            minimumMinutes={policy?.overtimeMinimumMinutes ?? 0}
            items={waiting.map((r) => ({
              id: r.id,
              name: r.name,
              date: dayLabel(r.workDate),
              timeRange: overtimeTimeRange(r, tz),
              running: r.running,
              insideMinutes: r.insideMinutes,
              outsideMinutes: r.outsideMinutes,
              unknownMinutes: r.unknownMinutes,
              lastedMinutes: overtimeLastedMinutes(r),
              ratePerHour: rates.get(r.membershipId) ?? null,
            }))}
          />
        )}
      </section>

      {decided.length > 0 && (
        <section aria-labelledby="overtime-decided">
          <h2 id="overtime-decided" className="mb-3 font-heading text-h2 text-text-primary">
            Decided in {label}
          </h2>
          <Table<OvertimeView>
            caption={`Overtime decided in ${label}`}
            rows={decided}
            rowKey={(r) => r.id}
            columns={[
              { key: "name", header: "Employee", rowHeader: true, render: (r) => r.name },
              { key: "date", header: "Date", render: (r) => dayLabel(r.workDate) },
              { key: "time", header: "Time", numeric: true, render: (r) => overtimeTimeRange(r, tz) },
              { key: "inside", header: "Inside", numeric: true, render: (r) => minutes(r.insideMinutes) },
              { key: "outside", header: "Outside", numeric: true, render: (r) => minutes(r.outsideMinutes) },
              { key: "unknown", header: "No location", numeric: true, render: (r) => minutes(r.unknownMinutes) },
              { key: "approved", header: "Approved", numeric: true, render: (r) => approvedLabel(r) },
              ...(wide ? [{ key: "amount", header: "Amount", numeric: true, render: (r: OvertimeView) => money(r.amount) }] : []),
              {
                key: "status",
                header: "Status",
                render: (r) => (
                  <div className="flex flex-col gap-0.5">
                    <StatusChip status={overtimeStatusChip(r.status)} size="sm" />
                    {r.decidedByName && <span className="text-caption text-text-secondary">by {r.decidedByName}</span>}
                    {r.status === "REJECTED" && r.decisionReason && (
                      <span className="text-caption text-text-secondary">Reason: {r.decisionReason}</span>
                    )}
                  </div>
                ),
              },
            ]}
            renderMobileCard={(r) => (
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-body font-semibold text-text-primary">{r.name}</p>
                  <StatusChip status={overtimeStatusChip(r.status)} size="sm" />
                </div>
                <p className="mt-1 font-mono text-data text-text-secondary tabular-nums">
                  {dayLabel(r.workDate)} · {overtimeTimeRange(r, tz)}
                </p>
                <p className="mt-1 font-mono text-data text-text-secondary tabular-nums">
                  Inside {minutes(r.insideMinutes)} · Outside {minutes(r.outsideMinutes)} · No location{" "}
                  {minutes(r.unknownMinutes)}
                </p>
                <p className="mt-1 text-secondary text-text-secondary">
                  Approved {approvedLabel(r)}
                  {wide && r.amount != null ? ` · ${money(r.amount)}` : ""}
                  {r.decidedByName ? ` · by ${r.decidedByName}` : ""}
                </p>
                {r.status === "REJECTED" && r.decisionReason && (
                  <p className="mt-1 text-secondary text-text-secondary">Reason: {r.decisionReason}</p>
                )}
              </Card>
            )}
          />
        </section>
      )}

      {wide && (
        <section aria-labelledby="overtime-summary">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 id="overtime-summary" className="font-heading text-h2 text-text-primary">
              {label} summary
            </h2>
            <a
              href={`/admin/attendance/overtime/export?month=${month}`}
              download
              className="inline-flex h-button items-center justify-center rounded-button border border-border-default bg-surface-default px-button-x text-button font-medium text-text-primary hover:bg-surface-hover"
            >
              Download CSV
            </a>
          </div>
          <p className="mb-3 text-secondary text-text-secondary">
            Total approved overtime pay:{" "}
            <span className="font-mono text-data font-semibold text-text-primary tabular-nums">
              {formatRupees(summary.totalAmount)}
            </span>
          </p>
          <Table
            caption={`Overtime per person, ${label}`}
            rows={summary.rows}
            rowKey={(r) => r.membershipId}
            empty={
              <Card flush>
                <EmptyState title={`No overtime in ${label}.`} body="Approved overtime is added up here by person." />
              </Card>
            }
            columns={[
              {
                key: "name",
                header: "Employee",
                rowHeader: true,
                render: (r) => (
                  <>
                    {r.name}
                    {r.employeeCode && (
                      <span className="ml-2 text-caption font-normal text-text-secondary">{r.employeeCode}</span>
                    )}
                  </>
                ),
              },
              { key: "approved", header: "Approved", numeric: true, render: (r) => formatDuration(r.approvedMinutes) },
              { key: "rate", header: "Rate per hour", numeric: true, render: (r) => formatRupees(r.ratePerHour) },
              { key: "amount", header: "Amount", numeric: true, render: (r) => formatRupees(r.amount) },
              { key: "pending", header: "Pending", numeric: true, render: (r) => r.pending },
            ]}
            renderMobileCard={(r) => (
              <Card>
                <p className="text-body font-semibold text-text-primary">
                  {r.name}
                  {r.employeeCode && (
                    <span className="ml-2 text-caption font-normal text-text-secondary">{r.employeeCode}</span>
                  )}
                </p>
                <p className="mt-1 font-mono text-data text-text-secondary tabular-nums">
                  {formatDuration(r.approvedMinutes)} at {formatRupees(r.ratePerHour)}/hour ·{" "}
                  {formatRupees(r.amount)}
                </p>
                {r.pending > 0 && (
                  <p className="mt-1 text-secondary text-text-secondary">{r.pending} still to decide</p>
                )}
              </Card>
            )}
          />
        </section>
      )}
    </div>
  );
}

function minutes(m: number | null): string {
  return m == null ? "—" : formatDuration(m);
}

function approvedLabel(r: OvertimeView): string {
  if (r.status === "REJECTED") return "—";
  if (r.approvedMinutes != null) return formatDuration(r.approvedMinutes);
  return r.running ? "When it ends" : "—";
}
