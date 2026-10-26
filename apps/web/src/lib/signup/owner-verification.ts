import "server-only";

import { getDb } from "@/lib/db";
import { generateInviteToken, hashInviteToken } from "@/lib/invites/token";
import { emailConfigured, sendMail } from "@/lib/email/send";
import { verifyEmailMessage } from "@/lib/email/templates";

const VERIFY_TTL_DAYS = 7;

function siteOrigin(): string {
  return process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, "") ?? "https://hrms.flowacord.com";
}

/**
 * Prove a self-signed-up owner's email address. Until they open the link,
 * the company cannot invite staff (invitations are held). Used by the web
 * sign-up (/start) and the mobile sign-up alike. True when the email went out.
 */
export async function sendOwnerVerification(input: {
  tenantId: string;
  userId: string;
  email: string;
  name: string;
  companyName: string;
  trialEndsAt: Date;
}): Promise<boolean> {
  const verifyToken = generateInviteToken();
  await getDb().emailVerification.create({
    data: {
      tenantId: input.tenantId,
      userId: input.userId,
      email: input.email,
      tokenHash: hashInviteToken(verifyToken),
      expiresAt: new Date(Date.now() + VERIFY_TTL_DAYS * 24 * 60 * 60 * 1000),
    },
  });
  if (!emailConfigured()) return false;
  const message = verifyEmailMessage({
    name: input.name,
    companyName: input.companyName,
    url: `${siteOrigin()}/verify-email/${encodeURIComponent(verifyToken)}`,
    trialEndsAt: input.trialEndsAt,
  });
  const sent = await sendMail({ to: input.email, ...message });
  return sent.sent;
}
