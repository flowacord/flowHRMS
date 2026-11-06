import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The credential for the scheduled jobs under /api/cron/*: the header
 * `Authorization: Bearer <CRON_SECRET>`. Not signed in — proxy.ts lets
 * /api/cron through, and each route calls this first.
 *
 * Without CRON_SECRET set (at least 32 characters) every cron route is off.
 * Returns the refusal to send, or null when the caller may go ahead.
 */
export function refuseCron(req: Request): Response | null {
  const expected = process.env.CRON_SECRET?.trim();
  if (!expected || expected.length < 32) {
    return Response.json({ ok: false, error: "Scheduled jobs aren't set up." }, { status: 503 });
  }
  const header = req.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!given || !sameSecret(given, expected)) {
    return Response.json({ ok: false, error: "Not allowed." }, { status: 401 });
  }
  return null;
}

/** Hashed first, so the comparison takes the same time whatever was sent. */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
