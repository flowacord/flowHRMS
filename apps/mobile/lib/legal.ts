import * as WebBrowser from 'expo-web-browser';

/**
 * The public FlowHRMS pages the app links to. Always the live site, whatever
 * API the build talks to: these are the pages Google Play and the policies
 * point people at, and a dev server's copy may be out of date.
 */
export const FLOWHRMS_SITE = 'https://hrms.flowacord.com';

export const LEGAL_URLS = {
  privacyPolicy: `${FLOWHRMS_SITE}/privacy-policy`,
  deleteAccount: `${FLOWHRMS_SITE}/delete-account`,
  dataSafety: `${FLOWHRMS_SITE}/data-safety`,
  terms: `${FLOWHRMS_SITE}/terms`,
  /** Where a password-reset email link lands (Supabase redirect allow-list). */
  passwordReset: `${FLOWHRMS_SITE}/reset`,
} as const;

/** Opens a FlowHRMS web page in an in-app browser tab. */
export function openWebPage(url: string) {
  return WebBrowser.openBrowserAsync(url);
}
