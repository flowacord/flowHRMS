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
 * Who the server thinks we are comes ONLY from the Bearer token sent here.
 * The sign-in route also sets a cookie, which the phone keeps and replays;
 * without a token the server would fall back to it and answer as whoever
 * signed in on this phone last, whatever account the app shows. So a request
 * that needs a session and has none is never sent.
 */
const STORAGE_KEY_TOKEN = "flowhrms_auth_token";
const NO_SESSION_ENDPOINTS = [
  "/auth/sign-in",
  "/auth/sign-up",
  "/auth/sign-up/notices",
  "/auth/forgot-password",
  "/auth/reset-with-code",
];

async function storedToken(): Promise<string | null> {
  try {
    if (Platform.OS === "web") {
      return typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY_TOKEN) : null;
    }
    return await SecureStore.getItemAsync(STORAGE_KEY_TOKEN);
  } catch {
    return null;
  }
}

/** The app's own session: the refreshing Supabase one, else the token sign-in gave us. */
async function sessionToken(): Promise<string | null> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) return session.access_token;
  } catch {}
  return storedToken();
}

/**
 * Is anyone signed in on this phone? (Route tracking asks before keeping a
 * single fix: it never records for nobody — lib/route-tracker.ts.)
 */
export async function hasSession(): Promise<boolean> {
  return Boolean(await sessionToken());
}

/**
 * A new access token from the refresh token, shared by every request that
 * hits a 401 at the same moment so the refresh token is used once.
 */
let refreshing: Promise<string | null> | null = null;
function refreshedToken(): Promise<string | null> {
  refreshing ??= supabase.auth
    .refreshSession()
    .then(({ data }) => data.session?.access_token ?? null)
    .catch(() => null)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** Set by the auth context: forget the signed-in person and go to sign-in. */
let sessionExpiredHandler: (() => void) | null = null;
export function onSessionExpired(handler: (() => void) | null) {
  sessionExpiredHandler = handler;
}

let lastExpiredRedirect = 0;
function routeSignedOut() {
  if (Date.now() - lastExpiredRedirect < 3000) return;
  lastExpiredRedirect = Date.now();
  // Forgetting the person is enough: the sign-in guard in app/_layout.tsx
  // then sends them to /login. Navigating here too made two screen swaps at
  // once, which left Android on a blank white screen.
  sessionExpiredHandler?.();
}

/**
 * Refusals the server makes for the whole account rather than one screen
 * (apps/web/src/lib/auth/api-auth.ts). Every call gets them until they're
 * dealt with, so they're routed once here instead of each screen showing
 * nothing: outstanding DPDP consent → the consent screen; a paused company →
 * the subscription screen. Throttled so a screenful of calls navigates once.
 */
let lastGateRedirect = 0;

/**
 * True while the consent screen is open (app/consent.tsx sets it). Calls
 * still running behind it — the route tracker, a screen refreshing — keep
 * getting CONSENT_REQUIRED until the person agrees; without this, each one
 * opened ANOTHER consent screen on top, blank, every few seconds, so the
 * boxes someone had ticked seemed to vanish and "I agree" never stuck.
 */
let consentScreenOpen = false;
export function setConsentScreenOpen(open: boolean) {
  consentScreenOpen = open;
  // Calls that were already on their way when consent was recorded still
  // come back CONSENT_REQUIRED: don't send the person straight back.
  if (!open) lastGateRedirect = Date.now();
}

function routeAccountGate(code: string | undefined) {
  const target = code === "CONSENT_REQUIRED" ? "/consent" : code === "WORKSPACE_PAUSED" ? "/subscription" : null;
  if (!target || Date.now() - lastGateRedirect < 3000) return;
  if (target === "/consent" && consentScreenOpen) return;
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
): Promise<{
  data: T | null;
  error: string | null;
  status?: number;
  code?: string;
  /** On a 400, the server's per-field messages (field → first message), when it sent them. */
  fieldErrors?: Record<string, string>;
}> {
  const apiBase = getApiBaseUrl();
  const path = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const needsSession = !NO_SESSION_ENDPOINTS.includes(path.split("?")[0]);
  try {
    const token = await sessionToken();
    if (needsSession && !token) {
      routeSignedOut();
      return { data: null, error: "Please sign in again.", status: 401, code: "SESSION_MISSING" };
    }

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

    const send = () => fetch(url, { ...options, cache: "no-store", headers });
    let response = await send();

    // An expired access token is not a signed-out person: refresh the session
    // once with the refresh token and send the request again. Only when that
    // fails too (refresh token revoked or expired) is the person signed out.
    if (response.status === 401 && needsSession) {
      const fresh = await refreshedToken();
      if (fresh && fresh !== token) {
        headers["Authorization"] = `Bearer ${fresh}`;
        response = await send();
      }
    }

    console.log(`📱 [Mobile App] Status: ${response.status} from ${url}`);

    const json = await response.json().catch(() => null);

    if (!response.ok) {
      console.warn(`📱 [Mobile App] Error from ${url}:`, json || response.statusText);
      const code = typeof json?.code === "string" ? json.code : undefined;
      if (response.status === 403) routeAccountGate(code);
      // The session is gone or no longer valid: sign in again rather than
      // leave every screen failing (sign-in's own wrong-password 401 aside).
      if (response.status === 401 && needsSession) routeSignedOut();
      const fieldErrors =
        json?.fieldErrors && typeof json.fieldErrors === "object" && !Array.isArray(json.fieldErrors)
          ? (Object.fromEntries(
              Object.entries(json.fieldErrors).filter(([, v]) => typeof v === "string"),
            ) as Record<string, string>)
          : undefined;
      return {
        data: null,
        error: json?.error || `Request failed with status ${response.status} from ${url}`,
        status: response.status,
        code,
        fieldErrors,
      };
    }

    return { data: json as T, error: null, status: response.status };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Network error";
    console.error(`📱 [Mobile App] Connection failed to ${apiBase}:`, message);
    return { data: null, error: `Connection failed to ${apiBase} (${message})` };
  }
}
