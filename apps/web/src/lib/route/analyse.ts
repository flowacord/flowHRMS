/**
 * Route tracking — the pure rules (ROUTE-TRACKING.md §4).
 *
 * A working day's points in, the day as stops, moves and gaps out, with
 * everything that doesn't add up flagged. No database, no session: the
 * server, the pages and the API share it, and it is tested on its own.
 *
 * Flags are evidence for a person to weigh, never a verdict: nothing here
 * changes attendance.
 */

export type RouteSignalKind =
  | "STARTED"
  | "STOPPED"
  | "RESUMED"
  | "PERMISSION_DENIED"
  | "BACKGROUND_DENIED"
  | "LOCATION_OFF"
  | "BATTERY_SAVER"
  | "CONSENT_MISSING";

export interface RoutePointIn {
  at: Date;
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedMps: number | null;
  isMocked: boolean;
  batteryPct: number | null;
}

export interface RouteSignalIn {
  at: Date;
  kind: RouteSignalKind;
}

/** A company location or saved place, to put a name to a stop. */
export interface KnownSpot {
  name: string;
  lat: number;
  lng: number;
  radiusM: number;
}

/** A "Reached" tap from field visits, to check against the route. */
export interface TappedVisit {
  at: Date;
  lat: number | null;
  lng: number | null;
  placeName: string;
}

export type LatLng = [number, number];

export type GapReason =
  | "location_off"
  | "permission"
  | "battery_saver"
  | "stopped"
  | "not_agreed"
  | "no_signal";

export type Segment =
  | { kind: "stop"; from: Date; to: Date; seconds: number; lat: number; lng: number; place: string | null }
  | { kind: "move"; from: Date; to: Date; seconds: number; metres: number; mode: "walk" | "travel"; path: LatLng[] }
  | { kind: "gap"; from: Date; to: Date; seconds: number; reason: GapReason; ongoing: boolean };

export type FlagKind = "mock" | "gap" | "jump" | "visit_far" | "visit_in_gap" | "not_shared";

export interface RouteFlag {
  kind: FlagKind;
  at: Date;
  until: Date | null;
  text: string;
}

export interface DayRoute {
  segments: Segment[];
  flags: RouteFlag[];
  totals: { metres: number; movingSeconds: number; stoppedSeconds: number; gapSeconds: number };
  /** The cleaned route for a map: good points only, thinned. */
  path: LatLng[];
  last: { at: Date; lat: number; lng: number; batteryPct: number | null } | null;
}

/** A point's expected spacing is a minute; ten without one is a gap. */
export const GAP_AFTER_S = 10 * 60;
/** Worse than this, a fix proves the phone was alive but not where. */
export const POOR_ACCURACY_M = 150;
/** At least this long within STOP_RADIUS_M is a stop. */
export const STOP_MIN_S = 5 * 60;
export const STOP_RADIUS_M = 120;
/**
 * Keeping still, before STOP_MIN_S has passed: the latest fixes, at least
 * STILL_MIN_POINTS over STILL_MIN_S, every one within its own accuracy
 * (plus STILL_SLACK_M) of their middle. A phone indoors wanders tens of
 * metres while nobody moves; that wander is never a journey.
 */
export const STILL_MIN_S = 2 * 60;
export const STILL_MIN_POINTS = 3;
export const STILL_SLACK_M = 25;
/** The accuracy assumed when the phone gave none, and the most any fix is allowed. */
const DEFAULT_ACCURACY_M = 20;
const ACCURACY_CAP_M = 50;
/** Faster than this over more than JUMP_MIN_M can't be a road journey. */
export const JUMP_SPEED_MPS = 70; // ~250 km/h
export const JUMP_MIN_M = 2000;
/** Average speed under this is walking. */
export const WALK_MAX_MPS = 2; // ~7 km/h
/** A visit tapped further than this from the phone's route is flagged. */
export const VISIT_FAR_M = 500;
/** How close in time a route point must be to vouch for a visit tap. */
export const VISIT_WINDOW_S = 3 * 60;
/** Map paths drop points closer than this to the previous kept one. */
const PATH_STEP_M = 20;
const PATH_MAX_POINTS = 2500;

const R = 6_371_000;

/** Great-circle metres between two points. */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const secondsBetween = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 1000));

/** The gap reason a person reads, sentence case, no full stop. */
export const GAP_TEXT: Record<GapReason, string> = {
  location_off: "Location was switched off on the phone",
  permission: "Location permission was taken away",
  battery_saver: "Battery saver stopped the phone sending",
  stopped: "Route sharing was stopped on the phone",
  not_agreed: "Hasn't agreed to share their route",
  no_signal: "Nothing received from the phone",
};

/** Why nothing came in between two moments, from what the phone told us. */
function gapReason(signals: RouteSignalIn[], from: Date, to: Date): GapReason {
  const lead = 2 * 60_000;
  const inside = signals.filter((s) => s.at.getTime() >= from.getTime() - lead && s.at.getTime() <= to.getTime());
  const has = (...kinds: RouteSignalKind[]) => inside.some((s) => kinds.includes(s.kind));
  if (has("CONSENT_MISSING")) return "not_agreed";
  if (has("PERMISSION_DENIED", "BACKGROUND_DENIED")) return "permission";
  if (has("LOCATION_OFF")) return "location_off";
  if (has("BATTERY_SAVER")) return "battery_saver";
  if (has("STOPPED")) return "stopped";
  return "no_signal";
}

function minutes(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

export function formatKm(metres: number): string {
  if (metres < 1000) return `${Math.round(metres)} m`;
  return `${(metres / 1000).toFixed(metres < 10_000 ? 1 : 0)} km`;
}

export { minutes as formatDuration };

function nameFor(spot: { lat: number; lng: number }, known: KnownSpot[]): string | null {
  let best: { name: string; d: number } | null = null;
  for (const k of known) {
    const d = metresBetween(spot, k);
    if (d <= k.radiusM && (!best || d < best.d)) best = { name: k.name, d };
  }
  return best?.name ?? null;
}

interface Clean {
  at: Date;
  lat: number;
  lng: number;
  batteryPct: number | null;
  accuracyM: number | null;
  /** Good enough to place someone (not mocked, accurate, not a jump). */
  placed: boolean;
}

/** How far this fix may be from the truth, in metres. */
function uncertainty(c: Clean): number {
  return Math.min(c.accuracyM ?? DEFAULT_ACCURACY_M, ACCURACY_CAP_M);
}

/** Every fix within its own uncertainty of the group's middle: nobody moved. */
function keptStill(points: Clean[]): boolean {
  const lat = points.reduce((sum, p) => sum + p.lat, 0) / points.length;
  const lng = points.reduce((sum, p) => sum + p.lng, 0) / points.length;
  return points.every((p) => metresBetween({ lat, lng }, p) <= uncertainty(p) + STILL_SLACK_M);
}

/**
 * Distance along fixes, counting a step only once it is longer than the
 * two fixes' combined uncertainty — so a phone wobbling in place adds
 * nothing, while a road journey adds up as before.
 */
function travelledMetres(points: Clean[]): number {
  if (points.length < 2) return 0;
  let metres = 0;
  let anchor = points[0];
  for (const p of points.slice(1)) {
    const d = metresBetween(anchor, p);
    if (d > uncertainty(anchor) + uncertainty(p)) {
      metres += d;
      anchor = p;
    }
  }
  return metres;
}

/**
 * The day, from check-in to check-out (or now, while it is still open).
 * Points outside that window are ignored: they were never meant to exist.
 */
export function analyseDay(input: {
  points: RoutePointIn[];
  signals: RouteSignalIn[];
  checkInAt: Date;
  checkOutAt: Date | null;
  now: Date;
  known?: KnownSpot[];
  visits?: TappedVisit[];
  /** Checked out between punches: not working, so never a gap. */
  breaks?: Array<{ from: Date; to: Date }>;
}): DayRoute {
  const known = input.known ?? [];
  const start = input.checkInAt;
  const end = input.checkOutAt ?? input.now;
  const signals = [...input.signals].sort((a, b) => a.at.getTime() - b.at.getTime());
  const flags: RouteFlag[] = [];

  const inWindow = input.points
    .filter((p) => p.at.getTime() >= start.getTime() && p.at.getTime() <= end.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime());

  // 1. Clean: mocked and impossible points can't place anyone.
  const clean: Clean[] = [];
  let lastPlaced: Clean | null = null;
  const mock: { run: { from: Date; to: Date } | null } = { run: null };
  const closeMock = () => {
    if (mock.run) {
      flags.push({
        kind: "mock",
        at: mock.run.from,
        until: mock.run.to,
        text: "Fake location app in use — these positions were ignored",
      });
      mock.run = null;
    }
  };
  for (const p of inWindow) {
    if (p.isMocked) {
      mock.run = { from: mock.run?.from ?? p.at, to: p.at };
      clean.push({ at: p.at, lat: p.lat, lng: p.lng, batteryPct: p.batteryPct, accuracyM: p.accuracyM, placed: false });
      continue;
    }
    closeMock();
    const accurate = p.accuracyM === null || p.accuracyM <= POOR_ACCURACY_M;
    let placed = accurate;
    if (placed && lastPlaced) {
      const d = metresBetween(lastPlaced, p);
      const s = Math.max(1, secondsBetween(lastPlaced.at, p.at));
      if (d > JUMP_MIN_M && d / s > JUMP_SPEED_MPS) {
        placed = false;
        flags.push({
          kind: "jump",
          at: p.at,
          until: null,
          text: `Jumped ${formatKm(d)} in ${s < 60 ? `${s} s` : minutes(s)} — position ignored`,
        });
      }
    }
    const c: Clean = { at: p.at, lat: p.lat, lng: p.lng, batteryPct: p.batteryPct, accuracyM: p.accuracyM, placed };
    clean.push(c);
    if (placed) lastPlaced = c;
  }
  closeMock();

  // 2. Split the day at every silence longer than GAP_AFTER_S.
  // Any point — even a mocked or inaccurate one — proves the phone was
  // recording, so only true silence makes a gap.
  const segments: Segment[] = [];
  const breaks = [...(input.breaks ?? [])].sort((a, b) => a.from.getTime() - b.from.getTime());
  const gap = (from: Date, to: Date, ongoing: boolean) => {
    // The silence, less any time checked out between punches.
    let pieceFrom = from;
    const pieces: Array<[Date, Date]> = [];
    for (const b of breaks) {
      if (b.to.getTime() <= pieceFrom.getTime() || b.from.getTime() >= to.getTime()) continue;
      if (b.from.getTime() > pieceFrom.getTime()) pieces.push([pieceFrom, b.from]);
      pieceFrom = b.to.getTime() > pieceFrom.getTime() ? b.to : pieceFrom;
    }
    if (pieceFrom.getTime() < to.getTime()) pieces.push([pieceFrom, to]);
    pieces.forEach(([a, b], k) => {
      const seconds = secondsBetween(a, b);
      if (seconds > GAP_AFTER_S) {
        const last = k === pieces.length - 1;
        segments.push({ kind: "gap", from: a, to: b, seconds, reason: gapReason(signals, a, b), ongoing: ongoing && last });
      }
    });
  };
  let cursor = start;
  let run: Clean[] = [];
  for (const c of clean) {
    if (secondsBetween(cursor, c.at) > GAP_AFTER_S) {
      segments.push(...segmentRun(run, known));
      run = [];
      gap(cursor, c.at, false);
    }
    run.push(c);
    cursor = c.at;
  }
  segments.push(...segmentRun(run, known));
  const tailOngoing = input.checkOutAt === null;
  gap(cursor, end, tailOngoing);

  // A day with nothing at all from the phone is one gap, flagged as such.
  if (clean.length === 0 && segments.length === 1 && segments[0].kind === "gap") {
    const g = segments[0];
    flags.push({
      kind: "not_shared",
      at: g.from,
      until: tailOngoing ? null : g.to,
      text: `Route not shared — ${GAP_TEXT[g.reason].toLowerCase()}`,
    });
  } else {
    for (const g of segments) {
      if (g.kind !== "gap") continue;
      flags.push({
        kind: "gap",
        at: g.from,
        until: g.ongoing ? null : g.to,
        text: `${g.ongoing ? "No route since then" : `No route for ${minutes(g.seconds)}`} — ${GAP_TEXT[g.reason].toLowerCase()}`,
      });
    }
  }

  // 3. Taps against the route.
  const placedPoints = clean.filter((c) => c.placed);
  for (const v of input.visits ?? []) {
    if (v.lat === null || v.lng === null) continue;
    if (v.at.getTime() < start.getTime() || v.at.getTime() > end.getTime()) continue;
    const near = placedPoints.filter((p) => Math.abs(p.at.getTime() - v.at.getTime()) <= VISIT_WINDOW_S * 1000);
    const inGap = segments.some(
      (s) => s.kind === "gap" && v.at.getTime() >= s.from.getTime() && v.at.getTime() <= s.to.getTime(),
    );
    if (near.length === 0) {
      if (inGap) {
        flags.push({
          kind: "visit_in_gap",
          at: v.at,
          until: null,
          text: `Reached ${v.placeName} was tapped while the route was off`,
        });
      }
      continue;
    }
    const d = Math.min(...near.map((p) => metresBetween(p, { lat: v.lat!, lng: v.lng! })));
    if (d > VISIT_FAR_M) {
      flags.push({
        kind: "visit_far",
        at: v.at,
        until: null,
        text: `Reached ${v.placeName} was tapped ${formatKm(d)} from where the phone was`,
      });
    }
  }
  flags.sort((a, b) => a.at.getTime() - b.at.getTime());

  // 4. Totals, path, last position.
  const totals = { metres: 0, movingSeconds: 0, stoppedSeconds: 0, gapSeconds: 0 };
  for (const s of segments) {
    if (s.kind === "move") {
      totals.metres += s.metres;
      totals.movingSeconds += s.seconds;
    } else if (s.kind === "stop") totals.stoppedSeconds += s.seconds;
    else totals.gapSeconds += s.seconds;
  }
  totals.metres = Math.round(totals.metres);

  const lastAny = [...clean].reverse().find((c) => c.placed) ?? null;
  return {
    segments,
    flags,
    totals,
    path: thin(placedPoints.map((p) => [p.lat, p.lng] as LatLng)),
    last: lastAny ? { at: lastAny.at, lat: lastAny.lat, lng: lastAny.lng, batteryPct: lastAny.batteryPct } : null,
  };
}

/** Stops and moves inside one unbroken stretch of points. */
function segmentRun(run: Clean[], known: KnownSpot[]): Segment[] {
  const placed = run.filter((c) => c.placed);
  if (placed.length === 0) return [];
  const out: Segment[] = [];

  // Find stops: grow a cluster while points stay near its centre.
  type Stop = { i: number; j: number; lat: number; lng: number };
  const stops: Stop[] = [];
  let i = 0;
  while (i < placed.length) {
    let lat = placed[i].lat;
    let lng = placed[i].lng;
    let j = i;
    while (j + 1 < placed.length && metresBetween({ lat, lng }, placed[j + 1]) <= STOP_RADIUS_M) {
      j++;
      const n = j - i + 1;
      lat += (placed[j].lat - lat) / n;
      lng += (placed[j].lng - lng) / n;
    }
    const cluster = placed.slice(i, j + 1);
    const stillSoFar =
      j === placed.length - 1 &&
      cluster.length >= STILL_MIN_POINTS &&
      secondsBetween(placed[i].at, placed[j].at) >= STILL_MIN_S &&
      keptStill(cluster);
    if (secondsBetween(placed[i].at, placed[j].at) >= STOP_MIN_S || stillSoFar) {
      stops.push({ i, j, lat, lng });
      i = j + 1;
    } else {
      i++;
    }
  }

  const move = (from: number, to: number) => {
    if (to <= from) return;
    const stretch = placed.slice(from, to + 1);
    const metres = travelledMetres(stretch);
    const seconds = secondsBetween(placed[from].at, placed[to].at);
    // Jitter, not a journey: hardly anywhere, or never further than the
    // GPS's own wobble from where it started.
    if (seconds < STOP_MIN_S && (metres < 50 || keptStill(stretch))) return;
    out.push({
      kind: "move",
      from: placed[from].at,
      to: placed[to].at,
      seconds,
      metres: Math.round(metres),
      mode: seconds > 0 && metres / seconds < WALK_MAX_MPS ? "walk" : "travel",
      path: thin(placed.slice(from, to + 1).map((p) => [p.lat, p.lng] as LatLng)),
    });
  };

  let prev = 0;
  for (const s of stops) {
    // The move into a stop ends at its first point; the next starts at its last.
    move(prev, s.i);
    out.push({
      kind: "stop",
      from: placed[s.i].at,
      to: placed[s.j].at,
      seconds: secondsBetween(placed[s.i].at, placed[s.j].at),
      lat: round5(s.lat),
      lng: round5(s.lng),
      place: nameFor(s, known),
    });
    prev = s.j;
  }
  move(prev, placed.length - 1);
  return out;
}

function round5(n: number): number {
  return Math.round(n * 1e5) / 1e5;
}

/** Drop points that add nothing to a drawn line, and cap the count. */
export function thin(points: LatLng[]): LatLng[] {
  const out: LatLng[] = [];
  for (const p of points) {
    const prev = out.at(-1);
    if (!prev || metresBetween({ lat: prev[0], lng: prev[1] }, { lat: p[0], lng: p[1] }) >= PATH_STEP_M) {
      out.push([round5(p[0]), round5(p[1])]);
    }
  }
  const lastPoint = points.at(-1);
  if (lastPoint && out.length && out.at(-1) !== lastPoint) {
    const tail: LatLng = [round5(lastPoint[0]), round5(lastPoint[1])];
    const prev = out.at(-1)!;
    if (prev[0] !== tail[0] || prev[1] !== tail[1]) out.push(tail);
  }
  if (out.length <= PATH_MAX_POINTS) return out;
  const step = out.length / PATH_MAX_POINTS;
  return Array.from({ length: PATH_MAX_POINTS }, (_, k) => out[Math.floor(k * step)]).concat([out.at(-1)!]);
}

/** Where someone is, for the team map. */
export type LiveStatus = "moving" | "stopped" | "offline" | "not_sharing" | "checked_out" | "not_checked_in";

export function liveStatus(input: {
  checkedIn: boolean;
  checkedOut: boolean;
  lastAt: Date | null;
  lastSegment: Segment["kind"] | null;
  now: Date;
}): LiveStatus {
  if (!input.checkedIn) return "not_checked_in";
  if (input.checkedOut) return "checked_out";
  if (!input.lastAt) return "not_sharing";
  if (secondsBetween(input.lastAt, input.now) > GAP_AFTER_S) return "offline";
  return input.lastSegment === "stop" ? "stopped" : "moving";
}

export const LIVE_STATUS_TEXT: Record<LiveStatus, string> = {
  moving: "On the move",
  stopped: "Stopped",
  offline: "No signal",
  not_sharing: "Not sharing",
  checked_out: "Checked out",
  not_checked_in: "Not checked in",
};

/**
 * What the summary keeps once the raw points are gone: the segments
 * without their paths, and the flags. Dates as ISO strings (it is JSON).
 */
export interface StoredSummary {
  v: 1;
  segments: Array<
    | { kind: "stop"; from: string; to: string; seconds: number; lat: number; lng: number; place: string | null }
    | { kind: "move"; from: string; to: string; seconds: number; metres: number; mode: "walk" | "travel" }
    | { kind: "gap"; from: string; to: string; seconds: number; reason: GapReason; ongoing: boolean }
  >;
  flags: Array<{ kind: FlagKind; at: string; until: string | null; text: string }>;
}

export function toStoredSummary(route: DayRoute): StoredSummary {
  return {
    v: 1,
    segments: route.segments.map((s) => {
      const base = { from: s.from.toISOString(), to: s.to.toISOString(), seconds: s.seconds };
      if (s.kind === "move") return { kind: "move", ...base, metres: s.metres, mode: s.mode };
      if (s.kind === "stop") return { kind: "stop", ...base, lat: s.lat, lng: s.lng, place: s.place };
      return { kind: "gap", ...base, reason: s.reason, ongoing: s.ongoing };
    }),
    flags: route.flags.map((f) => ({
      kind: f.kind,
      at: f.at.toISOString(),
      until: f.until?.toISOString() ?? null,
      text: f.text,
    })),
  };
}

/** A stored summary back into a route without a path (points deleted). */
export function fromStoredSummary(summary: unknown): Pick<DayRoute, "segments" | "flags"> | null {
  const s = summary as StoredSummary | null;
  if (!s || s.v !== 1 || !Array.isArray(s.segments) || !Array.isArray(s.flags)) return null;
  return {
    segments: s.segments.map((x) => {
      const from = new Date(x.from);
      const to = new Date(x.to);
      if (x.kind === "move") return { ...x, from, to, path: [] };
      return { ...x, from, to };
    }) as Segment[],
    flags: s.flags.map((f) => ({ ...f, at: new Date(f.at), until: f.until ? new Date(f.until) : null })),
  };
}
