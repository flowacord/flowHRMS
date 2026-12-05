"use client";

import { useEffect } from "react";

/**
 * Brings the overtime request a link pointed at (`?request=` on the
 * Overtime page, `?overtime=` on Attendance) into view and outlines it.
 * Rows mark themselves with `data-overtime-request`; the visible one is
 * used (a table and its phone-width cards may both be in the page).
 */
export function OvertimeHighlight({ requestId }: { requestId: string | null }) {
  useEffect(() => {
    if (!requestId) return;
    const marked = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-overtime-request="${CSS.escape(requestId)}"]`),
    );
    const target = marked.find((el) => el.offsetParent !== null) ?? marked[0];
    if (!target) return;
    const row = target.closest<HTMLElement>("li, tr") ?? target;
    row.classList.add("ring-2", "ring-brand-primary", "rounded-surface");
    row.scrollIntoView({ block: "center" });
  }, [requestId]);
  return null;
}
