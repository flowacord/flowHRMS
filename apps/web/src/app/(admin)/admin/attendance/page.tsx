import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { checkAccess } from "@/lib/authz/guard";
import { DECIDABLE_STATUSES } from "@/lib/authz/approvals";
import { canSee, decidableWhere, visibleIds } from "@/lib/authz/scope";
import { loadRecordScope } from "@/lib/authz/record-scope";
import { getDb } from "@/lib/db";
import { devFixtureOffline } from "@/lib/auth/fixture";
import { Alert } from "@/components/ui/Alert";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatusChip } from "@/components/ui/StatusChip";
import { STATUS, statusLate, type Status } from "@/lib/status";
import {
  closedDayMinutes,
  formatClockTime,
  formatDistance,
  formatDuration,
  isAutoCheckedOut,
  workDateInTimezone,
} from "@/lib/attendance/policy";
import { settleAutoCheckOuts } from "@/lib/attendance/auto-checkout";
import { BUILT_IN_SHIFT } from "@/lib/attendance/shifts";
import { loadWorkPolicy, overtimeTabVisible } from "@/lib/overtime/service";
import { closedDayStatus, dayStatusChip, outsideAreaChip } from "@/lib/overtime/screens";
import { AttendanceTabs } from "@/components/attendance/AttendanceTabs";
import { ExceptionQueue } from "./ExceptionQueue";
import { membersOffOn } from "@/lib/attendance/work-calendar";
import { BranchFilter } from "@/components/filters/BranchFilter";
import {
  branchName,
  loadBranchOptions,
  resolveBranchFilter,
} from "@/lib/branches/scope";
import { cn } from "@/lib/cn";

export const metadata: Metadata = { title: "Attendance" };

/**
 * Attendance dashboard + exceptions review (screens A2/A3).
 * Metrics are real counts for today; exceptions use the Approval card.
 */
export default async function AdminAttendancePage({
  searchParams,
}: {
  searchParams: Promise<{ branch?: string }>;
}) {
  const { session, decision } = await checkAccess({
    module: "ATTENDANCE",
    permission: "attendance.view",
  });
  if (!decision.allowed) redirect("/unauthorized");

  const tz = session.tenant.timezone;
  const canReview = session.permissions.has("attendance.review");
  const workDate = workDateInTimezone(new Date(), tz);

  // The filter arrives in the URL, so it is validated against this
  // tenant's own locations before it reaches any query.
  const params = await searchParams;
  const branchOptions = await loadBranchOptions(session.tenant.id);
  const branchFilter = resolveBranchFilter(
    params.branch,
    new Set(branchOptions.map((b) => b.id)),
  );
  const selectedBranchName = branchName(branchFilter, branchOptions);

  // Records are filtered by where the check-in was judged; the headcount
  // by where people work, so "of N employees" stays truthful. A Manager
  // sees only their team (and themselves) in both (lib/authz/scope.ts).
  const scope = await loadRecordScope(session);
  const visible = visibleIds(scope, session.membership.id);
  const recordWhere = {
    ...(branchFilter ? { branchId: branchFilter } : {}),
    ...(visible ? { membershipId: { in: visible } } : {}),
  };
  const peopleWhere = branchFilter ? { branchId: branchFilter } : {};

  // So nobody whose shift the auto check-out rule has ended is still
  // counted as in. A no-op unless the company has the rule on.
  if (!devFixtureOffline()) {
    await settleAutoCheckOuts({ tenantId: session.tenant.id, timezone: tz, now: new Date() });
  }

  const [records, exceptions, headcount, workPolicy] = devFixtureOffline()
    ? [[], [], 0, null]
    : await Promise.all([
        getDb().attendanceRecord.findMany({
          where: { tenantId: session.tenant.id, workDate, ...recordWhere },
          include: {
            membership: { include: { user: true, shift: true } },
            branch: true,
            punches: { orderBy: { sequence: "asc" } },
            // The minutes outside the area during the shift (spec §6.11).
            routeDay: { select: { summary: true } },
          },
          orderBy: { checkInAt: "asc" },
        }),
        // Waiting ones, including those waiting on an answer to a question.
        // Your team's only, and your own are left out unless you are an
        // Owner: you could not decide them (lib/authz/approvals.ts).
        getDb().attendanceRecord.findMany({
          where: {
            tenantId: session.tenant.id,
            reviewStatus: { in: [...DECIDABLE_STATUSES] },
            ...(branchFilter ? { branchId: branchFilter } : {}),
            ...decidableWhere(
              { membershipId: session.membership.id, roleKey: session.membership.roleKey },
              scope,
            ),
          },
          include: { membership: { include: { user: true } }, branch: true },
          orderBy: { checkInAt: "asc" },
          take: 25,
        }),
        getDb().tenantMembership.count({
          where: {
            tenantId: session.tenant.id,
            status: "ACTIVE",
            ...peopleWhere,
            ...(visible ? { id: { in: visible } } : {}),
          },
        }),
        loadWorkPolicy(session.tenant.id),
      ]);

  // The Overtime tab: while overtime is on, or any request still waits (T9).
  const showOvertimeTab = devFixtureOffline() ? false : await overtimeTabVisible(session.tenant.id, workPolicy);

  // Short days (hours-counted companies) and time outside the area over
  // the company's limit, as chips beside the day's status.
  const defaultShift =
    workPolicy?.dayCountedBy === "HOURS"
      ? await getDb().shift.findFirst({
          where: { tenantId: session.tenant.id, isDefault: true },
          select: { startMinutes: true, endMinutes: true },
        })
      : null;
  const dayFlags = (record: (typeof records)[number]): Status[] => {
    if (!workPolicy) return [];
    const flags: Status[] = [];
    const day = closedDayStatus({
      dayCountedBy: workPolicy.dayCountedBy,
      record,
      fallbackShift: record.membership.shift ?? defaultShift ?? BUILT_IN_SHIFT,
    });
    if (day === "SHORT") flags.push(dayStatusChip(day));
    const outside = outsideAreaChip(record.routeDay?.summary, workPolicy.outsideAlertMinutes);
    if (outside) flags.push(outside);
    return flags;
  };

  const presentIds = new Set(
    records.filter((r) => r.checkInAt).map((r) => r.membershipId),
  );
  const present = presentIds.size;
  const late = records.filter((r) => r.lateMinutes > 0).length;
  const pending = records.filter((r) => r.reviewStatus === "PENDING").length;
  // Nobody is "not recorded" on their day off (weekly off or holiday).
  const offToday = devFixtureOffline()
    ? new Set<string>()
    : await membersOffOn(session.tenant.id, workDate, peopleWhere);
  const offAndAbsent = [...offToday].filter(
    (id) => !presentIds.has(id) && canSee(scope, session.membership.id, id),
  ).length;
  const notRecorded = Math.max(0, headcount - present - offAndAbsent);

  const metrics = [
    { label: "Present", value: present, dot: "bg-status-success-fg" },
    { label: "Late", value: late, dot: "bg-status-warning-fg" },
    { label: "Not recorded", value: notRecorded, dot: "bg-status-neutral-fg" },
    { label: "Needs review", value: pending, dot: "bg-status-warning-fg" },
  ];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="font-heading text-h1 text-text-primary">Attendance</h1>
        <BranchFilter options={branchOptions} selected={branchFilter} />
      </div>

      {showOvertimeTab && <AttendanceTabs current="today" />}

      <section aria-label="Attendance today">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {metrics.map((metric) => (
            <Card key={metric.label}>
              <p className="flex items-center gap-2 text-label text-text-secondary">
                <span
                  aria-hidden="true"
                  className={cn("size-1.5 rounded-pill", metric.dot)}
                />
                {metric.label}
              </p>
              <p className="mt-1 font-mono text-data-lg font-semibold text-text-primary tabular-nums">
                {metric.value}
              </p>
              <p className="text-caption text-text-tertiary">
                of {headcount} {headcount === 1 ? "employee" : "employees"}
              </p>
            </Card>
          ))}
        </div>
      </section>

      <section aria-labelledby="exceptions">
        <h2 id="exceptions" className="mb-1 font-heading text-h2 text-text-primary">
          Review exceptions ({exceptions.length})
        </h2>
        <p className="mb-3 max-w-[72ch] text-secondary text-text-secondary">
          Delivery and field staff often work away from a branch. Exceptions
          are normal — they are a record to confirm, not a fault to punish.
        </p>

        {exceptions.length === 0 ? (
          <Card flush>
            <EmptyState
              title={
                selectedBranchName
                  ? `No exceptions to review at ${selectedBranchName}.`
                  : "No exceptions to review."
              }
              body={
                selectedBranchName
                  ? "Other locations may still have exceptions waiting."
                  : "Attendance for today is clear."
              }
              action={
                selectedBranchName ? (
                  <Link
                    href="/admin/attendance"
                    className="text-label text-brand-primary underline-offset-2 hover:underline"
                  >
                    Show all locations
                  </Link>
                ) : undefined
              }
            />
          </Card>
        ) : !canReview ? (
          <Alert variant="info" title="You can see exceptions but not decide them.">
            Ask your company owner for the attendance review permission.
          </Alert>
        ) : (
          <ExceptionQueue
            items={exceptions.map((record) => ({
              id: record.id,
              name: record.membership.user.displayName,
              meta: record.membership.employeeCode ?? undefined,
              checkInTime: record.checkInAt
                ? formatClockTime(record.checkInAt, tz)
                : "—",
              distanceLabel:
                record.checkInDistanceM != null
                  ? formatDistance(record.checkInDistanceM)
                  : null,
              branchName: record.branch?.name ?? null,
              outcome: record.checkInOutcome,
              reason: record.checkInReason,
              question:
                record.reviewStatus === "DETAILS_REQUESTED"
                  ? record.reviewReason
                  : null,
              lateMinutes: record.lateMinutes,
              conflictNote: record.conflictNote,
              offlineCaptured: record.offlineCaptured,
            }))}
          />
        )}
      </section>

      <section aria-labelledby="today-list">
        <h2 id="today-list" className="mb-3 font-heading text-h2 text-text-primary">
          Today
        </h2>
        {records.length === 0 ? (
          <Card flush>
            <EmptyState
              title={
                selectedBranchName
                  ? `No attendance recorded at ${selectedBranchName} today.`
                  : "No attendance recorded yet."
              }
              body="Records appear here as employees check in."
              action={
                selectedBranchName ? (
                  <Link
                    href="/admin/attendance"
                    className="text-label text-brand-primary underline-offset-2 hover:underline"
                  >
                    Show all locations
                  </Link>
                ) : undefined
              }
            />
          </Card>
        ) : (
          <>
            {/* Mobile: stacked cards (a scrolling table is not acceptable). */}
            <ul className="flex flex-col gap-3 md:hidden">
              {records.map((record) => {
                const statuses: Status[] = [];
                if (record.lateMinutes > 0)
                  statuses.push(statusLate(record.lateMinutes));
                else if (record.checkInAt) statuses.push(STATUS.present);
                if (record.reviewStatus === "PENDING")
                  statuses.push(STATUS.pendingReview);
                statuses.push(...dayFlags(record));
                const worked = closedDayMinutes(record);
                return (
                  <li key={record.id}>
                    <Card>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-body font-semibold text-text-primary">
                          {record.membership.user.displayName}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {statuses.map((s) => (
                            <StatusChip key={s.key} status={s} size="sm" />
                          ))}
                        </div>
                      </div>
                      <p className="mt-1 font-mono text-data text-text-secondary tabular-nums">
                        In{" "}
                        {record.checkInAt
                          ? formatClockTime(record.checkInAt, tz)
                          : "—"}{" "}
                        · Out{" "}
                        {record.checkOutAt
                          ? `${formatClockTime(record.checkOutAt, tz)}${isAutoCheckedOut(record) ? " (auto)" : ""}`
                          : "—"}{" "}
                        · {worked != null ? formatDuration(worked) : "—"}
                      </p>
                    </Card>
                  </li>
                );
              })}
            </ul>

            {/* md+: real table with row headers. */}
            <div className="hidden overflow-hidden rounded-surface-card border border-border-default bg-surface-default shadow-elevation-1 md:block">
              <table className="w-full border-collapse">
                <caption className="sr-only">
                  Attendance for today by employee
                </caption>
                <thead>
                  <tr className="bg-surface-sunken">
                    <th scope="col" className="micro-label px-4 py-2.5 text-left text-text-tertiary">
                      Employee
                    </th>
                    <th scope="col" className="micro-label px-4 py-2.5 text-right text-text-tertiary">
                      In
                    </th>
                    <th scope="col" className="micro-label px-4 py-2.5 text-right text-text-tertiary">
                      Out
                    </th>
                    <th scope="col" className="micro-label px-4 py-2.5 text-right text-text-tertiary">
                      Hours
                    </th>
                    <th scope="col" className="micro-label px-4 py-2.5 text-left text-text-tertiary">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((record) => {
                    const worked = closedDayMinutes(record);
                    const status =
                      record.reviewStatus === "PENDING"
                        ? STATUS.pendingReview
                        : record.lateMinutes > 0
                          ? statusLate(record.lateMinutes)
                          : STATUS.present;
                    return (
                      <tr
                        key={record.id}
                        className="border-t border-border-subtle hover:bg-surface-sunken"
                      >
                        <th
                          scope="row"
                          className="px-4 py-2.5 text-left text-body font-semibold text-text-primary"
                        >
                          {record.membership.user.displayName}
                        </th>
                        <td className="px-4 py-2.5 text-right font-mono text-data tabular-nums">
                          {record.checkInAt
                            ? formatClockTime(record.checkInAt, tz)
                            : "—"}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-data tabular-nums">
                          {record.checkOutAt
                            ? `${formatClockTime(record.checkOutAt, tz)}${isAutoCheckedOut(record) ? " (auto)" : ""}`
                            : "—"}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-data tabular-nums">
                          {worked != null ? formatDuration(worked) : "—"}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex flex-wrap gap-1.5">
                            <StatusChip status={status} size="sm" />
                            {dayFlags(record).map((flag) => (
                              <StatusChip key={flag.key} status={flag} size="sm" />
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
