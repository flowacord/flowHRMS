"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A person's mobile number as shown on screen: masked text
 * ("+91 XXXXXXXX45", or "Not set"). Pass the already-masked string from
 * the server; the full number never reaches the page until someone allowed
 * presses Show. The server decides who is allowed (canRevealMobile) and
 * checks again on the press; each press is audited. The full number stays
 * for 30 seconds, then is masked again.
 */
export interface MaskedMobileProps {
  /** Output of maskMobile(). */
  masked: string;
  /** Whose number it is. */
  userId?: string;
  /** Which screen this is: "employee", "account" or "platform". */
  screen?: "employee" | "account" | "platform";
  /** Worked out on the server with canRevealMobile. */
  canShow?: boolean;
}

export const SHOW_FOR_MS = 30_000;

export function MaskedMobile({ masked, userId, screen, canShow }: MaskedMobileProps) {
  const [phone, setPhone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const showable = Boolean(canShow && userId && screen && masked !== "Not set");

  async function show() {
    if (!userId || !screen) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/users/${userId}/mobile/reveal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ screen }),
        cache: "no-store",
      });
      const data = (await res.json().catch(() => null)) as { phone?: string; error?: string } | null;
      if (!res.ok || !data?.phone) {
        setError(data?.error ?? "Couldn't show the number.");
        return;
      }
      setPhone(data.phone);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setPhone(null), SHOW_FOR_MS);
    } catch {
      setError("Couldn't show the number.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="tabular-nums">{phone ?? masked}</span>
      {showable && !phone && (
        <button
          type="button"
          onClick={show}
          disabled={busy}
          className="text-caption font-medium text-brand-primary underline disabled:opacity-50"
        >
          {busy ? "Showing…" : "Show"}
        </button>
      )}
      {error && (
        <span role="alert" className="text-caption text-status-error-text">
          {error}
        </span>
      )}
    </span>
  );
}
