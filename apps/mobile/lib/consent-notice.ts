/**
 * Consent notices as the server publishes them to the app — the contract is
 * shared with the server (@flowhrms/validation, consent.ts).
 */
export {
  allRequiredTicked,
  parseAppNotices,
  shownFrom,
  CONSENT_CODES,
  type AppNotice,
  type NoticeSection,
  type ShownNotices,
} from '@flowhrms/validation';
