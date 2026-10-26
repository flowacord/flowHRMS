import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { supabase } from './supabase';
import { onSessionExpired } from './api';
import { authService, settingsService, featureService, workspaceService, WorkspaceItem } from './api-service';

export type UserRole = 'Owner' | 'Admin' | 'Employee' | 'Field Specialist';

export interface UserProfile {
  id: string;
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
  signIn: (email: string, password: string) => Promise<{ ok: boolean; role?: UserRole; error?: string }>;
  signInDemo: (roleType: 'admin' | 'employee') => Promise<{ ok: boolean; role: UserRole }>;
  signUp: (payload: any) => Promise<{ ok: boolean; error?: string; needsSignIn?: boolean }>;
  signOut: () => Promise<void>;
  switchRole: (role: 'admin' | 'employee') => void;
  updateTenantName: (name: string) => void;
  updateUserPhoto: (photoUrl: string) => Promise<void>;
  workspaces: WorkspaceItem[];
  fetchWorkspaces: () => Promise<WorkspaceItem[]>;
  switchWorkspace: (tenantId: string) => Promise<boolean>;
}

const STORAGE_KEY_USER = 'flowhrms_user_profile';
const STORAGE_KEY_TOKEN = 'flowhrms_auth_token';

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

/** Forget whoever was signed in on this phone (this device only). */
async function clearSession() {
  await storage.removeItem(STORAGE_KEY_USER);
  await storage.removeItem(STORAGE_KEY_TOKEN);
  await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Demo profiles for dev UI inspection (no hardcoded credentials)
export const DEMO_ACCOUNTS = {
  admin: {
    id: 'usr-admin-001',
    email: 'admin@flowacord.com',
    name: 'CodeSchool Admin',
    role: 'Owner' as UserRole,
    employeeCode: 'EMP-0001',
    cluster: 'Jaipur Central Cluster',
    tenant: {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'FlowHRMS HQ',
      code: 'hq',
    },
  },
  employee: {
    id: 'usr-field-0428',
    email: 'ramesh.kumar@flowacord.com',
    name: 'Ramesh Kumar',
    role: 'Employee' as UserRole,
    employeeCode: 'EMP-0428',
    cluster: 'Jaipur Central Warehouse',
    tenant: {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'FlowHRMS HQ',
      code: 'hq',
    },
  },
};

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
    if (lower.includes('admin') || lower.includes('owner')) return 'Owner';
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
    await storage.setItem('flowhrms_cached_avatar', photoUrl);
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
      const cachedAvatar = await storage.getItem('flowhrms_cached_avatar');

      // A saved profile is only a session if a token came with it.
      const { data: current } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      const liveToken = current?.session?.access_token || storedToken;
      if (storedUserJson && !liveToken) {
        await clearSession();
        setIsLoading(false);
        return { isAuthenticated: false };
      }

      if (storedUserJson && liveToken) {
        const parsedUser: UserProfile = JSON.parse(storedUserJson);
        if (!parsedUser.photoUrl && cachedAvatar) {
          parsedUser.photoUrl = cachedAvatar;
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

      // 2. Check Supabase session if configured
      const { data } = await supabase.auth.getSession();
      if (data?.session?.user) {
        const supaUser = data.session.user;
        const role: UserRole = normalizeRole(supaUser.user_metadata?.role);
        const userProfile: UserProfile = {
          id: supaUser.id,
          email: supaUser.email || '',
          name: supaUser.user_metadata?.name || supaUser.email?.split('@')[0] || 'User',
          role,
          employeeCode: supaUser.user_metadata?.employeeCode || 'EMP-001',
          cluster: 'Jaipur Central Cluster',
          photoUrl: supaUser.user_metadata?.avatar_url || cachedAvatar || null,
        };
        setUser(userProfile);
        setSessionToken(data.session.access_token);
        await storage.setItem(STORAGE_KEY_USER, JSON.stringify(userProfile));
        await storage.setItem(STORAGE_KEY_TOKEN, data.session.access_token);
        setIsLoading(false);
        return { isAuthenticated: true, role };
      }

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

  // The server refused the session (lib/api.ts): sign this person out here too.
  useEffect(() => {
    onSessionExpired(() => {
      clearSession().catch(() => {});
      setUser(null);
      setSessionToken(null);
    });
    return () => onSessionExpired(null);
  }, []);

  /**
   * 2. Sign In (with Role Resolution)
   */
  const signIn = async (email: string, password: string): Promise<{ ok: boolean; role?: UserRole; error?: string }> => {
    try {
      setIsLoading(true);
      // Never carry the previous person's session into this one.
      await clearSession();

      const res = await authService.signIn(email.trim(), password);
      if (res.ok && res.data && !res.data.session?.accessToken) {
        setIsLoading(false);
        return { ok: false, error: 'Sign-in did not complete. Please try again.' };
      }
      if (res.ok && res.data) {
        const apiUser = res.data.user || {};
        const isOwnerAccount = email.toLowerCase().includes('admin');
        const role = normalizeRole(apiUser.role || (isOwnerAccount ? 'Owner' : 'Employee'));
        const cachedAvatar = await storage.getItem('flowhrms_cached_avatar');
        const userProfile: UserProfile = {
          id: apiUser.id || 'usr-' + Date.now(),
          email: apiUser.email || email,
          name: apiUser.name || (apiUser.displayName || (isOwnerAccount ? 'Admin' : (email.split('@')[0] || 'User'))),
          role,
          employeeCode: apiUser.employeeCode || (role === 'Owner' ? 'EMP-0001' : 'EMP-0428'),
          cluster: res.data.tenant?.cluster || 'Main Cluster',
          photoUrl: apiUser.photoUrl || apiUser.avatarUrl || cachedAvatar || null,
          tenant: res.data.tenant,
        };

        await adoptSession(res.data.session);
        setUser(userProfile);
        setSessionToken(res.data.session.accessToken);
        if (userProfile.photoUrl) {
          await storage.setItem('flowhrms_cached_avatar', userProfile.photoUrl);
        }
        await storage.setItem(STORAGE_KEY_USER, JSON.stringify(userProfile));
        fetchWorkspaces().catch(() => {});
        setIsLoading(false);
        return { ok: true, role };
      }

      setIsLoading(false);
      return { ok: false, error: res.error || 'Invalid credentials' };
    } catch (err: any) {
      setIsLoading(false);
      return { ok: false, error: err?.message || 'Network error during sign in' };
    }
  };

  /**
   * Demo Sign In for instant testing
   */
  const signInDemo = async (roleType: 'admin' | 'employee'): Promise<{ ok: boolean; role: UserRole }> => {
    setIsLoading(true);
    const demoData = roleType === 'admin' ? DEMO_ACCOUNTS.admin : DEMO_ACCOUNTS.employee;
    const cachedAvatar = await storage.getItem('flowhrms_cached_avatar');
    const userProfile: UserProfile = {
      id: demoData.id,
      email: demoData.email,
      name: demoData.name,
      role: demoData.role,
      employeeCode: demoData.employeeCode,
      cluster: demoData.cluster,
      photoUrl: cachedAvatar || null,
      tenant: demoData.tenant,
    };
    setUser(userProfile);
    setSessionToken('demo-token-' + roleType);
    await storage.setItem(STORAGE_KEY_USER, JSON.stringify(userProfile));
    await storage.setItem(STORAGE_KEY_TOKEN, 'demo-token-' + roleType);
    setIsLoading(false);
    return { ok: true, role: userProfile.role };
  };

  /**
   * Sign Up
   */
  const signUp = async (payload: any): Promise<{ ok: boolean; error?: string; needsSignIn?: boolean }> => {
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
          employeeCode: apiUser.employeeCode || "EMP-0001",
          cluster: apiTenant.cluster || "Headquarters",
          tenant: apiTenant,
        };
        // No session back: the company exists, but this person must sign in
        // before anything else (without a token every request would fail).
        if (!(await adoptSession(res.data.session))) {
          setIsLoading(false);
          return { ok: true, needsSignIn: true };
        }
        setUser(userProfile);
        setSessionToken(res.data.session.accessToken);
        await storage.setItem(STORAGE_KEY_USER, JSON.stringify(userProfile));
        setIsLoading(false);
        return { ok: true };
      }
      setIsLoading(false);
      return { ok: false, error: res.error || 'Sign up failed' };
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
      await clearSession();
    } finally {
      setUser(null);
      setSessionToken(null);
    }
  };

  /**
   * Role Switcher (for previewing between Admin Dashboard & Employee Home)
   */
  const switchRole = (role: 'admin' | 'employee') => {
    if (!user) return;
    const newRole: UserRole = role === 'admin' ? 'Owner' : 'Employee';
    const updatedUser: UserProfile = {
      ...user,
      role: newRole,
      name: user.name || (role === 'admin' ? 'Admin' : 'Employee'),
      employeeCode: user.employeeCode || (role === 'admin' ? 'EMP-0001' : 'EMP-0428'),
    };
    setUser(updatedUser);
    storage.setItem(STORAGE_KEY_USER, JSON.stringify(updatedUser));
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
        signInDemo,
        signUp,
        signOut,
        switchRole,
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
