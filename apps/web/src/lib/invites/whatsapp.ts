/**
 * "Send on WhatsApp" for an invitation link.
 *
 * FlowHRMS has no WhatsApp provider (lib/notifications/index.ts), so this
 * does not send anything: it builds a click-to-chat link (wa.me) that opens
 * WhatsApp on the admin's phone or computer with the message already typed,
 * addressed to the employee. The admin presses send, from their own number,
 * which people recognise far more readily than an email from us.
 *
 * Pure, and safe on the client: no secrets, no I/O.
 */

/** The invitation message, in plain words. */
export function inviteWhatsAppText(input: {
  employeeName: string;
  companyName: string;
  link: string;
}): string {
  const first = input.employeeName.trim().split(/\s+/)[0] || "there";
  return (
    `Hi ${first}, ${input.companyName} has added you to FlowHRMS, the app we use for attendance, leave and tasks. ` +
    `Set up your account with this link (it works once, for 7 days):\n${input.link}`
  );
}

/**
 * The wa.me link, or null when the number isn't an Indian mobile in the
 * stored form (+91 and 10 digits starting 6–9): WhatsApp needs the full
 * international number, and guessing one would message a stranger.
 */
export function whatsappInviteUrl(input: {
  phone: string | null | undefined;
  employeeName: string;
  companyName: string;
  link: string;
}): string | null {
  const m = /^\+91([6-9]\d{9})$/.exec((input.phone ?? "").trim());
  if (!m) return null;
  return `https://wa.me/91${m[1]}?text=${encodeURIComponent(inviteWhatsAppText(input))}`;
}

/** The password-reset message, in plain words. */
export function resetWhatsAppText(link: string): string {
  return `Hi, here is your FlowHRMS password reset link. It works once, for 24 hours:\n${link}`;
}

/**
 * The wa.me link for a password-reset link, or null when the number isn't an
 * Indian mobile in the stored form (same rule as whatsappInviteUrl).
 */
export function whatsappResetUrl(phone: string | null | undefined, link: string): string | null {
  const m = /^\+91([6-9]\d{9})$/.exec((phone ?? "").trim());
  if (!m) return null;
  return `https://wa.me/91${m[1]}?text=${encodeURIComponent(resetWhatsAppText(link))}`;
}
