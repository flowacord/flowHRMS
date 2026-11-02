"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Keep a live page current: look again every `everyMs` while the tab is
 * visible, and straight away when it comes back into view. Nothing runs
 * while nobody is looking.
 */
export function LiveRefresh({ everyMs = 60_000 }: { everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    let id: number | undefined;
    const start = () => {
      window.clearInterval(id);
      id = window.setInterval(() => router.refresh(), everyMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        router.refresh();
        start();
      } else {
        window.clearInterval(id);
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router, everyMs]);
  return null;
}
