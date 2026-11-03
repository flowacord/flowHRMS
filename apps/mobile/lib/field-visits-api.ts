import * as Location from 'expo-location';
import { apiClient } from './api';

/** The shapes /api/v1/field-visits answers with (apps/web/src/lib/field-visits/service.ts). */

export type FieldPhase = 'NOT_CHECKED_IN' | 'AT_OFFICE' | 'OUT' | 'AT_PLACE';
export type TripApproval = 'NOT_NEEDED' | 'PENDING' | 'APPROVED' | 'DECLINED';

export interface FieldPlace {
  id: string;
  name: string;
  address: string | null;
  lat: number;
  lng: number;
}

export interface FieldHome {
  tenantId: string;
  timezone: string;
  phase: FieldPhase;
  word: { singular: string; plural: string };
  photo: 'OFF' | 'OPTIONAL' | 'REQUIRED';
  purposes: Array<{ key: string; name: string }>;
  locationAllowed: boolean;
  trip: {
    id: string;
    startedAt: string;
    approval: TripApproval;
    approvalReason: string | null;
    lastPlaceName: string | null;
  } | null;
  visit: {
    id: string;
    placeName: string;
    purposeName: string | null;
    arrivedAt: string;
    note: string | null;
  } | null;
  places: FieldPlace[];
  today: { trips: number; visits: number; metres: number; estimated: boolean };
}

export interface SentUpdate {
  at: string;
  text: string;
  placeName: string | null;
}

export interface Coords {
  lat: number;
  lng: number;
  accuracyM: number | null;
}

export type PlaceChoice =
  | { kind: 'saved'; placeId: string }
  | { kind: 'new'; name: string }
  | { kind: 'once'; name: string };

export type Tap =
  | { tap: 'GOING_OUT'; coords: Coords | null }
  | {
      tap: 'ARRIVE';
      coords: Coords | null;
      place: PlaceChoice;
      purposeKey?: string;
      note?: string;
      photoPath?: string;
    }
  | { tap: 'LEAVE'; coords: Coords | null; note?: string }
  | { tap: 'BACK'; coords: Coords | null };

/** Same rules as the server's (lib/field-visits/state.ts). */
export const UPDATE_MAX = 280;
export const NOTE_MAX = 500;
export const PLACE_NAME_MAX = 80;

type Done = { ok: true; message: string; detail?: string } | { ok: false; error: string };

async function send(path: string, body: unknown, fallback: string): Promise<Done> {
  const res = await apiClient<{ ok: boolean; message?: string; detail?: string; error?: string }>(path, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (res.data?.ok) return { ok: true, message: res.data.message ?? 'Done.', detail: res.data.detail };
  return { ok: false, error: res.data?.error ?? res.error ?? fallback };
}

export const fieldVisitsApi = {
  async load() {
    const res = await apiClient<{
      ok: boolean;
      data?: { home: FieldHome | null; updates: SentUpdate[] };
      error?: string;
    }>('/field-visits');
    return res.data?.ok && res.data.data
      ? { ok: true as const, home: res.data.data.home, updates: res.data.data.updates }
      : { ok: false as const, error: res.data?.error ?? res.error ?? "Couldn't load field visits." };
  },

  tap(tap: Tap) {
    return send('/field-visits/taps', tap, "That tap didn't go through. Try again.");
  },

  sendUpdate(text: string) {
    return send('/field-visits/updates', { text }, "Your update didn't go through. Try again.");
  },

  shareLocation(granted: boolean) {
    return send('/field-visits/location-consent', { granted }, "Couldn't save your choice.");
  },
};

/**
 * Where the phone is at the moment of a tap — only when the person agreed
 * to location at visit taps, and never in between. A slow fix falls back
 * to the phone's last known one if it's recent; no fix at all is fine, the
 * tap is recorded without it.
 */
export async function tapCoords(allowed: boolean): Promise<Coords | null> {
  if (!allowed) return null;
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') return null;
    const fix = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000)),
    ]);
    const loc = fix ?? (await Location.getLastKnownPositionAsync({ maxAge: 2 * 60_000 }));
    return loc
      ? { lat: loc.coords.latitude, lng: loc.coords.longitude, accuracyM: loc.coords.accuracy ?? null }
      : null;
  } catch {
    return null;
  }
}

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Straight-line metres, for "nearest first" in the place list. */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function formatDistance(metres: number): string {
  if (metres < 1000) return `${Math.max(0, Math.round(metres / 10) * 10)} m`;
  return `${(metres / 1000).toFixed(1)} km`;
}

/** "42 min", "1 h 23 min", "2 h". */
export function formatStay(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** "a site", "an office". */
export function withArticle(word: string): string {
  return `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
}
