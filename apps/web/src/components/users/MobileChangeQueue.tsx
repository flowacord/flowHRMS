"use client";

import { useEffect, useRef } from "react";
import { ApprovalCard } from "@/components/approvals/ApprovalCard";
import { STATUS } from "@/lib/status";
import { decideMobileChangeAction } from "@/lib/users/mobile-change/actions";

/**
 * Number-change approvals for one company: one approval card per request
 * (the same card as leave and overtime). Reject asks for a note, which the
 * person reads. Every rule is checked again by the server action.
 */
export interface MobileChangeQueueItem {
  requestId: string;
  tenantId: string;
  displayName: string;
  /** Masked: "+91 XXXXXXXX45". */
  oldPhone: string;
  newPhone: string;
  reason: string;
  requestedByName: string;
  /** "5 Dec 2026". */
  raisedOn: string;
  /** Platform page: the company the vote belongs to. */
  companyName?: string;
}

export function MobileChangeQueue({ items, highlight }: { items: MobileChangeQueueItem[]; highlight: string | null }) {
  const marked = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    marked.current?.scrollIntoView({ block: "center" });
  }, [highlight]);

  return (
    <ul className="flex flex-col gap-4">
      {items.map((item) => (
        <li
          key={`${item.requestId}:${item.tenantId}`}
          ref={item.requestId === highlight ? marked : undefined}
          className={item.requestId === highlight ? "rounded-surface ring-2 ring-brand-primary" : undefined}
        >
          <ApprovalCard
            requesterName={item.displayName}
            requesterMeta={item.companyName}
            statement={`Number change from ${item.oldPhone} to ${item.newPhone}.`}
            statuses={[STATUS.pendingReview]}
            tone="info"
            impact="Approving lets the new number replace the old one for sign-in once every company they are in has approved."
            impactTone="warning"
            askForDetails={false}
            evidence={
              <dl className="flex flex-col gap-1 text-secondary text-text-secondary">
                <div className="flex gap-2">
                  <dt className="font-medium">Reason</dt>
                  <dd className="text-text-primary">{item.reason}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="font-medium">Asked by</dt>
                  <dd className="text-text-primary">
                    {item.requestedByName}, {item.raisedOn}
                  </dd>
                </div>
              </dl>
            }
            onDecide={async ({ decision, reason }) => {
              if (decision === "DETAILS_REQUESTED") {
                return { ok: false as const, error: "Approve or reject this request." };
              }
              const result = await decideMobileChangeAction({
                requestId: item.requestId,
                tenantId: item.tenantId,
                decision,
                note: reason,
              });
              if (!result.ok) return { ok: false as const, error: result.error };
              return {
                ok: true as const,
                message:
                  decision === "REJECTED"
                    ? "Number change rejected."
                    : result.final
                      ? "Approved. The number has been changed."
                      : "Approved. Waiting for the person's other companies.",
              };
            }}
          />
        </li>
      ))}
    </ul>
  );
}
