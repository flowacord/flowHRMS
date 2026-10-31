import * as SecureStore from "expo-secure-store";
import { createClient } from "@supabase/supabase-js";
import { AppState, Platform } from "react-native";

/**
 * Where the Supabase session (access token, refresh token, user) is kept.
 *
 * SecureStore is only reliable for values up to about 2 KB on Android, and a
 * session is often bigger. Stored as one value it could fail to save without
 * a word — the refresh token was lost, and the person found themselves
 * signed out the next time they opened the app. So the value is split into
 * parts under that size (key.0, key.1, …, with the count in key.n), written
 * parts first and count last, so a half-written session reads as none.
 */
const CHUNK = 1800;

async function setChunked(key: string, value: string): Promise<void> {
  const previous = Number((await SecureStore.getItemAsync(`${key}.n`)) ?? 0);
  const count = Math.max(1, Math.ceil(value.length / CHUNK));
  for (let i = 0; i < count; i++) {
    await SecureStore.setItemAsync(`${key}.${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
  }
  await SecureStore.setItemAsync(`${key}.n`, String(count));
  for (let i = count; i < previous; i++) await SecureStore.deleteItemAsync(`${key}.${i}`);
  // A session saved whole by an older build.
  await SecureStore.deleteItemAsync(key);
}

async function getChunked(key: string): Promise<string | null> {
  const count = Number((await SecureStore.getItemAsync(`${key}.n`)) ?? 0);
  if (!count) return SecureStore.getItemAsync(key); // saved whole by an older build
  let value = "";
  for (let i = 0; i < count; i++) {
    const part = await SecureStore.getItemAsync(`${key}.${i}`);
    if (part === null) return null;
    value += part;
  }
  return value;
}

async function removeChunked(key: string): Promise<void> {
  const count = Number((await SecureStore.getItemAsync(`${key}.n`)) ?? 0);
  for (let i = 0; i < count; i++) await SecureStore.deleteItemAsync(`${key}.${i}`);
  await SecureStore.deleteItemAsync(`${key}.n`);
  await SecureStore.deleteItemAsync(key);
}

const SessionStorage = {
  getItem: (key: string) => {
    if (Platform.OS === "web") {
      return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
    }
    return getChunked(key);
  },
  setItem: (key: string, value: string) => {
    if (Platform.OS === "web") {
      if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
      return;
    }
    return setChunked(key, value);
  },
  removeItem: (key: string) => {
    if (Platform.OS === "web") {
      if (typeof localStorage !== "undefined") localStorage.removeItem(key);
      return;
    }
    return removeChunked(key);
  },
};

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? "";
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "";

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: SessionStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

/**
 * Keep the session fresh while the app is open. Supabase only starts its
 * refresh timer by itself in a browser; in the app it runs while the app is
 * in the foreground and stops in the background, and on coming back it
 * refreshes straight away if the access token expired meanwhile. The
 * refresh token keeps the person signed in until they sign out or it is
 * revoked.
 */
if (Platform.OS !== "web") {
  if (AppState.currentState === "active") supabase.auth.startAutoRefresh();
  AppState.addEventListener("change", (state) => {
    if (state === "active") supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });
}
