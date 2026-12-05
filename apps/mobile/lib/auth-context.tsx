import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { supabase } from './supabase';
import { onSessionExpired } from './api';
import { unregisterPush } from './push';
import { stopRouteSharingOnSignOut } from './route-tracker';
import { authService, settingsService, featureService, workspaceService, WorkspaceItem } from './api-service';

export type UserRole = 'Owner' | 'Admin' | 'Employee' | 'Field Specialist';

export interface UserProfile {
  /** The FlowHRMS user id (users.id). */
  id: string;
  /** The Supabase auth id (users.authUserId) — what the session's user id is. */
  authUserId?: string;
  email: string;
  name: string;
  role: UserRole;
  employeeCode?: string;
  cluster?: string;
  photoUrl?: string | null;
  tenant?: {
    id: string;
    name: string;
    code: string;
    cluster?: string;
  };
}

interface AuthContextType {
  user: UserProfile | null;
  sessionToken: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isEmployee: boolean;
  checkAuthSession: () => Promise<{ isAuthenticated: boolean; role?: UserRole }>;
  signIn: (identifier: string, password: string) => Promise<{ ok: boolean; role?: UserRole; error?: string; fieldErrors?: Record<string, string> }>;
  signUp: (payload: any) => Promise<{ ok: boolean; error?: string; code?: string; needsSignIn?: boolean; fieldErrors?: Record<string, string> }>;
  signOut: () => Promise<void>;
  updateTenantName: (name: string) => void;
  updateUserPhoto: (photoUrl: string) => Promise<void>;
  workspaces: WorkspaceItem[];
  fetchWorkspaces: () => Promise<WorkspaceItem[]>;
  switchWorkspace: (tenantId: string) => Promise<boolean>;
}

const STORAGE_KEY_USER = 'flowhrms_user_profile';
const STORAGE_KEY_TOKEN = 'flowhrms_auth_token';
/**
 * Keys older builds wrote for the whole phone rather than for one person —
 * the last profile photo (which the next person to sign in then saw) and
 * task proof links. Nothing writes them now; they are deleted on every
 * sign-in and sign-out so an updated phone is clean too.
 */
const LEGACY_DEVICE_KEYS = ['flowhrms_cached_avatar', 'flowhrms_cached_proof_urls'];

// Cross-platform storage helper
const storage = {
  async getItem(key: string): Promise<string | null> {
    if (Platform.OS === 'web') {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    }
    try {
      return await SecureStore.getItemAsync(key);
    } catch {
      return null;
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    if (Platform.OS === 'web') {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
      return;
    }
    try {
      await SecureStore.setItemAsync(key, value);
    } catch {}
  },
  async removeItem(key: string): Promise<void> {
    if (Platform.OS === 'web') {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
      return;
    }
    try {
      await SecureStore.deleteItemAsync(key);
    } catch {}
  },
};

/**
 * Make the server's session this app's session: the Supabase client keeps
 * and refreshes it, and lib/api.ts sends it as the Bearer token. The access
 * token is also stored as a fallback for when the client can't take it.
 */
async function adoptSession(session?: { accessToken?: string | null; refreshToken?: string | null }) {
  const accessToken = session?.accessToken;
  if (!accessToken) return false;
  await storage.setItem(STORAGE_KEY_TOKEN, accessToken);
  if (session?.refreshToken) {
    await supabase.auth
      .setSession({ access_token: accessToken, refresh_token: session.refreshToken })
      .catch(() => null);
  }
  return true;
}

/** The Supabase auth id of the session this app holds (users.authUserId), if any. */
async function sessionAuthUserId(): Promise<string | undefined> {
  const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  return data.session?.user?.id ?? undefined;
}

/** True when a JWT access token's expiry has passed. Unreadable tokens count as live. */
function tokenExpired(token: string): boolean {
  try {
    const part = token.split('.')[1] ?? '';
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const { exp } = JSON.parse(globalThis.atob(base64)) as { exp?: number };
    return typeof exp === 'number' && exp * 1000 <= Date.now();
  } catch {
    return false;
  }
}

/**
 * Forget whoever was signed in on this phone (this device only): their
 * profile and photo, token and Supabase session. Everything personal the
 * app keeps lives in the profile record, so nothing of theirs is left for
 * the next person.
 */
async function clearSession() {
  await storage.removeItem(STORAGE_KEY_USER);
  await storage.removeItem(STORAGE_KEY_TOKEN);
  for (const key of LEGACY_DEVICE_KEYS) await storage.removeItem(key);
  await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);


export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(() => {
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      try {
        const stored = localStorage.getItem(STORAGE_KEY_USER);
        if (stored) {
          const parsed = JSON.parse(stored);
          return parsed;
        }
      } catch {}
    }
    return null;
  });
  const [sessionToken, setSessionToken] = useState<string | null>(() => {
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      return localStorage.getItem(STORAGE_KEY_TOKEN);
    }
    return null;
  });
  const [isLoading, setIsLoading] = useState<boolean>(() => {
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      return !localStorage.getItem(STORAGE_KEY_USER);
    }
    return true;
  });

  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>([]);

  const normalizeRole = (roleStr?: string): UserRole => {
    if (!roleStr) return 'Employee';
    const lower = roleStr.toLowerCase();
    // The server's role keys: OWNER is the company owner; ADMIN and
    // SUPER_ADMIN run it for them. Both get the admin screens (isAdmin),
    // but only the owner is told they own the company.
    if (lower === 'owner') return 'Owner';
    if (lower.includes('admin')) return 'Admin';
    return 'Employee';
  };

  const fetchWorkspaces = useCallback(async (): Promise<WorkspaceItem[]> => {
    try {
      const list = await workspaceService.listWorkspaces();
      if (Array.isArray(list)) {
        setWorkspaces(list);
        return list;
      }
      return [];
    } catch {
      return [];
    }
  }, []);

  const switchWorkspace = useCallback(async (tenantId: string): Promise<boolean> => {
    if (!tenantId) return false;
    try {
      let currentList = workspaces;
      if (currentList.length === 0) {
        currentList = await workspaceService.listWorkspaces();
        setWorkspaces(currentList);
      }
      const target = currentList.find((w) => w.id === tenantId);
      if (!target) return false;

      const newRole: UserRole = normalizeRole(target.role.key);
      setUser((prev) => {
        if (!prev) return prev;
        const updated: UserProfile = {
          ...prev,
          role: newRole,
          tenant: {
            id: target.id,
            name: target.name,
            code: target.slug,
          },
        };
        storage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
        return updated;
      });

      setWorkspaces((prev) =>
        prev.map((w) => ({
          ...w,
          isActive: w.id === tenantId,
        }))
      );

      return true;
    } catch {
      return false;
    }
  }, [workspaces]);

  const updateUserPhoto = useCallback(async (photoUrl: string) => {
    if (!photoUrl) return;
    setUser((prev) => {
      if (!prev) return prev;
      const updated: UserProfile = { ...prev, photoUrl };
      storage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
      return updated;
    });
  }, []);

  /**
   * 1. Splash Screen Token & Session Restoration
   * Restores stored user credentials / token without hardcoding role.
   */
  const checkAuthSession = useCallback(async (): Promise<{ isAuthenticated: boolean; role?: UserRole }> => {
    try {
      setIsLoading(true);

      // 1. Check local persistent store
      const storedUserJson = await storage.getItem(STORAGE_KEY_USER);
      const storedToken = await storage.getItem(STORAGE_KEY_TOKEN);

      // A saved profile is only a session if a token came with it. Supabase
      // restores its session from storage here and, if the access token has
      // expired, renews it with the refresh token — so someone who closed the
      // app stays signed in until they sign out or the session is revoked.
      const { data: current } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      const liveSession = current?.session ?? null;
      const liveToken = liveSession?.access_token || storedToken;
      // Without a Supabase session there is no refresh token, so an expired
      // saved access token can never be renewed: sign in again now rather
      // than open the app and fail on the first request.
      if (storedUserJson && (!liveToken || (!liveSession && tokenExpired(liveToken)))) {
        await clearSession();
        setIsLoading(false);
        return { isAuthenticated: false };
      }

      if (storedUserJson && liveToken) {
        const parsedUser: UserProfile = JSON.parse(storedUserJson);
        // A profile saved for someone other than the live session's person
        // is never shown: start again from sign-in. The session carries the
        // Supabase auth id, which the profile keeps as authUserId (its own
        // id is the FlowHRMS user id, a different value).
        const sessionUserId = liveSession?.user?.id;
        if (sessionUserId && parsedUser.authUserId && sessionUserId !== parsedUser.authUserId) {
          await clearSession();
          setIsLoading(false);
          return { isAuthenticated: false };
        }
        if (sessionUserId && !parsedUser.authUserId) {
          // Saved by a build that did not record it: it came from this app's
          // own sign-in, so take the session's id from now on.
          parsedUser.authUserId = sessionUserId;
          await storage.setItem(STORAGE_KEY_USER, JSON.stringify(parsedUser));
        }
        setUser(parsedUser);
        setSessionToken(liveToken);
        setIsLoading(false);

        // Fetch live account profile in background to sync photoUrl & tenant details
        featureService.getAccount().then((acc) => {
          if (acc?.photoUrl) {
            updateUserPhoto(acc.photoUrl);
          }
        }).catch(() => {});

        // Fetch live tenant details in background to ensure up-to-date company name
        settingsService.getCompanySettings().then((settings) => {
          if (settings?.brandName) {
            updateTenantName(settings.brandName);
          }
        }).catch(() => {});

        // Fetch workspaces in background to populate available companies
        fetchWorkspaces().catch(() => {});

        return { isAuthenticated: true, role: parsedUser.role };
      }

      // A Supabase session with no saved profile is not enough: its
      // user_metadata (role, name) can be edited by the user, so it never
      // decides who someone is or what they may see. Sign in again and the
      // server says.
      if (current?.session) await clearSession();

      setIsLoading(false);
      return { isAuthenticated: false };
    } catch (err) {
      console.warn('Session restoration failed:', err);
      setIsLoading(false);
      return { isAuthenticated: false };
    }
  }, [updateUserPhoto]);

  // Run initial session check on mount
  useEffect(() => {
    checkAuthSession();
  }, [checkAuthSession]);

  // Supabase renews the access token in the background (lib/supabase.ts):
  // keep the stored fallback token and this context's copy current with it.
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'TOKEN_REFRESHED' && session?.access_token) {
        storage.setItem(STORAGE_KEY_TOKEN, session.access_token).catch(() => {});
        setSessionToken(session.access_token);
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  // The server refused the session (lib/api.ts): sign this person out here too.
  useEffect(() => {
    onSessionExpired(() => {
      // No session to send as: stop recording and forget what's queued.
      stopRouteSharingOnSignOut(false).catch(() => {});
      clearSession().catch(() => {});
      setUser(null);
      setSessionToken(null);
    });
    return () => onSessionExpired(null);
  }, []);

  /**
   * 2. Sign In (with Role Resolution)
   */
  const signIn = async (identifier: string, password: string): Promise<{ ok: boolean; role?: UserRole; error?: string; fieldErrors?: Record<string, string> }> => {
    try {
      setIsLoading(true);
      // Never carry the previous person's session into this one.
      await clearSession();

      const res = await authService.signIn(identifier.trim(), password);
      // What was typed stands in for the email only when it is one: a mobile
      // number must never be kept on the phone or sent in a header.
      const email = identifier.includes('@') ? identifier.trim() : '';
      if (res.ok && res.data && !res.data.session?.accessToken) {
        setIsLoading(false);
        return { ok: false, error: 'Sign-in did not complete. Please try again.' };
      }
      if (res.ok && res.data) {
        const apiUser = res.data.user || {};
        if (!apiUser.id) {
          await clearSession();
          setIsLoading(false);
          return { ok: false, error: 'Sign-in did not complete. Please try again.' };
        }
        // The role comes from the server only; without one, the least access.
        const role = normalizeRole(apiUser.role || 'Employee');
        const userProfile: UserProfile = {
          id: apiUser.id,
          email: apiUser.email || email,
          name: apiUser.name || apiUser.displayName || email.split('@')[0] || '',
          role,
          employeeCode: apiUser.employeeCode || undefined,
          cluster: res.data.tenant?.cluster || undefined,
          // This person's own photo, or none — never one left on the phone.
          photoUrl: apiUser.photoUrl || apiUser.avatarUrl || null,
          tenant: res.data.tenant,
        };

        await adoptSession(res.data.session);
        userProfile.authUserId = await sessionAuthUserId();
        setUser(userProfile);
        setSessionToken(res.data.session.accessToken);
        await storage.setItem(STORAGE_KEY_USER, JSON.stringify(userProfile));
        fetchWorkspaces().catch(() => {});
        setIsLoading(false);
        return { ok: true, role };
      }

      setIsLoading(false);
      return { ok: false, error: res.error || 'Invalid credentials', fieldErrors: res.fieldErrors };
    } catch (err: any) {
      setIsLoading(false);
      return { ok: false, error: err?.message || 'Network error during sign in' };
    }
  };

  /**
   * Sign Up
   */
  const signUp = async (payload: any): Promise<{ ok: boolean; error?: string; code?: string; needsSignIn?: boolean; fieldErrors?: Record<string, string> }> => {
    try {
      setIsLoading(true);
      // The new company's owner is a new person: start from a clean phone.
      await clearSession();
      setUser(null);
      setSessionToken(null);
      const res = await authService.signUp(payload);
      if (res.ok && res.data) {
        const apiUser = res.data.user || {};
        const apiTenant = res.data.tenant;
        const role: UserRole = normalizeRole(apiUser.role || 'Owner');
        if (!apiTenant || !apiTenant.id) {
          setIsLoading(false);
          return { ok: false, error: "Failed to provision workspace details from server." };
        }

        const userProfile: UserProfile = {
          id: apiUser.id,
          email: apiUser.email || payload.email,
          name: apiUser.name || payload.fullName,
          role,
          employeeCode: apiUser.employeeCode || undefined,
          cluster: apiTenant.cluster || undefined,
          tenant: apiTenant,
        };
        // No session back: the company exists, but this person must sign in
        // before anything else (without a token every request would fail).
        if (!(await adoptSession(res.data.session))) {
          setIsLoading(false);
          return { ok: true, needsSignIn: true };
        }
        userProfile.authUserId = await sessionAuthUserId();
        setUser(userProfile);
        setSessionToken(res.data.session.accessToken);
        await storage.setItem(STORAGE_KEY_USER, JSON.stringify(userProfile));
        setIsLoading(false);
        return { ok: true };
      }
      setIsLoading(false);
      return { ok: false, error: res.error || 'Sign up failed', code: res.code, fieldErrors: res.fieldErrors };
    } catch (err: any) {
      setIsLoading(false);
      return { ok: false, error: err?.message || 'Network error during sign up' };
    }
  };

  /**
   * Sign Out
   */
  const signOut = async (): Promise<void> => {
    try {
      // While the session still works: route tracking stops (what's waiting
      // is sent, the rest forgotten), and this phone stops buzzing for them.
      await stopRouteSharingOnSignOut().catch(() => {});
      await unregisterPush();
      await clearSession();
    } finally {
      setUser(null);
      setSessionToken(null);
    }
  };

  const updateTenantName = (name: string) => {
    if (!name || !name.trim()) return;
    setUser((prev) => {
      if (!prev || !prev.tenant) return prev;
      const updated: UserProfile = {
        ...prev,
        tenant: {
          ...prev.tenant,
          name: name.trim(),
        },
      };
      storage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
      return updated;
    });
  };

  const isAdmin = user?.role === 'Owner' || user?.role === 'Admin';
  const isEmployee = !isAdmin;

  return (
    <AuthContext.Provider
      value={{
        user,
        sessionToken,
        isLoading,
        isAuthenticated: !!user,
        isAdmin,
        isEmployee,
        checkAuthSession,
        signIn,
        signUp,
        signOut,
        updateTenantName,
        updateUserPhoto,
        workspaces,
        fetchWorkspaces,
        switchWorkspace,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
