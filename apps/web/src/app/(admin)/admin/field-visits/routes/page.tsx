import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft, ChevronRight, Route as RouteIcon } from "lucide-react";
import { checkAccess } from "@/lib/authz/guard";
import { devFixtureOffline } from "@/lib/auth/fixture";
import { formatClockTime, formatLongDate } from "@/lib/attendance/policy";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ParamSelect } from "@/components/filters/ParamSelect";
import { FieldVisitsTabs } from "@/components/field-visits/FieldVisitsTabs";
import { LiveRefresh } from "@/components/route/LiveRefresh";
import { TeamRoutesView, type TeamRouteItem } from "@/components/route/TeamRoutesView";
import { cn } from "@/lib/cn";
import { loadTeamContext, scopeDepartments } from "@/lib/field-visits/team";
import { dateKeyIn } from "@/lib/field-visits/state";
import { formatKm, LIVE_STATUS_TEXT } from "@/lib/route/analyse";
import { loadTeamRoutes, type TeamRouteRow } from "@/lib/route/service";
import { routeTrackingOn } from "@/lib/route/switch";

export const metadata: Metadata = { title: "Routes · Field visits" };

/**
 * Field visits · Routes (ROUTE-TRACKING.md §6): where everyone whose route
 * is recorded was last seen, problems first. Today's view looks again every
 * minute while it's open.
 */
export default async function FieldRoutesPage({
  searchParams,
}: {
  searchParams: Promise<{ dept?: string; date?: string }>;
}) {
  const { session, decision } = await checkAccess({ module: "FIELD_VISITS", permission: "admin.access" });
  if (!decision.allowed) redirect("/unauthorized");
  if (devFixtureOffline()) redirect("/admin");

  const context = await loadTeamContext(session);
  if (!context.ok) redirect("/admin/field-visits");
  const { scope, policy } = context;
  const tz = session.tenant.timezone;
  const seesEveryone = session.permissions.has("fieldvisits.view");

  const params = await searchParams;
  const departments = await scopeDepartments(session, scope);
  const dept = departments.find((d) => d.id === params.dept)?.id ?? null;
  const today = dateKeyIn(new Date(), tz);
  const date = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) && params.date <= today ? params.date : today;
  const isToday = date === today;
  const shift = (days: number) =>
    new Date(new Date(`${date}T00:00:00.000Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
  const link = (d: string) => {
    const q = new URLSearchParams();
    if (d !== today) q.set("date", d);
    if (dept) q.set("dept", dept);
    const s = q.toString();
    return `/admin/field-visits/routes${s ? `?${s}` : ""}`;
  };

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-heading text-h1 text-text-primary">Field visits</h1>
        <p className="text-secondary text-text-secondary">
          {scope.everyone
            ? "Everyone whose route is recorded."
            : "The people you're responsible for whose route is recorded."}
        </p>
      </div>
    </div>
  );

  if (!(await routeTrackingOn(session))) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <FieldVisitsTabs current="routes" places={scope.everyone} routes />
        <Card flush>
          <EmptyState
            title="Route tracking is off."
            body="It follows your company's location check. Turn on Permitted-area check under Attendance in Module Management, and everyone except the owner is tracked from check-in to check-out."
            action={
              seesEveryone ? (
                <Link href="/admin/modules" className="text-label text-brand-primary underline-offset-2 hover:underline">
                  Open Module Management
                </Link>
              ) : undefined
            }
          />
        </Card>
      </div>
    );
  }

  const { rows } = await loadTeamRoutes(session, scope, policy, date, dept);
  const time = (d: Date) => formatClockTime(d, tz);

  const live = rows.filter((r) => r.status === "moving" || r.status === "stopped").length;
  const needLook = rows.filter((r) => r.status === "offline" || r.status === "not_sharing" || r.flagCount > 0).length;
  const metres = rows.reduce((n, r) => n + r.distanceM, 0);

  const items: TeamRouteItem[] = rows.map((r) => ({
    membershipId: r.member.membershipId,
    name: r.member.name,
    subtitle: [r.member.designation, r.member.departmentName].filter(Boolean).join(" · "),
    status: r.status,
    statusText: LIVE_STATUS_TEXT[r.status],
    detail: detail(r, time, isToday),
    distanceText: r.distanceM > 0 ? formatKm(r.distanceM) : "—",
    flagCount: r.flagCount,
    batteryPct: isToday ? r.batteryPct : null,
    last: r.last ? { lat: r.last.lat, lng: r.last.lng } : null,
    href: `/admin/field-visits/people/${r.member.membershipId}${isToday ? "" : `?date=${date}`}`,
  }));

  return (
    <div className="flex flex-col gap-5">
      {header}
      <FieldVisitsTabs current="routes" places={scope.everyone} routes />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Choose a day" className="flex items-center gap-1">
          <Link href={link(shift(-1))} aria-label="Previous day" className="rounded-md p-2 text-text-secondary hover:bg-surface-sunken">
            <ChevronLeft aria-hidden="true" className="size-5" />
          </Link>
          <span className="min-w-[150px] text-center text-label text-text-primary">
            {isToday ? "Today" : formatLongDate(new Date(`${date}T00:00:00.000Z`), "UTC")}
          </span>
          {isToday ? (
            <span className="p-2 text-text-disabled" aria-hidden="true">
              <ChevronRight className="size-5" />
            </span>
          ) : (
            <Link href={link(shift(1))} aria-label="Next day" className="rounded-md p-2 text-text-secondary hover:bg-surface-sunken">
              <ChevronRight aria-hidden="true" className="size-5" />
            </Link>
          )}
        </nav>
        <div className="flex flex-wrap items-end gap-3">
          {departments.length > 1 && (
            <ParamSelect
              param="dept"
              label="Department"
              allLabel="All departments"
              options={departments.map((d) => ({ value: d.id, label: d.name }))}
              selected={dept}
            />
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Metric label="Tracked" value={String(rows.length)} />
        <Metric label={isToday ? "Out and about" : "Worked"} value={String(isToday ? live : rows.filter((r) => r.checkInAt).length)} />
        <Metric label="Need a look" value={String(needLook)} alert={needLook > 0} />
        <Metric label="Travelled" value={metres > 0 ? formatKm(metres) : "—"} />
      </div>

      {rows.length === 0 ? (
        <Card flush>
          <EmptyState
            title="Nobody's route is recorded yet."
            body="Everyone except the owner is tracked from check-in to check-out. Their route appears here once they check in on the FlowHRMS app."
          />
        </Card>
      ) : (
        <TeamRoutesView items={items} />
      )}

      <p className="flex items-start gap-2 text-caption text-text-secondary">
        <RouteIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        Recorded only between check-in and check-out. Each person sees their own route exactly as you do, and opening
        someone&apos;s day is written to the activity log.
      </p>

      {isToday && <LiveRefresh />}
    </div>
  );
}

function detail(r: TeamRouteRow, time: (d: Date) => string, isToday: boolean): string {
  if (!r.checkInAt) return isToday ? "Not checked in yet" : "Didn't check in";
  if (r.status === "not_sharing") return `Checked in ${time(r.checkInAt)} · nothing received`;
  if (r.status === "checked_out") return r.checkOutAt ? `${time(r.checkInAt)}–${time(r.checkOutAt)}` : `Checked in ${time(r.checkInAt)}`;
  return r.last ? `Seen ${time(r.last.at)}` : `Checked in ${time(r.checkInAt)}`;
}

function Metric({ label, value, alert = false }: { label: string; value: string; alert?: boolean }) {
  return (
    <Card className={cn(alert && "border-status-error-border bg-status-error-bg")}>
      <p className={cn("text-label", alert ? "text-status-error-text" : "text-text-secondary")}>{label}</p>
      <p
        className={cn(
          "mt-1 font-mono text-data-lg font-semibold tabular-nums",
          alert ? "text-status-error-text" : "text-text-primary",
        )}
      >
        {value}
      </p>
    </Card>
  );
}
