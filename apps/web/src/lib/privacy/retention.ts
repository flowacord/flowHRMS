/**
 * How long a deleted account's data is kept before it is erased, and how
 * long a closed company's security logs are kept. Plain values: the
 * closing code, the scheduled purge, the dry run and the published pages
 * all read them from here, so they cannot disagree.
 *
 * The owner's decision, 6 Nov 2026: a closed account's data is kept,
 * unlinked and with sign-in blocked, for three months, then erased by a job
 * that runs twice a week (/api/cron/account-purge, Monday and Thursday).
 *
 * Published (Privacy Policy §7, account-holder notice, /delete-account):
 * erased "within 90 days" of closure. The job therefore picks an account
 * up from day ERASE_FROM_DAYS, so that even waiting for the next run
 * (at most PURGE_RUN_GAP_DAYS) it is gone by day ACCOUNT_RETENTION_DAYS.
 */

/** Published: a closed account is erased within this many days of closing. */
export const ACCOUNT_RETENTION_DAYS = 90;

/** The longest wait between two runs of the twice-weekly job (Thursday → Monday). */
export const PURGE_RUN_GAP_DAYS = 4;

/** From this many days after closing, an account is due for erasure. */
export const ERASE_FROM_DAYS = ACCOUNT_RETENTION_DAYS - PURGE_RUN_GAP_DAYS;

/** Security logs of a deleted company are kept this long (published: "at least one year"). */
export const CLOSED_COMPANY_AUDIT_DAYS = 365;

const DAY_MS = 24 * 60 * 60 * 1000;

/** From when a closed account's kept data is due for erasure. */
export function purgeDueAt(closedAt: Date): Date {
  return new Date(closedAt.getTime() + ERASE_FROM_DAYS * DAY_MS);
}

/** By when it has been erased (the published promise). */
export function erasedBy(closedAt: Date): Date {
  return new Date(closedAt.getTime() + ACCOUNT_RETENTION_DAYS * DAY_MS);
}

/** Accounts closed on or before this moment are due for erasure now. */
export function purgeCutoff(now: Date): Date {
  return new Date(now.getTime() - ERASE_FROM_DAYS * DAY_MS);
}

/** A closed company's security logs older than this are removed. */
export function closedCompanyAuditCutoff(now: Date): Date {
  return new Date(now.getTime() - CLOSED_COMPANY_AUDIT_DAYS * DAY_MS);
}
