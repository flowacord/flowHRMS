import { formatDuration, type DayRoute, type LatLng } from "./analyse";

/**
 * What a route map draws (components/route/RouteMap.tsx), worked out on the
 * server so the browser gets only lines and labelled spots.
 */
export interface RouteMapData {
  /** One line per stretch of travel. */
  lines: LatLng[][];
  /** Straight dashed lines across the silences. */
  gaps: Array<{ from: LatLng; to: LatLng }>;
  stops: Array<{ at: LatLng; label: string; title: string }>;
  visits: Array<{ at: LatLng; title: string; flagged: boolean }>;
  start: LatLng | null;
  /** Where the phone last was; `live` while the day is still open. */
  end: { at: LatLng; live: boolean } | null;
}

function edges(route: DayRoute) {
  // The first and last known spot of each segment, for joining gaps.
  return route.segments.map((s) => {
    if (s.kind === "stop") return { first: [s.lat, s.lng] as LatLng, last: [s.lat, s.lng] as LatLng };
    if (s.kind === "move" && s.path.length) return { first: s.path[0], last: s.path.at(-1)! };
    return null;
  });
}

export function routeMapData(
  route: DayRoute,
  input: {
    timeZone: string;
    open: boolean;
    visits: Array<{ lat: number | null; lng: number | null; placeName: string; at: Date }>;
  },
): RouteMapData {
  const time = (d: Date) =>
    d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: input.timeZone });
  const ends = edges(route);
  const known = ends.filter((e): e is NonNullable<typeof e> => e !== null);

  const gaps: RouteMapData["gaps"] = [];
  route.segments.forEach((s, i) => {
    if (s.kind !== "gap") return;
    const before = ends.slice(0, i).reverse().find(Boolean);
    const after = ends.slice(i + 1).find(Boolean);
    if (before && after) gaps.push({ from: before.last, to: after.first });
  });

  let n = 0;
  const stops = route.segments.flatMap((s) => {
    if (s.kind !== "stop") return [];
    n++;
    return [
      {
        at: [s.lat, s.lng] as LatLng,
        label: String(n),
        title: `${s.place ?? `Stop ${n}`} · ${formatDuration(s.seconds)} · ${time(s.from)}–${time(s.to)}`,
      },
    ];
  });

  const flaggedAt = new Set(
    route.flags.filter((f) => f.kind === "visit_far" || f.kind === "visit_in_gap").map((f) => f.at.getTime()),
  );
  const visits = input.visits.flatMap((v) =>
    v.lat === null || v.lng === null
      ? []
      : [{ at: [v.lat, v.lng] as LatLng, title: `Reached ${v.placeName} · ${time(v.at)}`, flagged: flaggedAt.has(v.at.getTime()) }],
  );

  const lastSpot = route.last ? ([route.last.lat, route.last.lng] as LatLng) : (known.at(-1)?.last ?? null);
  return {
    lines: route.segments.flatMap((s) => (s.kind === "move" && s.path.length > 1 ? [s.path] : [])),
    gaps,
    stops,
    visits,
    start: known[0]?.first ?? null,
    end: lastSpot ? { at: lastSpot, live: input.open } : null,
  };
}

export function hasMapContent(data: RouteMapData): boolean {
  return data.lines.length > 0 || data.stops.length > 0 || data.start !== null;
}
