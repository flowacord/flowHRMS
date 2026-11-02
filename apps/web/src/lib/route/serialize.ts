import { formatDuration, formatKm, GAP_TEXT, LIVE_STATUS_TEXT, type DayRoute, type LiveStatus } from "./analyse";

/**
 * The JSON the app reads (api/v1/route/*): dates as ISO strings, and the
 * words already chosen, so the phone shows exactly what the web shows.
 */

export function serializeDayRoute(route: DayRoute) {
  return {
    totals: {
      ...route.totals,
      distanceText: formatKm(route.totals.metres),
      movingText: formatDuration(route.totals.movingSeconds),
      stoppedText: formatDuration(route.totals.stoppedSeconds),
      gapText: formatDuration(route.totals.gapSeconds),
    },
    path: route.path,
    last: route.last ? { ...route.last, at: route.last.at.toISOString() } : null,
    flags: route.flags.map((f) => ({
      kind: f.kind,
      at: f.at.toISOString(),
      until: f.until?.toISOString() ?? null,
      text: f.text,
    })),
    segments: route.segments.map((s) => {
      const base = { from: s.from.toISOString(), to: s.to.toISOString(), seconds: s.seconds, durationText: formatDuration(s.seconds) };
      if (s.kind === "stop") return { kind: "stop" as const, ...base, lat: s.lat, lng: s.lng, place: s.place };
      if (s.kind === "move") {
        return { kind: "move" as const, ...base, metres: s.metres, distanceText: formatKm(s.metres), mode: s.mode, path: s.path };
      }
      return { kind: "gap" as const, ...base, reason: s.reason, reasonText: GAP_TEXT[s.reason], ongoing: s.ongoing };
    }),
  };
}

export function liveStatusText(status: LiveStatus): string {
  return LIVE_STATUS_TEXT[status];
}
