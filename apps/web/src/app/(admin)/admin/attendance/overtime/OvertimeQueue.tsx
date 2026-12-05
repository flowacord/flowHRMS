"use client";

import { useState } from "react";
import { ApprovalCard } from "@/components/approvals/ApprovalCard";
import { Input } from "@/components/ui/Input";
import { STATUS } from "@/lib/status";
import { formatDuration } from "@/lib/attendance/policy";
import { formatRupees } from "@/lib/payroll/engine";
import { overtimeAmount } from "@/lib/overtime/policy";
import { decideOvertimeAction } from "@/lib/overtime/actions";

/**
 * Overtime approval queue (spec 2026-12-05-overtime-design §6.12). Built
 * like the leave queue: one approval card per request. Approving finished
 * overtime asks for the minutes, filled with the time inside; approving
 * running overtime takes none (they are counted when it ends). Rejecting
 * needs a reason. Every rule is checked again by the server action.
 */
export interface OvertimeQueueItem {
  id: string;
  name: string;
  /** "Fri, 4 Dec". */
  date: string;
  /** "7:00 pm – 9:30 pm" or "7:00 pm – Running". */
  timeRange: string;
  running: boolean;
  insideMinutes: number | null;
  outsideMinutes: number | null;
  unknownMinutes: number | null;
  /** Whole minutes it lasted; null while running. */
  lastedMinutes: number | null;
  /** The person's overtime rate, for company-wide roles only. */
  ratePerHour: number | null;
}

const minutesLabel = (m: number | null) => (m == null ? "—" : formatDuration(m));

export function OvertimeQueue({
  items,
  minimumMinutes,
}: {
  items: OvertimeQueueItem[];
  minimumMinutes: number;
}) {
  return (
    <ul className="flex flex-col gap-4">
      {items.map((item) => (
        <li key={item.id} data-overtime-request={item.id}>
          <OvertimeCard item={item} minimumMinutes={minimumMinutes} />
        </li>
      ))}
    </ul>
  );
}

function OvertimeCard({ item, minimumMinutes }: { item: OvertimeQueueItem; minimumMinutes: number }) {
  const lasted = item.lastedMinutes;
  // The server's own default: the time inside, never more than it lasted.
  const prefill = lasted == null ? 0 : Math.min(item.insideMinutes ?? 0, lasted);
  const [minutesText, setMinutesText] = useState(String(prefill));

  const minutes = Number(minutesText);
  const minutesOk =
    minutesText.trim() !== "" &&
    Number.isInteger(minutes) &&
    minutes >= minimumMinutes &&
    (lasted == null || minutes <= lasted);
  const minutesError =
    lasted == null || minutesOk
      ? undefined
      : lasted < minimumMinutes
        ? `It lasted ${formatDuration(lasted)}, under the minimum of ${formatDuration(minimumMinutes)}. It can only be rejected.`
        : `Enter whole minutes between ${minimumMinutes} and ${lasted}.`;

  const impact = item.running
    ? "Still running. Approving now counts the time inside when it ends."
    : item.ratePerHour != null && minutesOk
      ? `Approving ${formatDuration(minutes)} adds ${formatRupees(overtimeAmount(minutes, item.ratePerHour))} to their overtime pay.`
      : minutesOk
        ? `Approving counts ${formatDuration(minutes)} of overtime for pay.`
        : "Approving counts the minutes you enter for pay.";

  return (
    <ApprovalCard
      requesterName={item.name}
      statement={`Overtime on ${item.date}, ${item.timeRange}.`}
      statuses={[STATUS.pendingReview]}
      tone="info"
      impact={impact}
      impactTone="warning"
      askForDetails={false}
      approveFields={
        item.running ? undefined : (
          <Input
            label="Minutes to approve"
            required
            type="number"
            inputMode="numeric"
            step="1"
            min={minimumMinutes}
            max={lasted ?? undefined}
            suffix="minutes"
            value={minutesText}
            onChange={(event) => setMinutesText(event.target.value)}
            helper={minutesOk ? `${formatDuration(minutes)} of the ${minutesLabel(lasted)} it lasted.` : undefined}
            error={minutesError}
          />
        )
      }
      approveDisabledReason={item.running || minutesOk ? undefined : "Enter the minutes to approve."}
      evidence={
        <dl className="flex flex-col gap-1 text-secondary text-text-secondary">
          <div className="flex gap-2">
            <dt className="font-medium">Time</dt>
            <dd className="font-mono text-data text-text-primary tabular-nums">{item.timeRange}</dd>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            <div className="flex gap-2">
              <dt className="font-medium">Inside</dt>
              <dd className="font-mono text-data text-text-primary tabular-nums">
                {minutesLabel(item.insideMinutes)}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="font-medium">Outside</dt>
              <dd className="font-mono text-data text-text-primary tabular-nums">
                {minutesLabel(item.outsideMinutes)}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="font-medium">No location</dt>
              <dd className="font-mono text-data text-text-primary tabular-nums">
                {minutesLabel(item.unknownMinutes)}
              </dd>
            </div>
          </div>
        </dl>
      }
      onDecide={async ({ decision, reason }) => {
        if (decision === "DETAILS_REQUESTED") {
          return { ok: false as const, error: "Approve or reject this overtime." };
        }
        const result = await decideOvertimeAction({
          requestId: item.id,
          decision,
          minutes: decision === "APPROVED" && !item.running ? minutes : undefined,
          reason,
        });
        return result.ok
          ? { ok: true as const, message: result.message }
          : { ok: false as const, error: result.error };
      }}
    />
  );
}
