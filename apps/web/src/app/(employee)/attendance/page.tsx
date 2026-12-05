import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { checkAccess } from "@/lib/authz/guard";
import { getDb } from "@/lib/db";
import { devFixtureOffline } from "@/lib/auth/fixture";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { StatusChip } from "@/components/ui/StatusChip";
import { STATUS, statusLate, type Status } from "@/lib/status";
import {
  closedDayMinutes,
  describeAttendanceRecord,
  formatClockTime,
  formatDuration,
  isAutoCheckedOut,
  workDateInTimezone,
} from "@/lib/attendance/policy";
import { settleAutoCheckOuts } from "@/lib/attendance/auto-checkout";
import { BUILT_IN_SHIFT } from "@/lib/attendance/shifts";
import { formatRupees } from "@/lib/payroll/engine";
import { listOvertime, loadWorkPolicy, type OvertimeView } from "@/lib/overtime/service";
import {
  closedDayStatus,
  dayStatusChip,
  lateMadeUpNote,
  monthLabel,
  overtimeStatusChip,
  overtimeTimeRange,
  readOvertimeRequestParam,
  resolveMonth,
} from "@/lib/overtime/screens";
import { overtimeQueueItems } from "@/lib/overtime/queue";
import { OvertimeHighlight } from "@/components/overtime/OvertimeHighlight";
import { OvertimeQueue } from "@/app/(admin)/admin/attendance/overtime/OvertimeQueue";
import {
  AttendanceCalendar,
  type CalendarDay,
} from "@/components/attendance/AttendanceCalendar";

export const metadata: Metadata = { title: "Attendance" };

/** Attendance calendar + history (screens E8 / E9) — own records only. */
export default async function EmployeeAttendancePage({
  searchParams,
}: {
  searchParams: Promise<{ overtime?: string | string[] }>;
}) {
  const { session, decision } = await checkAccess({ module: "ATTENDANCE" });
  if (!decision.allowed) redirect("/unauthorized");
  const requested = readOvertimeRequestParam((await searchParams).overtime);

  const tz = session.tenant.timezone;
  const today = workDateInTimezone(new Date(), tz);
  const monthStart = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1),
  );

  if (!devFixtureOffline()) {
    await settleAutoCheckOuts({
      tenantId: session.tenant.id,
      timezone: tz,
      now: new Date(),
      membershipId: session.membership.id,
    });
  }

  const records = devFixtureOffline()
    ? []
    : await getDb().attendanceRecord.findMany({
        where: {
          tenantId: session.tenant.id,
          membershipId: session.membership.id,
        },
        include: { branch: true, punches: { orderBy: { sequence: "asc" } } },
        orderBy: { workDate: "desc" },
        take: 60,
      });

  // This month's overtime and, where days are counted by hours, whether
  // each finished day was full (spec 2026-12-05-overtime §6.10, §6.12).
  const overtimeMonth = resolveMonth(undefined, new Date(), tz);
  const [workPolicy, myOvertime, teamOvertime] = devFixtureOffline()
    ? [null, [] as OvertimeView[], [] as OvertimeView[]]
    : await Promise.all([
        loadWorkPolicy(session.tenant.id),
        listOvertime(session, { view: "mine", month: overtimeMonth }),
        listOvertime(session, { view: "team", month: overtimeMonth }),
      ]);
  // Team overtime (final review I8): an approver without the admin area —
  // a Team Leader, or an Employee heading a department — decides their
  // team's overtime here, exactly as on the Overtime page (approve with
  // minutes, reject with a reason). Shown only when there is one to decide.
  const teamQueue = await overtimeQueueItems(session, teamOvertime, workPolicy);
  const hoursMode = workPolicy?.dayCountedBy === "HOURS";
  const fallbackShift = hoursMode
    ? ((
        await getDb().tenantMembership.findFirst({
          where: { id: session.membership.id, tenantId: session.tenant.id },
          select: { shift: { select: { startMinutes: true, endMinutes: true } } },
        })
      )?.shift ??
      (await getDb().shift.findFirst({
        where: { tenantId: session.tenant.id, isDefault: true },
        select: { startMinutes: true, endMinutes: true },
      })) ??
      BUILT_IN_SHIFT)
    : BUILT_IN_SHIFT;
  const showOvertime = Boolean(workPolicy?.overtimeEnabled) || myOvertime.length > 0;

  /** The status a day should show — text always, colour as support. */
  const statusFor = (record: (typeof records)[number]): Status => {
    if (record.exemptionStatus === "EXEMPTED") return STATUS.exempted;
    if (record.reviewStatus === "PENDING") return STATUS.pendingReview;
    // Waiting on the employee's answer — the same chip leave uses.
    if (record.reviewStatus === "DETAILS_REQUESTED") return STATUS.needsReview;
    if (record.reviewStatus === "REJECTED") return STATUS.rejected;
    if (record.lateMinutes > 0) return statusLate(record.lateMinutes);
    if (record.checkInAt) return STATUS.present;
    return STATUS.notRecorded;
  };

  const calendarDays: CalendarDay[] = records
    .filter((record) => record.workDate >= monthStart)
    .map((record) => {
      const worked = closedDayMinutes(record);
      return {
        date: record.workDate.toISOString().slice(0, 10),
        status: statusFor(record),
        detail: [
          `In ${record.checkInAt ? formatClockTime(record.checkInAt, tz) : "—"}`,
          `Out ${record.checkOutAt ? `${formatClockTime(record.checkOutAt, tz)}${isAutoCheckedOut(record) ? " (auto)" : ""}` : "—"}`,
          worked != null ? formatDuration(worked) : null,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    });

  return (
    <div className="flex flex-col gap-5">
      <h1 className="mt-2 font-heading text-h1 text-text-primary">
        Attendance
      </h1>

      <AttendanceCalendar
        month={monthStart.toISOString().slice(0, 10)}
        days={calendarDays}
      />

      {teamQueue.length > 0 && (
        <section id="team-overtime" aria-labelledby="team-overtime-heading" className="scroll-mt-4">
          <OvertimeHighlight requestId={requested} />
          <h2
            id="team-overtime-heading"
            className="mb-3 font-heading text-h2 text-text-primary"
          >
            Team overtime ({teamQueue.length})
          </h2>
          <OvertimeQueue
            minimumMinutes={workPolicy?.overtimeMinimumMinutes ?? 0}
            items={teamQueue}
          />
        </section>
      )}

      {showOvertime && (
        <section aria-labelledby="my-overtime">
          <h2
            id="my-overtime"
            className="mb-3 font-heading text-h2 text-text-primary"
          >
            My overtime
          </h2>
          <p className="-mt-2 mb-3 text-secondary text-text-secondary">
            {monthLabel(overtimeMonth)}
          </p>
          {myOvertime.length === 0 ? (
            <Card flush>
              <EmptyState
                title="No overtime this month."
                body="Overtime you start after your day ends appears here with its status."
              />
            </Card>
          ) : (
            <ul className="flex flex-col gap-3">
              {myOvertime.map((overtime) => (
                <li key={overtime.id}>
                  <Card>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-label text-text-primary">
                        {new Intl.DateTimeFormat("en-GB", {
                          weekday: "short",
                          day: "numeric",
                          month: "short",
                          timeZone: "UTC",
                        }).format(new Date(`${overtime.workDate}T00:00:00.000Z`))}
                      </p>
                      <StatusChip
                        status={overtimeStatusChip(overtime.status)}
                        size="sm"
                      />
                    </div>
                    <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-mono text-data text-text-secondary tabular-nums">
                      <div className="flex gap-1.5">
                        <dt>Time</dt>
                        <dd className="text-text-primary">
                          {overtimeTimeRange(overtime, tz)}
                        </dd>
                      </div>
                      {overtime.status === "APPROVED" && (
                        <div className="flex gap-1.5">
                          <dt>Approved</dt>
                          <dd className="text-text-primary">
                            {overtime.approvedMinutes != null
                              ? formatDuration(overtime.approvedMinutes)
                              : "When it ends"}
                          </dd>
                        </div>
                      )}
                      {overtime.status === "APPROVED" && overtime.amount != null && (
                        <div className="flex gap-1.5">
                          <dt>Amount</dt>
                          <dd className="text-text-primary">
                            {formatRupees(overtime.amount)}
                          </dd>
                        </div>
                      )}
                    </dl>
                    {overtime.status === "REJECTED" && overtime.decisionReason && (
                      <p className="mt-1 text-secondary text-text-secondary">
                        Reason: {overtime.decisionReason}
                      </p>
                    )}
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section aria-labelledby="history">
        <h2
          id="history"
          className="mb-3 font-heading text-h2 text-text-primary"
        >
          History
        </h2>

        {records.length === 0 ? (
          <Card flush>
            <EmptyState
              warm
              title="No records yet."
              body="Your attendance will appear here after your first check-in."
            />
          </Card>
        ) : (
          <ul className="flex flex-col gap-3">
            {records.map((record) => {
              const statuses: Status[] = [statusFor(record)];
              if (record.checkInAt && !record.checkOutAt)
                statuses.push(STATUS.notRecorded);
              // Shown once the day is closed: not while overtime runs.
              const day = hoursMode
                ? closedDayStatus({ dayCountedBy: "HOURS", record, fallbackShift })
                : null;
              if (day) statuses.push(dayStatusChip(day));
              const lateNote = lateMadeUpNote(record.lateMinutes, day);

              const worked = closedDayMinutes(record);

              // Prefer what the record itself captured, so a renamed
              // location does not change what a past day says.
              const described = describeAttendanceRecord({
                snapshot: record.policySnapshot as never,
                currentBranchName: record.branch?.name,
              });

              return (
                <li key={record.id}>
                  <Card>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-label text-text-primary">
                        {new Intl.DateTimeFormat("en-GB", {
                          weekday: "short",
                          day: "numeric",
                          month: "short",
                          timeZone: "UTC",
                        }).format(record.workDate)}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {statuses.map((status) => (
                          <StatusChip
                            key={status.key}
                            status={status}
                            size="sm"
                          />
                        ))}
                      </div>
                    </div>

                    <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-mono text-data text-text-secondary tabular-nums">
                      <div className="flex gap-1.5">
                        <dt>In</dt>
                        <dd className="text-text-primary">
                          {record.checkInAt
                            ? formatClockTime(record.checkInAt, tz)
                            : "—"}
                        </dd>
                      </div>
                      <div className="flex gap-1.5">
                        <dt>Out</dt>
                        <dd className="text-text-primary">
                          {record.checkOutAt
                            ? `${formatClockTime(record.checkOutAt, tz)}${isAutoCheckedOut(record) ? " (auto)" : ""}`
                            : "—"}
                        </dd>
                      </div>
                      <div className="flex gap-1.5">
                        <dt>Hrs</dt>
                        <dd className="text-text-primary">
                          {worked != null ? formatDuration(worked) : "—"}
                        </dd>
                      </div>
                    </dl>

                    {lateNote && (
                      <p className="mt-1 text-caption text-text-secondary">
                        {lateNote}
                      </p>
                    )}
                    {described.branchName && (
                      <p className="mt-1 text-caption text-text-secondary">
                        Recorded at {described.branchName}
                      </p>
                    )}
                    {record.checkInReason && (
                      <p className="mt-1 text-secondary text-text-secondary">
                        Your reason: {record.checkInReason}
                      </p>
                    )}
                    {record.reviewStatus === "DETAILS_REQUESTED" ? (
                      <p className="mt-1 text-secondary text-text-primary">
                        {record.reviewReason
                          ? `Your approver asked: ${record.reviewReason}`
                          : "Your approver asked for more details."}{" "}
                        Answer them directly; they can still approve this day.
                      </p>
                    ) : (
                      record.reviewReason && (
                        <p className="mt-1 text-secondary text-text-secondary">
                          Manager&apos;s note: {record.reviewReason}
                        </p>
                      )
                    )}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <p className="text-caption text-text-secondary">
        Your location is captured only when you check in or out, to confirm
        you were at a permitted place of work.
      </p>
    </div>
  );
}
