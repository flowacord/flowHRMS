import { createHash, timingSafeEqual } from "node:crypto";
import { runSender } from "@/lib/push/sender";

export const dynamic = "force-dynamic";

/** Hashed first, so the comparison takes the same time whatever was sent. */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * POST /api/push/send — the push sender's cron run (PUSH-NOTIFICATIONS.md
 * §4), every minute: sends what is due (retries, and what waited out quiet
 * hours), asks Expo for receipts, and tidies old rows.
 *
 * Not signed in: the credential is `Authorization: Bearer <PUSH_CRON_SECRET>`,
 * checked here (proxy.ts lets /api/push through, as it does Razorpay's
 * webhook). Without the secret set, the route is off. It answers with counts
 * only — never a token, title or name.
 */
export async function POST(req: Request) {
  const expected = process.env.PUSH_CRON_SECRET?.trim();
  if (!expected || expected.length < 32) {
    return Response.json({ ok: false, error: "Push sender isn't set up." }, { status: 503 });
  }
  const header = req.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given || !sameSecret(given, expected)) {
    return Response.json({ ok: false, error: "Not allowed." }, { status: 401 });
  }
  try {
    const result = await runSender();
    return Response.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[PUSH_SEND_CRON]", err instanceof Error ? err.message : err);
    return Response.json({ ok: false, error: "Push sender failed." }, { status: 500 });
  }
}
