/**
 * Where to send someone after signing in: a path on this site, or the
 * fallback. Pure, so the sign-in form and tests share it.
 *
 * Checking `startsWith("/")` is not enough. Browsers read "//evil.example"
 * as another host, treat "\" like "/" ("/\evil.example"), and drop tabs and
 * newlines ("/\t/evil.example"). Each of those turns /sign-in?next=… into a
 * link that signs you in to FlowHRMS and lands you on someone else's site.
 */
const BASE = "https://flowhrms.invalid";

export function safeNextPath(next: string | null | undefined, fallback = "/"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return fallback;
  // Backslashes and control characters have no place in our paths, and are
  // exactly what browsers rewrite into "//".
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return fallback;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
