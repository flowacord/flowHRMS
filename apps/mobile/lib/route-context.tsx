import React, { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import * as Location from 'expo-location';
import * as SecureStore from 'expo-secure-store';
import { useAuth } from './auth-context';
import {
  askForMotion,
  fetchRouteStatus,
  motionNeedsExplaining,
  stopRouteSharingAtCheckOut,
  syncRouteTracking,
  turnOnRouteSharing,
  withdrawRouteConsent,
  type RouteState,
} from './route-tracker';

/** Per person and company, so a shared phone never carries one person's "Not now" to another. */
function notNowKey(userId: string, tenantId: string): string {
  return `flowhrms_route_not_now_${userId}_${tenantId}`.replace(/[^A-Za-z0-9._-]/g, '_');
}

interface RouteContextValue {
  state: RouteState;
  /** Whether this person may open Team routes (they look after someone). */
  canViewTeam: boolean;
  /** Enrolled by their company, whatever today's state. */
  enrolled: boolean;
  refresh: () => Promise<RouteState>;
  /** After a successful check-in: start, asking Android for anything missing. No in-app screen. */
  afterCheckIn: () => Promise<void>;
  /** The red pill's "tap to fix": the same, then Settings (or the employee notice) if still missing. */
  fix: () => Promise<void>;
  afterCheckOut: () => Promise<void>;
  /** Whether this person has agreed to share their route (from the server). */
  consented: boolean;
  /** "Stop sharing my route": withdraw the route consent and stop recording. */
  stopSharing: () => Promise<{ ok: boolean; message: string }>;
  /** "Not now" on the old disclosure screen (app/route-consent.tsx, no longer opened by anything). */
  notNow: () => Promise<void>;
}

const RouteContext = createContext<RouteContextValue | null>(null);

/**
 * Keeps the phone's recording in line with the server (ROUTE-TRACKING.md
 * §3): on sign-in, whenever the app comes to the front, and around
 * check-in and check-out. A recording that died is restarted here.
 */
export function RouteTrackingProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated, user } = useAuth();
  const router = useRouter();
  const [state, setState] = useState<RouteState>({ kind: 'off' });
  const [canViewTeam, setCanViewTeam] = useState(false);
  const [enrolled, setEnrolled] = useState(false);
  const [consented, setConsented] = useState(false);
  const running = useRef(false);
  const explainingMotion = useRef(false);
  const storeKey = user?.id && user.tenant?.id ? notNowKey(user.id, user.tenant.id) : null;

  /**
   * People who turned sharing on before steps were recorded: let Android ask
   * for "Physical activity" once, with no in-app explanation first (owner,
   * 4 Dec 2026). Refusing changes nothing else.
   */
  const explainMotion = useCallback(async () => {
    if (explainingMotion.current || AppState.currentState !== 'active') return;
    if (!(await motionNeedsExplaining())) return;
    explainingMotion.current = true;
    await askForMotion(true);
  }, []);

  const refresh = useCallback(async (): Promise<RouteState> => {
    if (Platform.OS === 'web' || !isAuthenticated || running.current) return state;
    running.current = true;
    try {
      const next = await syncRouteTracking();
      setState(next);
      if (next.kind === 'recording') explainMotion().catch(() => undefined);
      const status = next.kind === 'needs' ? next.status : await fetchRouteStatus();
      if (status) {
        setCanViewTeam(status.canViewTeam);
        setEnrolled(status.enrolled);
        setConsented(status.consented);
      }
      return next;
    } finally {
      running.current = false;
    }
  }, [isAuthenticated, state, explainMotion]);

  useEffect(() => {
    if (!isAuthenticated) {
      setState({ kind: 'off' });
      setCanViewTeam(false);
      setEnrolled(false);
      setConsented(false);
      return;
    }
    refresh();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') refresh();
    });
    return () => sub.remove();
    // Only sign-in and sign-out restart this; refresh changes every render.
  }, [isAuthenticated]);

  /**
   * No disclosure screen (owner, 4 Dec 2026): the person agreed to route
   * sharing in the employee notice at sign-in, so check-in never opens an
   * in-app screen about it. A missing permission is asked for straight away
   * with Android's own prompts, then recording starts. Agreement missing
   * (`consent`) is left to the employee notice, which the app asks for again
   * at the next open; nothing is recorded on the person's behalf here.
   */
  const startQuietly = useCallback(async (): Promise<RouteState> => {
    const now = await refresh();
    if (now.kind !== 'needs' || now.need === 'consent') return now;
    if (now.need === 'services') {
      try {
        await Location.enableNetworkProviderAsync();
      } catch {}
    }
    await turnOnRouteSharing();
    return refresh();
  }, [refresh]);

  const afterCheckIn = useCallback(async () => {
    await startQuietly();
  }, [startQuietly]);

  /** The red pill: the same, and Settings when Android won't prompt again. */
  const fix = useCallback(async () => {
    const now = await startQuietly();
    if (now.kind !== 'needs') return;
    if (now.need === 'consent') router.push('/consent' as never);
    else Linking.openSettings();
  }, [startQuietly, router]);

  const notNow = useCallback(async () => {
    if (!storeKey) return;
    try {
      await SecureStore.setItemAsync(storeKey, String(Date.now()));
    } catch {}
  }, [storeKey]);

  const afterCheckOut = useCallback(async () => {
    await stopRouteSharingAtCheckOut();
    setState({ kind: 'off' });
  }, []);

  const stopSharing = useCallback(async () => {
    const res = await withdrawRouteConsent();
    if (res.ok) {
      setConsented(false);
      setState({ kind: 'off' });
      await refresh();
    }
    return res;
  }, [refresh]);

  return (
    <RouteContext.Provider
      value={{ state, canViewTeam, enrolled, refresh, afterCheckIn, fix, afterCheckOut, consented, stopSharing, notNow }}
    >
      {children}
    </RouteContext.Provider>
  );
}

export function useRouteTracking(): RouteContextValue {
  const ctx = useContext(RouteContext);
  if (!ctx) {
    return {
      state: { kind: 'off' },
      canViewTeam: false,
      enrolled: false,
      refresh: async () => ({ kind: 'off' }),
      afterCheckIn: async () => {},
      fix: async () => {},
      afterCheckOut: async () => {},
      consented: false,
      stopSharing: async () => ({ ok: false, message: 'Route sharing is not available here.' }),
      notNow: async () => {},
    };
  }
  return ctx;
}
