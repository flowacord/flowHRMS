import { Platform } from "react-native";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { router } from "expo-router";
import { supabase } from "./supabase";

function getApiBaseUrl(): string {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    // When testing in browser on developer PC, localhost avoids CORS & loopback IP failures
    if (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") {
      return "http://localhost:3000/api/v1";
    }
  }

  // In local Expo Go / Metro development on a physical device or emulator,
  // automatically target the local Next.js dev server on the host machine port 3000
  if (__DEV__) {
    const hostUri = Constants.expoConfig?.hostUri || (Constants as any).manifest2?.extra?.expoGo?.debuggerHost;
    if (hostUri) {
      const hostIp = hostUri.split(":")[0];
      if (hostIp && hostIp !== "localhost" && hostIp !== "127.0.0.1") {
        return `http://${hostIp}:3000/api/v1`;
      }
    }
  }

  return process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000/api/v1";
}

interface RequestOptions extends RequestInit {
  params?: Record<string, string | number | boolean | undefined>;
}

/**
 * Refusals the server makes for the whole account rather than one screen
 * (apps/web/src/lib/auth/api-auth.ts). Every call gets them until they're
 * dealt with, so they're routed once here instead of each screen showing
 * nothing: outstanding DPDP consent → the consent screen; a paused company →
 * the subscription screen. Throttled so a screenful of calls navigates once.
 */
let lastGateRedirect = 0;
function routeAccountGate(code: string | undefined) {
  const target = code === "CONSENT_REQUIRED" ? "/consent" : code === "WORKSPACE_PAUSED" ? "/subscription" : null;
  if (!target || Date.now() - lastGateRedirect < 3000) return;
  lastGateRedirect = Date.now();
  try {
    router.push(target as never);
  } catch {
    // Navigation not ready (e.g. during start-up): the next call retries.
  }
}

export async function apiClient<T = unknown>(
  endpoint: string,
  options: RequestOptions = {}
): Promise<{ data: T | null; error: string | null; status?: number; code?: string }> {
  const apiBase = getApiBaseUrl();
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;

    let url = `${apiBase}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;

    if (options.params) {
      const searchParams = new URLSearchParams();
      Object.entries(options.params).forEach(([key, value]) => {
        if (value !== undefined) {
          searchParams.append(key, String(value));
        }
      });
      const qs = searchParams.toString();
      if (qs) {
        url += `${url.includes("?") ? "&" : "?"}${qs}`;
      }
    }

    console.log(`\n📱 [Mobile App] Fetching: ${url}`);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string>),
    };

    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    // Attach stored user profile context if available
    try {
      const profileStr =
        Platform.OS === "web"
          ? typeof localStorage !== "undefined"
            ? localStorage.getItem("flowhrms_user_profile")
            : null
          : await SecureStore.getItemAsync("flowhrms_user_profile").catch(() => null);

      if (profileStr) {
        const profile = JSON.parse(profileStr);
        if (profile.email) headers["x-user-email"] = profile.email;
        if (profile.id) headers["x-user-id"] = profile.id;
        if (profile.tenant?.id) headers["x-tenant-id"] = profile.tenant.id;
      }
    } catch {}

    const response = await fetch(url, {
      ...options,
      cache: "no-store",
      headers,
    });

    console.log(`📱 [Mobile App] Status: ${response.status} from ${url}`);

    const json = await response.json().catch(() => null);

    if (!response.ok) {
      console.warn(`📱 [Mobile App] Error from ${url}:`, json || response.statusText);
      const code = typeof json?.code === "string" ? json.code : undefined;
      if (response.status === 403) routeAccountGate(code);
      return {
        data: null,
        error: json?.error || `Request failed with status ${response.status} from ${url}`,
        status: response.status,
        code,
      };
    }

    return { data: json as T, error: null, status: response.status };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Network error";
    console.error(`📱 [Mobile App] Connection failed to ${apiBase}:`, message);
    return { data: null, error: `Connection failed to ${apiBase} (${message})` };
  }
}
