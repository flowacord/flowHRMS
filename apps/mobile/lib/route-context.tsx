import React, { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from './auth-context';
import { fetchRouteStatus, stopRouteSharingAtCheckOut, syncRouteTracking, type RouteState } from './route-tracker';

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
}

const RouteContext = createContext<RouteContextValue | null>(null);

/**
 * Keeps the phone's recording in line with the server (ROUTE-TRACKING.md
 * §3): on sign-in, whenever the app comes to the front, and around
 * check-in and check-out. A recording that died is restarted here.
 */
export function RouteTrackingProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth();
  const router = useRouter();
  const [state, setState] = useState<RouteState>({ kind: 'off' });
  const [canViewTeam, setCanViewTeam] = useState(false);
  const [enrolled, setEnrolled] = useState(false);
  const running = useRef(false);

  const refresh = useCallback(async (): Promise<RouteState> => {
    if (Platform.OS === 'web' || !isAuthenticated || running.current) return state;
    running.current = true;
    try {
      const next = await syncRouteTracking();
      setState(next);
      const status = next.kind === 'needs' ? next.status : await fetchRouteStatus();
      if (status) {
        setCanViewTeam(status.canViewTeam);
        setEnrolled(status.enrolled);
      }
      return next;
    } finally {
      running.current = false;
    }
  }, [isAuthenticated, state]);

  useEffect(() => {
    if (!isAuthenticated) {
      setState({ kind: 'off' });
      setCanViewTeam(false);
      setEnrolled(false);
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
    if (next.kind === 'needs') router.push('/route-consent' as never);
  }, [refresh, router]);

  const afterCheckOut = useCallback(async () => {
    await stopRouteSharingAtCheckOut();
    setState({ kind: 'off' });
  }, []);

  return (
    <RouteContext.Provider value={{ state, canViewTeam, enrolled, refresh, afterCheckIn, afterCheckOut }}>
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
    };
  }
  return ctx;
}
