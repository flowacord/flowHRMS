import React, { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { useAuth } from './auth-context';
import {
  askForMotion,
  fetchRouteStatus,
  motionNeedsExplaining,
  stopRouteSharingAtCheckOut,
  syncRouteTracking,
  withdrawRouteConsent,
  type RouteState,
} from './route-tracker';

/**
 * "Not now" on the disclosure (D10): check-in doesn't open it again for
 * this long. The red pill and "Turn on route sharing" (Privacy & consent,
 * My route) still let the person turn it on at any time.
 */
const NOT_NOW_FOR_MS = 14 * 24 * 60 * 60_000;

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
  /** After a successful check-in: start, or show the disclosure if needed. */
  afterCheckIn: () => Promise<void>;
  afterCheckOut: () => Promise<void>;
  /** Whether this person has agreed to share their route (from the server). */
  consented: boolean;
  /** "Stop sharing my route": withdraw the route consent and stop recording. */
  stopSharing: () => Promise<{ ok: boolean; message: string }>;
  /** "Not now" on the disclosure: check-in won't open it again for a while (NOT_NOW_FOR_MS). */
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
   * People who turned sharing on before steps were recorded: explain
   * "Physical activity" in the app first, then let Android ask (D7). Once,
   * whichever they choose; refusing changes nothing else.
   */
  const explainMotion = useCallback(async () => {
    if (explainingMotion.current || AppState.currentState !== 'active') return;
    if (!(await motionNeedsExplaining())) return;
    explainingMotion.current = true;
    Alert.alert(
      'Follow your route where GPS is weak?',
      'While route sharing is on — only from check-in to check-out — FlowHRMS can also count your steps, note which way the phone faces, and tell walking from driving. This fills gaps where GPS can’t reach, like indoors. It’s optional: your route is recorded either way. Android will ask you to allow “Physical activity” next.',
      [
        { text: 'Not now', style: 'cancel', onPress: () => askForMotion(false) },
        { text: 'Continue', onPress: () => askForMotion(true) },
      ],
      { cancelable: true, onDismiss: () => askForMotion(false) },
    );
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

  const afterCheckIn = useCallback(async () => {
    const next = await refresh();
    if (next.kind !== 'needs') return;
    // After "Not now", the red pill says it instead, until NOT_NOW_FOR_MS passes.
    if (storeKey) {
      try {
        const at = Number(await SecureStore.getItemAsync(storeKey));
        if (at && Date.now() - at < NOT_NOW_FOR_MS) return;
      } catch {}
    }
    router.push('/route-consent' as never);
  }, [refresh, router, storeKey]);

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
      value={{ state, canViewTeam, enrolled, refresh, afterCheckIn, afterCheckOut, consented, stopSharing, notNow }}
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
      afterCheckOut: async () => {},
      consented: false,
      stopSharing: async () => ({ ok: false, message: 'Route sharing is not available here.' }),
      notNow: async () => {},
    };
  }
  return ctx;
}
