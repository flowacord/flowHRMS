/**
 * Logs that something failed in an API route, never the error's message or
 * stack: a database error can quote the values it was given, and a mobile
 * number must never reach a log (spec 2026-12-05-mobile-number). Only the
 * error's name and code (e.g. "P2002") are written.
 */
export function logFailure(where: string, err: unknown): void {
  const code = (err as { code?: unknown } | null)?.code;
  console.error(where, err instanceof Error ? err.name : "error", typeof code === "string" ? code : "");
}
