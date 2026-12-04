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
import {
  listOvertime,
  loadWorkPolicy,
  overtimeMonthSummary,
  type OvertimeView,
} from "@/lib/overtime/service";
import {
  monthLabel,
  monthOptions,
  overtimeDayLabel,
  overtimeNeedsAction,
  overtimeStatusChip,
  overtimeTimeRange,
  readOvertimeRequestParam,
  resolveMonth,
} from "@/lib/overtime/screens";
import { overtimeQueueItems } from "@/lib/overtime/queue";
import { settleOvertimeQuietly } from "@/lib/overtime/settle";
import { OvertimeHighlight } from "@/components/overtime/OvertimeHighlight";
import { OvertimeQueue } from "./OvertimeQueue";

export const metadata: Metadata = { title: "Overtime" };

const money = (value: number | null) => (value == null ? "—" : formatRupees(value));

/**
 * Attendance → Overtime (spec 2026-12-05-overtime-design §6.12): the
 * requests still waiting (from any month — decisions, and ones approved
 * while running), the ones decided in the chosen month,
 * and — for company-wide roles — the month per person with the CSV.
 * Who may decide whose overtime is the service's rule (manager,
 * department head, HR, admins; never your own), so the list here is
 * exactly what `listOvertime` returns for the team view.
 */
export default async function AdminOvertimePage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string | string[]; request?: string | string[] }>;
}) {
  const { session, decision } = await checkAccess({ module: "ATTENDANCE" });
  if (!decision.allowed) redirect("/unauthorized");

  const tz = session.tenant.timezone;
  const now = new Date();
  const params = await searchParams;
  const requested = readOvertimeRequestParam(params.request);
  const offline = devFixtureOffline();

  // Overtime past its cut-off shows as finished, not Running, and one
  // never finished is finished now (lib/overtime/settle.ts).
  if (!offline) await settleOvertimeQuietly(session.tenant.id, tz, now);

  // A link to one request that was decided in another month opens that
  // month, so the row is there to see. Waiting ones show in any month.
  let monthParam = params.month;
  if (requested && monthParam === undefined && !offline) {
    const target = await getDb().overtimeRequest.findFirst({
      where: { id: requested, tenantId: session.tenant.id },
      select: { fromAt: true, status: true, approvedMinutes: true },
    });
    if (target && !overtimeNeedsAction(target)) monthParam = resolveMonth(undefined, target.fromAt, tz);
  }
  const month = resolveMonth(monthParam, now, tz);
  const current = resolveMonth(undefined, now, tz);
  const wide = seesWholeCompany(session.membership.roleKey);

  const [policy, team, summary] = offline
    ? [null, [] as OvertimeView[], { rows: [], totalAmount: 0 }]
    : await Promise.all([
        loadWorkPolicy(session.tenant.id),
        listOvertime(session, { view: "team", month }),
        overtimeMonthSummary(session, month),
      ]);

  // Waiting: everything still needing something, whatever its month —
  // decisions first (the cards), then ones approved while running, whose
  // minutes are counted when they end. Decided: this month's.
  const waiting = team.filter((r) => r.needsAction);
  const queue = await overtimeQueueItems(session, waiting, policy);
  const approvedRunning = waiting.filter((r) => !r.canDecide);
  const decided = team.filter((r) => !r.needsAction);

  const label = monthLabel(month);

  return (
    <div className="flex flex-col gap-5">
      <OvertimeHighlight requestId={requested} />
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
          Waiting ({waiting.length})
        </h2>
        {waiting.length === 0 ? (
          <Card flush>
            <EmptyState
              title="No overtime waiting."
              body="New requests appear here as soon as someone starts overtime."
            />
          </Card>
        ) : (
          <div className="flex flex-col gap-4">
            {queue.length > 0 && (
              <OvertimeQueue minimumMinutes={policy?.overtimeMinimumMinutes ?? 0} items={queue} />
            )}
            {approvedRunning.length > 0 && (
              <ul className="flex flex-col gap-3" aria-label="Approved while running">
                {approvedRunning.map((r) => (
                  <li key={r.id} data-overtime-request={r.id}>
                    <Card>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-body font-semibold text-text-primary">{r.name}</p>
                        <StatusChip status={overtimeStatusChip(r.status)} size="sm" />
                      </div>
                      <p className="mt-1 font-mono text-data text-text-secondary tabular-nums">
                        {overtimeDayLabel(r.workDate)} · {overtimeTimeRange(r, tz)}
                      </p>
                      <p className="mt-1 text-secondary text-text-secondary">
                        Approved while running{r.decidedByName ? ` by ${r.decidedByName}` : ""}. The minutes
                        are counted when it ends.
                      </p>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </div>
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
              {
                key: "name",
                header: "Employee",
                rowHeader: true,
                render: (r) => <span data-overtime-request={r.id}>{r.name}</span>,
              },
              { key: "date", header: "Date", render: (r) => overtimeDayLabel(r.workDate) },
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
                  <p className="text-body font-semibold text-text-primary" data-overtime-request={r.id}>
                    {r.name}
                  </p>
                  <StatusChip status={overtimeStatusChip(r.status)} size="sm" />
                </div>
                <p className="mt-1 font-mono text-data text-text-secondary tabular-nums">
                  {overtimeDayLabel(r.workDate)} · {overtimeTimeRange(r, tz)}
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
