/**
 * Data-rights requests (DPDP Act ss. 11–13). Plain values, shared by the
 * server actions, the Account page and the platform inbox.
 */

/** Rule 14: grievances are answered within 90 days. We use it for all requests. */
export const DATA_REQUEST_DAYS = 90;

export const DATA_REQUEST_TYPES = [
  "ACCESS",
  "CORRECTION",
  "ERASURE",
  "GRIEVANCE",
  "WITHDRAWAL",
] as const;

export type DataRequestTypeKey = (typeof DATA_REQUEST_TYPES)[number];

/**
 * "Delete my account" is an erasure of the whole account. It is a choice of
 * its own on the form, stored as ERASURE with ACCOUNT_DELETION_PREFIX.
 */
export type SelfServiceRequestKey = Exclude<DataRequestTypeKey, "WITHDRAWAL"> | "ACCOUNT_DELETION";

/** What people can choose themselves (withdrawal has its own button). */
export const SELF_SERVICE_REQUEST_TYPES: Array<{
  value: SelfServiceRequestKey;
  label: string;
  hint: string;
}> = [
  { value: "ACCESS", label: "Get a summary of my data", hint: "What is held about you and how it is used." },
  { value: "CORRECTION", label: "Correct or update my data", hint: "Say what is wrong and what it should be." },
  {
    value: "ACCOUNT_DELETION",
    label: "Delete my account",
    hint: "Your account and the data linked to it are deleted, except records the law requires to be kept. Details are optional.",
  },
  { value: "ERASURE", label: "Erase some of my data", hint: "Say which data. Data the law does not require to be kept is deleted." },
  { value: "GRIEVANCE", label: "Raise a grievance", hint: "Tell us what went wrong." },
];

export const DATA_REQUEST_LABEL: Record<DataRequestTypeKey, string> = {
  ACCESS: "Summary of data",
  CORRECTION: "Correction",
  ERASURE: "Erasure",
  GRIEVANCE: "Grievance",
  WITHDRAWAL: "Consent withdrawn",
};

/**
 * An erasure request that asks for the whole account to go, rather than
 * some of the data. Its details start with this line, so the platform inbox
 * and the runbook (docs/md/ACCOUNT-DELETION-RUNBOOK.md) can tell it apart
 * without a new request type (which would need a migration).
 */
export const ACCOUNT_DELETION_PREFIX = "Account deletion requested";

export function isAccountDeletionRequest(request: { type: string; details: string }): boolean {
  return request.type === "ERASURE" && request.details.startsWith(ACCOUNT_DELETION_PREFIX);
}

/** The label to show for a request: account deletions are named as such. */
export function requestLabel(request: { type: DataRequestTypeKey; details: string }): string {
  return isAccountDeletionRequest(request) ? "Account deletion" : DATA_REQUEST_LABEL[request.type];
}

export function dataRequestDueDate(from: Date): Date {
  return new Date(from.getTime() + DATA_REQUEST_DAYS * 24 * 60 * 60 * 1000);
}

/** Whole days until due; negative when overdue. */
export function daysUntilDue(dueAt: Date, now: Date): number {
  return Math.ceil((dueAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
}
