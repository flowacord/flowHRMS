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

/** What Android's activity recognition said the person was doing. */
export type RouteActivity = "still" | "walking" | "running" | "cycling" | "vehicle";

export interface RoutePointIn {
  at: Date;
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedMps: number | null;
  isMocked: boolean;
  batteryPct: number | null;
  activity?: RouteActivity | null;
}

/** Steps the phone counted in one 2-second bucket, and the way it faced. */
export interface RouteStepIn {
  at: Date;
  steps: number;
  headingDeg: number | null;
}

export interface RouteSignalIn {
  at: Date;
  kind: RouteSignalKind;
  /** The phone's word on why, e.g. STOPPED "no_consent". */
  detail?: string | null;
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
  | "switched_off"
  | "no_signal"
  | "weak_gps";

export type Segment =
  | { kind: "stop"; from: Date; to: Date; seconds: number; lat: number; lng: number; place: string | null }
  | { kind: "move"; from: Date; to: Date; seconds: number; metres: number; mode: "walk" | "travel"; path: LatLng[] }
  | {
      kind: "gap";
      from: Date;
      to: Date;
      seconds: number;
      reason: GapReason;
      ongoing: boolean;
      /**
       * No GPS only: the straight line between the good fixes either side.
       * At least that far was covered, so it counts towards the day.
       */
      metres?: number;
    };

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
/**
 * Phones send little or nothing while nobody moves. A silence up to this
 * long, with the phone saying "still" on both sides at the same spot and
 * giving no reason, is the stop going on, not a missing route.
 */
export const STILL_SILENCE_MAX_S = 30 * 60;
/** Worse than this, a fix proves the phone was alive but not where. */
export const POOR_ACCURACY_M = 150;
/**
 * At least this good, a fix can draw a line and add distance. Worse fixes
 * come from mobile towers and Wi-Fi, not satellites: they hop between a few
 * fixed spots hundreds of metres apart, and joined up they zigzag across
 * buildings. They can still keep a stop going.
 */
export const TRACK_ACCURACY_M = 40;
/**
 * Longer than this with only rough fixes, and not where they were before,
 * the route can't say where someone went: it says so rather than drawing a
 * guess.
 */
export const WEAK_AFTER_S = 5 * 60;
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
const PATH_STEP_M = 8;
/** The shortest step that adds distance along a smoothed track. */
const MIN_STEP_M = 8;
/**
 * The smoother's process noise, m²/s³: how sharply someone can speed up,
 * slow down or turn. Low enough to iron out a satellite fix's few metres of
 * scatter, high enough to follow a turn at a junction.
 */
const SMOOTH_Q = 0.5;
/**
 * Dead reckoning: a GPS gap this long (or shorter, down to DR_MIN_S) with
 * at least DR_MIN_STEPS steps is walked through from the step counter and
 * the phone's direction, then fitted to the good fixes either side.
 */
export const DR_MIN_S = 10;
export const DR_MAX_S = 10 * 60;
const DR_MIN_STEPS = 10;
/** How far off a dead-reckoned point may be, for the smoother. */
const DR_ACCURACY_M = 15;
/** A step's length when the day has no walk with GPS to measure it from. */
export const DEFAULT_STRIDE_M = 0.72;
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
  // PERMISSION_DENIED / BACKGROUND_DENIED. The phone also sends PERMISSION_DENIED
  // for Approximate-only location and for notifications refused on Android 13+
  // (details "approximate_only", "notifications_off"): it never records then.
  permission: "Location or notification permission was taken away",
  battery_saver: "Battery saver stopped the phone sending",
  stopped: "Route sharing was stopped on the phone",
  not_agreed: "Hasn't agreed to share their route",
  // The phone was recording and stopped because route sharing was turned
  // off (the person's own "Stop sharing my route", or the consent ended).
  switched_off: "Switched off route sharing on their phone",
  no_signal: "Nothing received from the phone",
  weak_gps: "The phone had no GPS fix, only rough positions",
};

/** Why nothing came in between two moments, from what the phone told us. */
function gapReason(signals: RouteSignalIn[], from: Date, to: Date): GapReason {
  const lead = 2 * 60_000;
  const inside = signals.filter((s) => s.at.getTime() >= from.getTime() - lead && s.at.getTime() <= to.getTime());
  const has = (...kinds: RouteSignalKind[]) => inside.some((s) => kinds.includes(s.kind));
  if (inside.some((s) => s.kind === "STOPPED" && s.detail === "no_consent")) return "switched_off";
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

/** "The phone had no GPS fix" → "the phone had no GPS fix", for the middle of a sentence. */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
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
  /** Good enough to draw: placed, and a satellite-grade fix (TRACK_ACCURACY_M). */
  precise: boolean;
  activity: RouteActivity | null;
  /** Worked out by dead reckoning, not measured. */
  estimated?: boolean;
}

/** Steps for the day, and a step's length for this person. */
interface Motion {
  steps: RouteStepIn[];
  strideM: number;
}

/** How far this fix may be from the truth, in metres. */
function uncertainty(c: Clean): number {
  return Math.min(c.accuracyM ?? DEFAULT_ACCURACY_M, ACCURACY_CAP_M);
}

/** A rough fix's own word on how far off it may be, uncapped. */
function roughness(c: Clean): number {
  return c.accuracyM ?? DEFAULT_ACCURACY_M;
}

/** Every fix within its own uncertainty of the group's middle: nobody moved. */
function keptStill(points: Clean[]): boolean {
  const lat = points.reduce((sum, p) => sum + p.lat, 0) / points.length;
  const lng = points.reduce((sum, p) => sum + p.lng, 0) / points.length;
  return points.every((p) => metresBetween({ lat, lng }, p) <= uncertainty(p) + STILL_SLACK_M);
}

/**
 * Distance along a smoothed track, counting a step only once it is longer
 * than the two fixes' combined uncertainty — so a phone wobbling in place
 * adds nothing. With a fix every few seconds the steps are short, so a
 * walk's turns still count.
 */
function travelledMetres(points: Clean[]): number {
  if (points.length < 2) return 0;
  let metres = 0;
  let anchor = points[0];
  for (const p of points.slice(1)) {
    const d = metresBetween(anchor, p);
    if (d > Math.max(MIN_STEP_M, uncertainty(anchor) + uncertainty(p))) {
      metres += d;
      anchor = p;
    }
  }
  return metres;
}

/**
 * Drop single fixes that leap out and straight back: a phone indoors
 * sometimes reports a spot 60 m away, confidently, for one fix. Also drops
 * a fix that would need an impossible speed to reach. A real detour has
 * fixes along the way, so it is never one point.
 */
function dropSpikes(points: Clean[]): Clean[] {
  if (points.length < 3) return points;
  const out: Clean[] = [points[0]];
  for (let k = 1; k < points.length; k++) {
    const a = out[out.length - 1];
    const b = points[k];
    const c = points[k + 1];
    const ab = metresBetween(a, b);
    const tolerance = STILL_SLACK_M + uncertainty(b);
    if (ab > tolerance && ab / Math.max(1, secondsBetween(a.at, b.at)) > JUMP_SPEED_MPS) continue;
    if (c && ab > tolerance && secondsBetween(a.at, c.at) <= VISIT_WINDOW_S) {
      const bc = metresBetween(b, c);
      if (bc > tolerance && metresBetween(a, c) < 0.5 * Math.min(ab, bc)) continue;
    }
    out.push(b);
  }
  return out;
}

/**
 * Kalman smoothing, forwards then back (Rauch-Tung-Striebel), as fitness
 * and ride apps do: each fix is weighed by its own accuracy against where
 * someone moving at a steady speed would be. The server has the whole day,
 * so every point is placed knowing what came both before and after it.
 * East and north are smoothed separately, in metres around the first fix.
 */
function smooth(points: Clean[]): Clean[] {
  if (points.length < 3) return points;
  const rad = Math.PI / 180;
  const o = points[0];
  const kx = R * rad * Math.cos(o.lat * rad);
  const ky = R * rad;
  const t = points.map((p) => p.at.getTime() / 1000);
  const r = points.map((p) => Math.max(3, uncertainty(p)) ** 2);
  // State [position, speed]; covariance [a b; b d] stored as [a, b, d].
  type State = [number, number];
  type Cov = [number, number, number];
  const axis = (z: number[]): number[] => {
    const n = z.length;
    const filtered: State[] = [[z[0], 0]];
    const filteredP: Cov[] = [[r[0], 0, 4]];
    const predicted: State[] = [filtered[0]];
    const predictedP: Cov[] = [filteredP[0]];
    for (let k = 1; k < n; k++) {
      const dt = Math.max(0.5, t[k] - t[k - 1]);
      const [m0, m1] = filtered[k - 1];
      const [a, b, d] = filteredP[k - 1];
      const mp: State = [m0 + dt * m1, m1];
      const Pp: Cov = [
        a + 2 * dt * b + dt * dt * d + (SMOOTH_Q * dt ** 3) / 3,
        b + dt * d + (SMOOTH_Q * dt ** 2) / 2,
        d + SMOOTH_Q * dt,
      ];
      const s = Pp[0] + r[k];
      const k0 = Pp[0] / s;
      const k1 = Pp[1] / s;
      const y = z[k] - mp[0];
      predicted.push(mp);
      predictedP.push(Pp);
      filtered.push([mp[0] + k0 * y, mp[1] + k1 * y]);
      filteredP.push([(1 - k0) * Pp[0], (1 - k0) * Pp[1], Pp[2] - k1 * Pp[1]]);
    }
    const out = new Array<number>(n);
    let next = filtered[n - 1];
    out[n - 1] = next[0];
    for (let k = n - 2; k >= 0; k--) {
      const dt = Math.max(0.5, t[k + 1] - t[k]);
      const [a, b, d] = filteredP[k];
      // Gain C = P(k) F' inverse(P-(k+1)), with F = [1 dt; 0 1].
      const [qa, qb, qd] = predictedP[k + 1];
      const det = qa * qd - qb * qb || 1e-9;
      const ia = qd / det;
      const ib = -qb / det;
      const id = qa / det;
      // P(k) F' = [a + dt b, b; b + dt d, d]. (It was F P, transposed: fine
      // over a few fixes seconds apart, wildly off across long quiet stretches.)
      const m00 = a + dt * b;
      const m10 = b + dt * d;
      const c00 = m00 * ia + b * ib;
      const c01 = m00 * ib + b * id;
      const c10 = m10 * ia + d * ib;
      const c11 = m10 * ib + d * id;
      const e0 = next[0] - predicted[k + 1][0];
      const e1 = next[1] - predicted[k + 1][1];
      next = [filtered[k][0] + c00 * e0 + c01 * e1, filtered[k][1] + c10 * e0 + c11 * e1];
      out[k] = next[0];
    }
    return out;
  };
  const xs = axis(points.map((p) => (p.lng - o.lng) * kx));
  const ys = axis(points.map((p) => (p.lat - o.lat) * ky));
  return points.map((p, k) => {
    const placed = { ...p, lat: o.lat + ys[k] / ky, lng: o.lng + xs[k] / kx };
    // Smoothing only nudges a fix within its own error; never further.
    return metresBetween(p, placed) <= 2 * Math.max(3, uncertainty(p)) + STILL_SLACK_M ? placed : p;
  });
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
  /** Steps from the phone, when the person allowed "Physical activity". */
  steps?: RouteStepIn[];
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
      clean.push({
        at: p.at,
        lat: p.lat,
        lng: p.lng,
        batteryPct: p.batteryPct,
        accuracyM: p.accuracyM,
        placed: false,
        precise: false,
        activity: p.activity ?? null,
      });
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
    const precise = placed && (p.accuracyM ?? DEFAULT_ACCURACY_M) <= TRACK_ACCURACY_M;
    const c: Clean = {
      at: p.at,
      lat: p.lat,
      lng: p.lng,
      batteryPct: p.batteryPct,
      accuracyM: p.accuracyM,
      placed,
      precise,
      activity: p.activity ?? null,
    };
    clean.push(c);
    if (placed) lastPlaced = c;
  }
  closeMock();

  const daySteps = [...(input.steps ?? [])].sort((a, b) => a.at.getTime() - b.at.getTime());
  const motion: Motion = { steps: daySteps, strideM: strideFor(clean, daySteps) };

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
  // Sat still and the phone went quiet: same spot, "still" both sides, no
  // reason given, not across a check-out. The stop simply carries on.
  const satStill = (a: Clean | null, b: Clean) =>
    a !== null &&
    a.placed &&
    b.placed &&
    a.activity === "still" &&
    b.activity === "still" &&
    secondsBetween(a.at, b.at) <= STILL_SILENCE_MAX_S &&
    metresBetween(a, b) <= uncertainty(a) + uncertainty(b) + STILL_SLACK_M &&
    gapReason(signals, a.at, b.at) === "no_signal" &&
    !breaks.some((br) => br.from.getTime() < b.at.getTime() && br.to.getTime() > a.at.getTime());
  let cursor = start;
  let prev: Clean | null = null;
  let run: Clean[] = [];
  for (const c of clean) {
    if (secondsBetween(cursor, c.at) > GAP_AFTER_S && !satStill(prev, c)) {
      segments.push(...segmentRun(run, known, motion));
      run = [];
      gap(cursor, c.at, false);
    }
    run.push(c);
    cursor = c.at;
    prev = c;
  }
  segments.push(...segmentRun(run, known, motion));
  const tailOngoing = input.checkOutAt === null;
  gap(cursor, end, tailOngoing);

  // A day with nothing at all from the phone is one gap, flagged as such.
  if (clean.length === 0 && segments.length === 1 && segments[0].kind === "gap") {
    const g = segments[0];
    flags.push({
      kind: "not_shared",
      at: g.from,
      until: tailOngoing ? null : g.to,
      text: `Route not shared — ${lowerFirst(GAP_TEXT[g.reason])}`,
    });
  } else {
    for (const g of segments) {
      if (g.kind !== "gap") continue;
      flags.push({
        kind: "gap",
        at: g.from,
        until: g.ongoing ? null : g.to,
        text: `${g.ongoing ? "No route since then" : `No route for ${minutes(g.seconds)}`} — ${lowerFirst(GAP_TEXT[g.reason])}`,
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
    else {
      totals.gapSeconds += s.seconds;
      totals.metres += s.metres ?? 0;
    }
  }
  totals.metres = Math.round(totals.metres);

  // Where they were last: the last good fix if it is recent, else whatever
  // came last — and always the time the phone was last heard from.
  const lastAny = [...clean].reverse().find((c) => c.placed) ?? null;
  const lastPrecise = [...clean].reverse().find((c) => c.precise) ?? null;
  const where =
    lastAny && lastPrecise && secondsBetween(lastPrecise.at, lastAny.at) <= WEAK_AFTER_S ? lastPrecise : lastAny;
  return {
    segments,
    flags,
    totals,
    path: segments.flatMap((s) => (s.kind === "move" ? s.path : [])),
    last:
      lastAny && where ? { at: lastAny.at, lat: where.lat, lng: where.lng, batteryPct: lastAny.batteryPct } : null,
  };
}

/**
 * Stops and moves inside one unbroken stretch of points.
 *
 * Only good fixes draw the route. Between two of them, a short stretch
 * without GPS that the person walked is followed by dead reckoning. Rough
 * fixes otherwise mean one of two things: the person stayed where they were
 * (each rough fix is within its own accuracy of that spot), so they carry
 * the stop on; or they didn't, and for longer than WEAK_AFTER_S that is a
 * "no GPS" gap, not a zigzag.
 */
function segmentRun(run: Clean[], known: KnownSpot[], motion: Motion): Segment[] {
  const placed = run.filter((c) => c.placed);
  if (placed.length === 0) return [];
  const out: Segment[] = [];
  let piece: Clean[] = [];
  let rough: Clean[] = [];
  let before: Clean | null = null;
  const settle = (after: Clean | null) => {
    const walked = before && after ? deadReckon(before, after, motion) : null;
    if (walked) {
      piece.push(...walked);
      rough = [];
      return;
    }
    if (rough.length === 0) return;
    const spot = before ?? after ?? centreOf(rough);
    const stayed =
      rough.every((c) => metresBetween(spot, c) <= roughness(c) + STILL_SLACK_M) &&
      (!before || !after || metresBetween(before, after) <= STOP_RADIUS_M);
    const from = before?.at ?? rough[0].at;
    const to = after?.at ?? rough[rough.length - 1].at;
    if (stayed) {
      // Still there: the rough fixes keep the stop going, at the good spot.
      const accuracyM = before?.accuracyM ?? after?.accuracyM ?? null;
      piece.push(...rough.map((c) => ({ ...c, lat: spot.lat, lng: spot.lng, accuracyM })));
    } else if (secondsBetween(from, to) > WEAK_AFTER_S) {
      out.push(...segmentPiece(piece, known));
      piece = [];
      const metres = before && after ? Math.round(metresBetween(before, after)) : 0;
      const prev = out[out.length - 1];
      if (prev?.kind === "gap" && prev.reason === "weak_gps" && prev.to.getTime() === from.getTime()) {
        // One good fix between two stretches without GPS: still one stretch.
        prev.to = to;
        prev.seconds = secondsBetween(prev.from, to);
        prev.metres = (prev.metres ?? 0) + metres;
      } else {
        out.push({ kind: "gap", from, to, seconds: secondsBetween(from, to), reason: "weak_gps", ongoing: false, metres });
      }
    }
    rough = [];
  };
  for (const c of placed) {
    if (c.precise) {
      settle(c);
      piece.push(c);
      before = c;
    } else {
      rough.push(c);
    }
  }
  settle(null);
  out.push(...segmentPiece(piece, known));
  return out;
}

/**
 * What most of a stretch's fixes say the person was doing: the activity
 * at least ACTIVITY_SHARE of them agree on, else null (go by speed).
 * "Still" must be nearly unanimous.
 */
const ACTIVITY_SHARE = 0.5;
function activityOf(stretch: Clean[]): RouteActivity | null {
  const counts = new Map<RouteActivity, number>();
  for (const c of stretch) if (c.activity) counts.set(c.activity, (counts.get(c.activity) ?? 0) + 1);
  let best: RouteActivity | null = null;
  let most = 0;
  for (const [kind, n] of counts) {
    if (n > most) {
      best = kind;
      most = n;
    }
  }
  if (!best) return null;
  const share = most / stretch.length;
  if (best === "still") return share >= 0.8 ? "still" : null;
  return share >= ACTIVITY_SHARE ? best : null;
}

/**
 * This person's step length today, from walks with good GPS: the GPS
 * distance over the steps counted in the same minutes. A minute counts when
 * it has plenty of steps and good fixes; without enough of them, a typical
 * adult stride.
 */
function strideFor(clean: Clean[], steps: RouteStepIn[]): number {
  if (steps.length === 0) return DEFAULT_STRIDE_M;
  const minute = (d: Date) => Math.floor(d.getTime() / 60_000);
  const stepsIn = new Map<number, number>();
  for (const s of steps) stepsIn.set(minute(s.at), (stepsIn.get(minute(s.at)) ?? 0) + s.steps);
  const good = new Map<number, Clean[]>();
  for (const c of clean) {
    if (!c.precise || (c.accuracyM ?? DEFAULT_ACCURACY_M) > 20) continue;
    const k = minute(c.at);
    if ((stepsIn.get(k) ?? 0) < 40) continue;
    const list = good.get(k) ?? [];
    list.push(c);
    good.set(k, list);
  }
  let metres = 0;
  let counted = 0;
  for (const [k, points] of good) {
    if (points.length < 10) continue;
    // Fixes about 10 s apart: long enough steps that the GPS scatter barely adds.
    let last = points[0];
    let m = 0;
    for (const p of points) {
      if (secondsBetween(last.at, p.at) >= 10) {
        m += metresBetween(last, p);
        last = p;
      }
    }
    metres += m;
    counted += stepsIn.get(k) ?? 0;
  }
  if (counted < 200) return DEFAULT_STRIDE_M;
  return Math.min(1.0, Math.max(0.45, metres / counted));
}

/**
 * Dead reckoning through a GPS gap from `a` to `b` (both good fixes): add
 * up each bucket's steps, one stride each, the way the phone faced. Which
 * way the phone faces against the way the person walks isn't known (hand,
 * pocket, bag), so the walked shape is turned to run from `a` towards `b`,
 * and what is left over is shared out along it (Bowditch's rule) so it ends
 * exactly on `b`. Null when it can't be trusted — too few steps, a
 * vehicle, steps that can't explain the distance, a shape that doesn't fit
 * — and the gap is then handled as before.
 */
function deadReckon(a: Clean, b: Clean, motion: Motion): Clean[] | null {
  const seconds = secondsBetween(a.at, b.at);
  if (seconds < DR_MIN_S || seconds > DR_MAX_S) return null;
  if (a.activity === "vehicle" || b.activity === "vehicle") return null;
  const buckets = motion.steps.filter((s) => s.at.getTime() > a.at.getTime() && s.at.getTime() < b.at.getTime());
  const total = buckets.reduce((sum, s) => sum + s.steps, 0);
  if (total < DR_MIN_STEPS) return null;

  const rad = Math.PI / 180;
  const kx = R * rad * Math.cos(a.lat * rad);
  const ky = R * rad;
  const target = { x: (b.lng - a.lng) * kx, y: (b.lat - a.lat) * ky };
  const straight = Math.hypot(target.x, target.y);
  const length = total * motion.strideM;
  // Fewer steps than the distance needs: they rode or drove part of it.
  if (length < 0.7 * straight) return null;
  // Far more steps than the distance needs: walking about inside one place
  // (an office floor, a shop), not going anywhere. The steps can't say
  // where, so they add nothing. (Drawn, they made a 1.3 km "walk" out of a
  // morning at a desk.)
  if (length > 3 * straight + 100) return null;

  // The walked shape, with each bucket's heading (the last known one when
  // the phone gave none for a bucket).
  let heading = buckets.find((s) => s.headingDeg !== null)?.headingDeg ?? null;
  if (heading === null) return null;
  const shape: Array<{ at: Date; x: number; y: number; along: number }> = [];
  let x = 0;
  let y = 0;
  let along = 0;
  for (const s of buckets) {
    if (s.headingDeg !== null) heading = s.headingDeg;
    const d = s.steps * motion.strideM;
    x += d * Math.sin(heading * rad);
    y += d * Math.cos(heading * rad);
    along += d;
    shape.push({ at: s.at, x, y, along });
  }
  const reach = Math.hypot(x, y);
  // A walk out and back to nearly the same spot can't be turned to fit;
  // a short one adds little, so leave it.
  if (reach < 15 || reach < 0.25 * along) return null;
  const turn = Math.atan2(target.x, target.y) - Math.atan2(x, y);
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  // Turning a vector clockwise by `turn` in (east, north).
  const turned = shape.map((p) => ({ ...p, x: p.x * cos + p.y * sin, y: -p.x * sin + p.y * cos }));
  const end = turned[turned.length - 1];
  const misfit = { x: target.x - end.x, y: target.y - end.y };
  // The walked shape must end near the second fix by itself: a big
  // leftover means the steps describe some other walk.
  if (Math.hypot(misfit.x, misfit.y) > Math.max(30, 0.5 * straight)) return null;

  return turned.map((p) => {
    const share = p.along / along;
    return {
      at: p.at,
      lat: a.lat + (p.y + misfit.y * share) / ky,
      lng: a.lng + (p.x + misfit.x * share) / kx,
      batteryPct: a.batteryPct,
      accuracyM: DR_ACCURACY_M,
      placed: true,
      precise: true,
      activity: "walking" as const,
      estimated: true,
    };
  });
}

function centreOf(points: Clean[]): { lat: number; lng: number } {
  return {
    lat: points.reduce((sum, p) => sum + p.lat, 0) / points.length,
    lng: points.reduce((sum, p) => sum + p.lng, 0) / points.length,
  };
}

/** Stops and moves along good fixes: spikes out, smoothed, then grouped. */
function segmentPiece(piece: Clean[], known: KnownSpot[]): Segment[] {
  const placed = smooth(dropSpikes(piece));
  if (placed.length === 0) return [];
  const out: Segment[] = [];

  // Find stops: grow a cluster while points stay near its centre — and
  // near where it began, or a slow or closely sampled walk would drag the
  // centre along with it and pass for a stop.
  type Stop = { i: number; j: number; lat: number; lng: number };
  const stops: Stop[] = [];
  let i = 0;
  while (i < placed.length) {
    let lat = placed[i].lat;
    let lng = placed[i].lng;
    let j = i;
    while (
      j + 1 < placed.length &&
      metresBetween({ lat, lng }, placed[j + 1]) <= STOP_RADIUS_M &&
      metresBetween(placed[i], placed[j + 1]) <= STOP_RADIUS_M
    ) {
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
    const doing = activityOf(stretch);
    // The phone's own sensors say nobody moved: the GPS wandered.
    if (doing === "still" && metres < 200) return;
    const mode =
      doing === "walking" || doing === "running"
        ? "walk"
        : doing === "cycling" || doing === "vehicle"
          ? "travel"
          : seconds > 0 && metres / seconds < WALK_MAX_MPS
            ? "walk"
            : "travel";
    out.push({
      kind: "move",
      from: placed[from].at,
      to: placed[to].at,
      seconds,
      metres: Math.round(metres),
      mode,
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
    | { kind: "gap"; from: string; to: string; seconds: number; reason: GapReason; ongoing: boolean; metres?: number }
  >;
  flags: Array<{ kind: FlagKind; at: string; until: string | null; text: string }>;
  /**
   * Minutes outside the work area during the day's REGULAR punches, field
   * trips left out (overtime spec §6.11). Missing on summaries stored
   * before it existed; null when it couldn't be told (no area to compare).
   */
  outsideAreaMinutes?: number | null;
}

export function toStoredSummary(
  route: DayRoute,
  extra: { outsideAreaMinutes?: number | null } = {},
): StoredSummary {
  return {
    v: 1,
    segments: route.segments.map((s) => {
      const base = { from: s.from.toISOString(), to: s.to.toISOString(), seconds: s.seconds };
      if (s.kind === "move") return { kind: "move", ...base, metres: s.metres, mode: s.mode };
      if (s.kind === "stop") return { kind: "stop", ...base, lat: s.lat, lng: s.lng, place: s.place };
      return s.metres
        ? { kind: "gap", ...base, reason: s.reason, ongoing: s.ongoing, metres: s.metres }
        : { kind: "gap", ...base, reason: s.reason, ongoing: s.ongoing };
    }),
    flags: route.flags.map((f) => ({
      kind: f.kind,
      at: f.at.toISOString(),
      until: f.until?.toISOString() ?? null,
      text: f.text,
    })),
    ...(extra.outsideAreaMinutes !== undefined ? { outsideAreaMinutes: extra.outsideAreaMinutes } : {}),
  };
}

/** The stored minutes outside the area; null when unknown or stored before it existed. */
export function storedOutsideAreaMinutes(summary: unknown): number | null {
  const value = (summary as StoredSummary | null)?.outsideAreaMinutes;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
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
