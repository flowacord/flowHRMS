"use server";

import {
  completeResetAction as completeReset,
  completeSmsResetAction as completeSmsReset,
  createAdminResetLinkAction as createAdminResetLink,
  requestSmsResetAction as requestSmsReset,
} from "@/lib/auth/password-reset";

/**
 * The entry points the browser calls. A "use server" file may only export
 * async functions, so the plain helpers (adminResetRefusal, smsResetEnabled)
 * stay in password-reset.ts and these just hand over to it.
 */

export async function createAdminResetLinkAction(membershipId: string) {
  return createAdminResetLink(membershipId);
}

export async function completeResetAction(input: { token: string; password: string }) {
  return completeReset(input);
}

export async function requestSmsResetAction(identifier: string) {
  return requestSmsReset(identifier);
}

export async function completeSmsResetAction(input: { identifier: string; code: string; password: string }) {
  return completeSmsReset(input);
}
