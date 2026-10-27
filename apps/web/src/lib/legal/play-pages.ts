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

/** The Android app, exactly as it is identified on Google Play. */
export const ANDROID_APP = {
  name: "FlowHRMS",
  developer: "Flowacord",
  packageName: "com.flowhrms.app",
} as const;

/**
 * Set to the deployment date (e.g. "3 November 2026") in the change that
 * publishes these pages. Until then the pages show no date rather than an
 * invented one.
 */
export const LAST_UPDATED: string | null = "28 October 2026";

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
}

/**
 * Service providers that process data for Flowacord, as found in the code,
 * the operations docs and public DNS. They act on Flowacord's instructions —
 * in Play's Data safety terms that is processing on our behalf, not
 * "sharing".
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
    data: "Profile photos, task-proof photos, documents and receipts uploaded from the app",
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
  { page: "all", topic: "Date", question: "LAST_UPDATED is set to the deployment date in the change that publishes these pages." },
  { page: "all", topic: "Lawyer review", question: "The approved Privacy Policy at /privacy is unchanged. Confirm the lawyer's approval covers these three new pages." },
  { page: "delete-account", topic: "In-app deletion", question: "The current app has no deletion option, so this page lists the website and email only. Google Play needs one inside the app; add the app route here when that app update ships." },
  { page: "privacy-policy", topic: "Backups", question: "The pages say deleted data can stay in a backup until that backup is deleted, with no period. Add the 30-day period once pruning is in place." },
  { page: "privacy-policy", topic: "Other providers' regions", question: "Only Supabase's region (Mumbai) is verified. Cloudinary, Hostinger, Google and Razorpay regions are not, so the page keeps the published wording: they may process data outside India." },
];
