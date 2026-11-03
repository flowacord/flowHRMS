import {
  Car,
  Footprints,
  LogIn,
  LogOut,
  MapPin,
  Radio,
  ShieldAlert,
  TriangleAlert,
  WifiOff,
} from "lucide-react";
import { Card } from "@/components/ui/Card";
import { StatusChip } from "@/components/ui/StatusChip";
import { cn } from "@/lib/cn";
import { formatDuration, formatKm, GAP_TEXT, type RouteFlag, type Segment } from "@/lib/route/analyse";
import { hasMapContent, routeMapData } from "@/lib/route/map-data";
import type { DayRouteView } from "@/lib/route/service";
import type { Status } from "@/lib/status";
import { RouteMap } from "./RouteMap";

/**
 * A working day's route (ROUTE-TRACKING.md §6): four numbers, anything that
 * doesn't add up, the map, and the day in order. The person sees their own
 * exactly as their manager does.
 */
export function DayRouteCard({
  view,
  timeZone,
  personName,
  visits,
  self = false,
}: {
  view: DayRouteView;
  timeZone: string;
  personName: string;
  visits: Array<{ lat: number | null; lng: number | null; placeName: string; at: Date }>;
  self?: boolean;
}) {
  const { route } = view;
  const open = view.checkOutAt === null;
  const time = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone });
  const map = routeMapData(route, { timeZone, open, visits });
  // Nothing at all from the phone: no position, only silence.
  const nothing = route.last === null && route.segments.every((s) => s.kind === "gap");

  const status: Status = nothing
    ? { key: "route-not-shared", label: "Not shared", tone: "error" }
    : open
      ? { key: "route-live", label: "Live", tone: "success" }
      : { key: "route-done", label: "Day ended", tone: "neutral" };

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="font-heading text-h3 text-text-primary">Route</h2>
            <StatusChip status={status} size="sm" />
          </div>
          <p className="mt-0.5 text-caption text-text-secondary">
            {`Checked in ${time(view.checkInAt)} · ${open ? "still working" : `checked out ${time(view.checkOutAt!)}`}`}
            {view.lastBatteryPct !== null && ` · battery ${view.lastBatteryPct}%`}
          </p>
        </div>
        {view.summaryOnly && (
          <p className="rounded-pill bg-surface-sunken px-3 py-1 text-caption text-text-secondary">
            Route points are kept 60 days — summary only
          </p>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Metric label="Distance" value={route.totals.metres > 0 ? formatKm(route.totals.metres) : "—"} />
        <Metric label="Moving" value={formatDuration(route.totals.movingSeconds)} />
        <Metric label="Stopped" value={formatDuration(route.totals.stoppedSeconds)} />
        <Metric label="No route" value={formatDuration(route.totals.gapSeconds)} alert={route.totals.gapSeconds > 0} />
      </dl>

      {route.flags.length > 0 && <Flags flags={route.flags} time={time} />}

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-2">
          {hasMapContent(map) ? (
            <RouteMap data={map} label={`Map of ${self ? "your" : `${personName}'s`} route on this day`} />
          ) : (
            <div className="flex h-40 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border-default bg-surface-sunken px-6 text-center">
              <WifiOff aria-hidden="true" className="size-5 text-status-error-fg" />
              <p className="text-label text-text-primary">Nothing received from the phone</p>
              <p className="text-caption text-text-secondary">
                {self
                  ? "Open the FlowHRMS app and turn on route sharing."
                  : "The reason, when the phone gave one, is in the list."}
              </p>
            </div>
          )}
          {hasMapContent(map) && <Legend />}
        </div>
        <Timeline segments={route.segments} checkInAt={view.checkInAt} checkOutAt={view.checkOutAt} time={time} />
      </div>
    </Card>
  );
}

function Metric({ label, value, alert = false }: { label: string; value: string; alert?: boolean }) {
  return (
    <div className={cn("rounded-md px-4 py-3", alert ? "bg-status-error-bg" : "bg-surface-sunken")}>
      <dt className={cn("text-caption", alert ? "text-status-error-text" : "text-text-secondary")}>{label}</dt>
      <dd
        className={cn(
          "font-mono text-data font-semibold tabular-nums",
          alert ? "text-status-error-text" : "text-text-primary",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

const FLAG_ICON: Record<RouteFlag["kind"], typeof TriangleAlert> = {
  mock: ShieldAlert,
  jump: ShieldAlert,
  gap: WifiOff,
  not_shared: WifiOff,
  visit_far: MapPin,
  visit_in_gap: MapPin,
};

function Flags({ flags, time }: { flags: RouteFlag[]; time: (d: Date) => string }) {
  return (
    <section
      aria-label="Needs a look"
      className="mt-4 rounded-md border border-status-error-border bg-status-error-bg px-4 py-3"
    >
      <h3 className="flex items-center gap-2 text-label font-semibold text-status-error-text">
        <TriangleAlert aria-hidden="true" className="size-4" />
        {flags.length === 1 ? "1 thing needs a look" : `${flags.length} things need a look`}
      </h3>
      <ul className="mt-2 flex flex-col gap-1.5">
        {flags.map((f, i) => {
          const Icon = FLAG_ICON[f.kind];
          return (
            <li key={i} className="flex gap-2 text-secondary text-text-primary">
              <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-status-error-fg" />
              <span className="min-w-0">
                <span className="font-mono text-caption text-text-secondary tabular-nums">
                  {f.until ? `${time(f.at)}–${time(f.until)}` : time(f.at)}
                </span>{" "}
                {f.text}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Legend() {
  const item = "inline-flex items-center gap-1.5";
  return (
    <ul aria-label="Map key" className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-text-secondary">
      <li className={item}>
        <span aria-hidden="true" className="h-1 w-5 rounded-pill bg-brand-primary" /> Route
      </li>
      <li className={item}>
        <span aria-hidden="true" className="w-5 border-t-2 border-dashed border-status-error-fg" /> No route
      </li>
      <li className={item}>
        <span aria-hidden="true" className="grid size-4 place-items-center rounded-full bg-brand-primary text-[9px] font-bold text-text-on-primary">
          1
        </span>
        Stop
      </li>
      <li className={item}>
        <span aria-hidden="true" className="size-3 rounded-full bg-status-warning-fg" /> Reached tap
      </li>
      <li className={item}>
        <span aria-hidden="true" className="size-3 rounded-full bg-status-success-fg" /> Check-in
      </li>
    </ul>
  );
}

function Timeline({
  segments,
  checkInAt,
  checkOutAt,
  time,
}: {
  segments: Segment[];
  checkInAt: Date;
  checkOutAt: Date | null;
  time: (d: Date) => string;
}) {
  let stopNumber = 0;
  return (
    <ol aria-label="The day in order" className="flex flex-col pr-1 lg:max-h-[24.5rem] lg:overflow-y-auto">
      <Row icon={LogIn} tone="success" at={time(checkInAt)} title="Checked in" />
      {segments.map((s, i) => {
        if (s.kind === "stop") {
          stopNumber++;
          return (
            <Row
              key={i}
              icon={MapPin}
              tone="brand"
              badge={String(stopNumber)}
              at={time(s.from)}
              title={s.place ?? "Stopped"}
              detail={`${formatDuration(s.seconds)} · until ${time(s.to)}`}
            />
          );
        }
        if (s.kind === "move") {
          return (
            <Row
              key={i}
              icon={s.mode === "walk" ? Footprints : Car}
              tone="muted"
              at={time(s.from)}
              title={s.mode === "walk" ? "Walked" : "Travelled"}
              detail={`${formatKm(s.metres)} · ${formatDuration(s.seconds)}`}
              line
            />
          );
        }
        return (
          <Row
            key={i}
            icon={WifiOff}
            tone="error"
            at={time(s.from)}
            title={s.ongoing ? "No route since" : `No route for ${formatDuration(s.seconds)}`}
            detail={GAP_TEXT[s.reason]}
          />
        );
      })}
      {checkOutAt ? (
        <Row icon={LogOut} tone="muted" at={time(checkOutAt)} title="Checked out" last />
      ) : (
        <Row icon={Radio} tone="success" at="Now" title="Still working" last />
      )}
    </ol>
  );
}

const TONES = {
  brand: "bg-brand-primary text-text-on-primary",
  success: "bg-status-success-bg text-status-success-fg",
  error: "bg-status-error-bg text-status-error-fg",
  muted: "bg-surface-sunken text-text-secondary",
} as const;

function Row({
  icon: Icon,
  tone,
  at,
  title,
  detail,
  badge,
  line = false,
  last = false,
}: {
  icon: typeof MapPin;
  tone: keyof typeof TONES;
  at: string;
  title: string;
  detail?: string;
  badge?: string;
  line?: boolean;
  last?: boolean;
}) {
  return (
    <li className="relative grid grid-cols-[3.75rem_2rem_minmax(0,1fr)] gap-x-2 pb-3">
      <span className="pt-1.5 text-right font-mono text-caption text-text-secondary tabular-nums">{at}</span>
      <span className="relative flex justify-center">
        {!last && (
          <span
            aria-hidden="true"
            className={cn(
              "absolute top-8 -bottom-3 w-0.5",
              tone === "error" ? "bg-status-error-border" : line ? "bg-brand-primary/40" : "bg-border-subtle",
            )}
          />
        )}
        <span className={cn("relative grid size-8 place-items-center rounded-full", TONES[tone])}>
          {badge ? (
            <span className="text-caption font-bold">{badge}</span>
          ) : (
            <Icon aria-hidden="true" className="size-4" />
          )}
        </span>
      </span>
      <span className="min-w-0 pt-1">
        <span className={cn("block text-label", tone === "error" ? "text-status-error-text" : "text-text-primary")}>
          {title}
        </span>
        {detail && <span className="block text-caption text-text-secondary">{detail}</span>}
      </span>
    </li>
  );
}
