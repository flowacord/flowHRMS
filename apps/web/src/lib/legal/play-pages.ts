/**
 * Shared facts for the public pages the Google Play listing links to:
 * /privacy-policy, /delete-account and /data-safety.
 *
 * Every statement on those pages was checked against the code, the
 * operations docs, the live site and public DNS on 28 Oct 2026, or was
 * confirmed by the owner. Anything still open is a REVIEW_ITEM, shown only
 * in development — never guessed at on the page itself.
 *
 * These pages explain the versioned documents in lib/consent/documents.ts
 * (the lawyer-approved Privacy Policy at /privacy); they must never
 * contradict them. Pure data, no imports.
 */

export const SITE = "https://hrms.flowacord.com";

export const LEGAL_PAGES = [
  { href: "/privacy-policy", label: "Privacy Policy", blurb: "How FlowHRMS handles personal data" },
  { href: "/data-safety", label: "Data Safety", blurb: "A short summary of the data the app handles" },
  { href: "/delete-account", label: "Account Deletion", blurb: "How to ask for your account and data to be deleted" },
] as const;

export type LegalPageHref = (typeof LEGAL_PAGES)[number]["href"];

/** The Android app, exactly as it is identified on Google Play. */
export const ANDROID_APP = {
  name: "FlowHRMS",
  developer: "Flowacord",
  packageName: "com.flowhrms.app",
} as const;

/**
 * The "Last updated" date every page shows unless it has its own entry in
 * PAGE_LAST_UPDATED. Set it to the deployment date (e.g. "3 November 2026")
 * in the change that publishes these pages; null shows no date rather than
 * an invented one.
 */
export const LAST_UPDATED: string | null = "5 November 2026";

/**
 * A page whose own wording changed after LAST_UPDATED gets its own date
 * here, so changing one page doesn't re-date the others (the page passes
 * `page` to LegalHero). /data-safety: 6 Nov 2026, the Data safety decisions
 * in docs/md/PLAY-DATA-SAFETY.md §6 (sharing with Expo and Google Maps,
 * approximate location, financial and health info, monitoring notice).
 */
export const PAGE_LAST_UPDATED: Partial<Record<LegalPageHref, string>> = {
  "/data-safety": "6 November 2026",
  // Push, providers, route data and account deletion in two steps (Privacy Policy v6).
  "/privacy-policy": "6 November 2026",
  "/delete-account": "6 November 2026",
};

export function lastUpdated(page?: LegalPageHref): string | null {
  return (page && PAGE_LAST_UPDATED[page]) || LAST_UPDATED;
}

/**
 * Flowacord's postal address, exactly as the owner supplies it. Not in any
 * project record, so it stays null — and unpublished — until given.
 */
export const POSTAL_ADDRESS: string | null = null;

export interface ServiceProvider {
  name: string;
  role: string;
  data: string;
  link: string;
  /**
   * Set when the provider only handles data from the website, never from
   * the Android app; the Data Safety page (which is about the app) leaves
   * it out. Checked 5 Nov 2026: the app has no payment flow.
   */
  websiteOnly?: true;
  /**
   * Set when the provider may also use the data for its own purposes, so in
   * Play's Data safety terms the transfer counts as "shared", not as a
   * service provider acting only on Flowacord's behalf
   * (docs/md/PLAY-DATA-SAFETY.md §5–6). The Data Safety page lists these
   * separately. Expo: its privacy policy says it collects end users' push
   * tokens and uses data to run and study its services, and no data
   * processing agreement is on record. Google Maps Platform: Google acts as
   * an independent controller under the Google Maps Controller-Controller
   * Data Protection Terms.
   */
  ownPurposes?: true;
}

/**
 * Service providers that process data for Flowacord, as found in the code,
 * the operations docs and public DNS. Most act only on Flowacord's
 * instructions — in Play's Data safety terms ("a service provider that
 * processes it on behalf of the developer") that is not "sharing". Those
 * marked `ownPurposes` may also use it for their own purposes, and the Data
 * Safety page and the Play Console answers treat them as "shared". The
 * Google Maps SDK inside the app is described on the Data Safety page under
 * Google Maps Platform (docs/md/PLAY-DATA-SAFETY.md).
 */
export const SERVICE_PROVIDERS: ServiceProvider[] = [
  {
    name: "Supabase",
    role: "Database, sign-in and private file storage, in its Mumbai (India) region",
    data: "All account and work records; email and password for sign-in (the password is handled by Supabase, not stored by FlowHRMS); files uploaded on the website",
    link: "https://supabase.com/privacy",
  },
  {
    name: "Cloudinary",
    role: "Storage of files uploaded from the Android app",
    data: "Profile photos, task-proof photos, field-visit photos and documents uploaded from the app",
    link: "https://cloudinary.com/privacy",
  },
  {
    name: "Hostinger",
    role: "Hosting of the website and server, and email (sending FlowHRMS emails and the help@flowacord.com mailbox)",
    data: "All requests to hrms.flowacord.com, including IP address; the email address and content of messages we send and receive",
    link: "https://www.hostinger.com/legal/privacy-policy",
  },
  {
    name: "Google Maps Platform",
    role: "Maps on the website, and road distance for field visits",
    data: "Map views; the start and end coordinates of each field-visit leg, to work out distance travelled",
    link: "https://policies.google.com/privacy",
    ownPurposes: true,
  },
  {
    name: "Expo",
    role: "Delivery of push notifications to the Android app",
    data: "This phone's push notification token and an installation identifier; the title and text of each notification, held only until it is passed to Firebase Cloud Messaging",
    link: "https://expo.dev/privacy",
    ownPurposes: true,
  },
  {
    name: "Firebase Cloud Messaging (Google)",
    role: "Delivery of push notifications to Android phones",
    data: "A Firebase installation identifier and push token for the app on this phone, the app version and basic device details; the title and text of each notification",
    link: "https://firebase.google.com/support/privacy",
  },
  {
    name: "Google Drive",
    role: "Encrypted backups",
    data: "Encrypted copies of the database and of files uploaded on the website",
    link: "https://policies.google.com/privacy",
  },
  {
    name: "Razorpay",
    role: "Subscription payments, for company owners who buy a plan",
    data: "Name and email of the person paying, plan details; card or bank details are entered with Razorpay, not FlowHRMS",
    link: "https://razorpay.com/privacy/",
    websiteOnly: true,
  },
];

export interface ReviewItem {
  topic: string;
  question: string;
  /** Where it matters on the page. */
  page: "privacy-policy" | "delete-account" | "data-safety" | "all";
}

/**
 * Open questions for the owner. Rendered only outside production, so the
 * preview shows them and the live pages never do.
 */
export const REVIEW_ITEMS: ReviewItem[] = [
  { page: "all", topic: "Postal address", question: "No business address is in any project record. Send the verified address to publish; set POSTAL_ADDRESS in lib/legal/play-pages.ts. Until then no address is shown." },
  { page: "all", topic: "Date", question: "LAST_UPDATED is set to the deployment date in the change that publishes these pages. A page whose own wording changes later gets its own date in PAGE_LAST_UPDATED (and passes page= to LegalHero)." },
  { page: "privacy-policy", topic: "Own purposes", question: "Reworded 6 Nov 2026: most providers act only on Flowacord's instructions; Expo and Google Maps Platform may also use what they receive for their own purposes (as the Data Safety page says, and Privacy Policy v6 §5). Confirm the wording with the lawyer." },
  { page: "all", topic: "Lawyer review", question: "The approved Privacy Policy at /privacy is unchanged. Confirm the lawyer's approval covers these three new pages." },
  { page: "data-safety", topic: "Maps in the app", question: "Decided 6 Nov 2026: the page and the Play answers assume the production build has GOOGLE_MAPS_ANDROID_API_KEY (an EAS environment variable; eas.json has none, the local release build of 6 Nov 2026 has none). Confirm on expo.dev whether the production environment sets it. If it never will, the Google Maps SDK rows can be dropped (docs/md/PLAY-DATA-SAFETY.md §6, item 1)." },
  { page: "data-safety", topic: "Expo terms", question: "Decided 6 Nov 2026: Expo is treated as receiving data it may also use itself (\"shared\"), because no DPA is on record and its privacy policy says it collects end users' push tokens. If Flowacord signs a DPA with Expo that makes it a processor, move it back to the service-provider list and change the Play answers (docs/md/PLAY-DATA-SAFETY.md §6, item 2)." },
  { page: "privacy-policy", topic: "Backups", question: "The pages say deleted data can stay in a backup until that backup is deleted, with no period. Add the 30-day period once pruning is in place." },
  { page: "privacy-policy", topic: "Other providers' regions", question: "Only Supabase's region (Mumbai) is verified. Cloudinary, Hostinger, Google and Razorpay regions are not, so the page keeps the published wording: they may process data outside India." },
];
