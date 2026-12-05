"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/authz/guard";
import {
  EMAIL_LINK_BAD,
  confirmEmail,
  requestEmailConfirmation,
  type EmailConfirmResult,
  type EmailRequestResult,
} from "./email-confirm";

/**
 * Adding an email to a mobile-only account. Who is asking comes from the
 * session (only the person themselves); the rules are in ./email-confirm.ts,
 * which the phone API calls too.
 */
export async function requestEmailAction(email: string): Promise<EmailRequestResult> {
  const session = await requireSession();
  return requestEmailConfirmation(session, typeof email === "string" ? email : "");
}

/** The confirm page's button. No session: the signed link is the credential. */
export async function confirmEmailAction(token: string): Promise<EmailConfirmResult> {
  if (typeof token !== "string" || !token) return { ok: false, error: EMAIL_LINK_BAD };
  const result = await confirmEmail(token);
  if (result.ok) revalidatePath("/account");
  return result;
}
