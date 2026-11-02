import { apiClient } from './api';
import { APP_TIME_ZONE } from './time';

/** The shapes /api/v1/route/* answers with (apps/web/src/lib/route/serialize.ts). */

export type LatLng = [number, number];

export type RouteSegment =
  | { kind: 'stop'; from: string; to: string; seconds: number; durationText: string; lat: number; lng: number; place: string | null }
  | {
      kind: 'move';
      from: string;
      to: string;
      seconds: number;
      durationText: string;
      metres: number;
      distanceText: string;
      mode: 'walk' | 'travel';
      path: LatLng[];
    }
  | { kind: 'gap'; from: string; to: string; seconds: number; durationText: string; reason: string; reasonText: string; ongoing: boolean };

export interface RouteFlag {
  kind: 'mock' | 'gap' | 'jump' | 'visit_far' | 'visit_in_gap' | 'not_shared';
  at: string;
  until: string | null;
  text: string;
}

export interface DayRoute {
  date: string;
  today: string;
  person: { membershipId: string; name: string; designation: string | null };
  day: null | {
    checkInAt: string;
    checkOutAt: string | null;
    recorded: boolean;
    summaryOnly: boolean;
    batteryPct: number | null;
    totals: {
      metres: number;
      movingSeconds: number;
      stoppedSeconds: number;
      gapSeconds: number;
      distanceText: string;
      movingText: string;
      stoppedText: string;
      gapText: string;
    };
    path: LatLng[];
    last: { at: string; lat: number; lng: number; batteryPct: number | null } | null;
    flags: RouteFlag[];
    segments: RouteSegment[];
  };
}

export type LiveStatus = 'moving' | 'stopped' | 'offline' | 'not_sharing' | 'checked_out' | 'not_checked_in';

export interface TeamRoutes {
  date: string;
  today: string;
  companyOn: boolean;
  canChooseTracked: boolean;
  departments: Array<{ id: string; name: string }>;
  people: Array<{
    membershipId: string;
    name: string;
    designation: string | null;
    departmentName: string | null;
    enrolled: boolean;
    status: LiveStatus;
    statusText: string;
    checkInAt: string | null;
    checkOutAt: string | null;
    last: { lat: number; lng: number; at: string } | null;
    batteryPct: number | null;
    distanceM: number;
    distanceText: string;
    flagCount: number;
  }>;
  team: Array<{ membershipId: string; name: string; designation: string | null; enrolled: boolean }>;
}

export const routeApi = {
  async day(membershipId: string | undefined, date: string | undefined) {
    const res = await apiClient<{ ok: boolean; data?: DayRoute; error?: string }>('/route/day', {
      params: { membershipId, date },
    });
    return res.data?.ok && res.data.data
      ? { ok: true as const, data: res.data.data }
      : { ok: false as const, error: res.error ?? "Couldn't load the route." };
  },

  async team(date: string | undefined, department?: string | null) {
    const res = await apiClient<{ ok: boolean; data?: TeamRoutes; error?: string }>('/route/team', {
      params: { date, department: department ?? undefined },
    });
    return res.data?.ok && res.data.data
      ? { ok: true as const, data: res.data.data }
      : { ok: false as const, error: res.error ?? "Couldn't load the team's routes." };
  },

  async setTracked(membershipId: string, enabled: boolean) {
    const res = await apiClient<{ ok: boolean; message?: string; error?: string }>('/route/tracked', {
      method: 'PATCH',
      body: JSON.stringify({ membershipId, enabled }),
    });
    return res.data?.ok
      ? { ok: true as const, message: res.data.message ?? 'Saved.' }
      : { ok: false as const, error: res.error ?? res.data?.error ?? "Couldn't save." };
  },
};

/** "11:42 am" in IST, whatever the phone's own time zone (lib/time.ts). */
export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: APP_TIME_ZONE });
}

export function shiftDate(date: string, days: number): string {
  return new Date(new Date(`${date}T00:00:00.000Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

export function longDate(date: string): string {
  return new Date(`${date}T00:00:00.000Z`).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}
