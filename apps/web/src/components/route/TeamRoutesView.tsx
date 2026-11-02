"use client";

import { useState } from "react";
import Link from "next/link";
import { BatteryLow, ChevronRight, Crosshair, TriangleAlert } from "lucide-react";
import { StatusChip } from "@/components/ui/StatusChip";
import { cn } from "@/lib/cn";
import type { LiveStatus } from "@/lib/route/analyse";
import type { Status, StatusTone } from "@/lib/status";
import { initials } from "./map-colors";
import { TeamRouteMap, type TeamPin } from "./TeamRouteMap";

export interface TeamRouteItem {
  membershipId: string;
  name: string;
  subtitle: string;
  status: LiveStatus;
  statusText: string;
  /** "Seen 11:42" / "Checked in 9:05" — chosen on the server, in company time. */
  detail: string;
  distanceText: string;
  flagCount: number;
  batteryPct: number | null;
  last: { lat: number; lng: number } | null;
  href: string;
}

const TONE: Record<LiveStatus, StatusTone> = {
  moving: "success",
  stopped: "info",
  offline: "error",
  not_sharing: "error",
  checked_out: "neutral",
  not_checked_in: "neutral",
};

const RING: Record<LiveStatus, string> = {
  moving: "ring-status-success-fg",
  stopped: "ring-brand-primary",
  offline: "ring-status-error-fg",
  not_sharing: "ring-status-error-fg",
  checked_out: "ring-border-default",
  not_checked_in: "ring-border-default",
};

/**
 * The team map and the list side by side on wide screens, map above list
 * on narrow ones. Choosing someone in the list finds them on the map.
 */
export function TeamRoutesView({ items }: { items: TeamRouteItem[] }) {
  const [focus, setFocus] = useState<string | null>(null);
  const pins: TeamPin[] = items.flatMap((i) =>
    i.last
      ? [
          {
            membershipId: i.membershipId,
            name: i.name,
            status: i.status,
            statusText: i.statusText,
            lat: i.last.lat,
            lng: i.last.lng,
            seen: i.detail,
            href: i.href,
            flagged: i.flagCount > 0,
          },
        ]
      : [],
  );

  return (
    <div className="overflow-hidden rounded-surface-card border border-border-subtle bg-surface-default shadow-elevation-1 lg:grid lg:h-[min(640px,calc(100dvh-16rem))] lg:grid-cols-[minmax(0,1fr)_minmax(320px,380px)]">
      <div className="h-72 border-b border-border-subtle sm:h-96 lg:h-full lg:border-r lg:border-b-0">
        <TeamRouteMap pins={pins} focus={focus} />
      </div>
      <ul aria-label="Your team" className="divide-y divide-border-subtle lg:overflow-y-auto">
        {items.map((item) => {
          const status: Status = { key: `route-${item.status}`, label: item.statusText, tone: TONE[item.status] };
          return (
            <li key={item.membershipId} className={cn("flex items-center gap-1 pr-2", focus === item.membershipId && "bg-brand-primary-subtle")}>
              <button
                type="button"
                onClick={() => setFocus(item.membershipId)}
                disabled={!item.last}
                aria-label={item.last ? `Show ${item.name} on the map` : `${item.name} has no position yet`}
                className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left enabled:hover:bg-surface-sunken disabled:cursor-default"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-10 shrink-0 place-items-center rounded-full bg-surface-sunken text-label font-semibold text-text-secondary ring-2 ring-offset-2 ring-offset-surface-default",
                    RING[item.status],
                  )}
                >
                  {initials(item.name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-body font-semibold text-text-primary">{item.name}</span>
                    {item.flagCount > 0 && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-pill bg-status-error-bg px-1.5 text-caption font-semibold text-status-error-text">
                        <TriangleAlert aria-hidden="true" className="size-3" />
                        {item.flagCount}
                        <span className="sr-only"> {item.flagCount === 1 ? "thing needs" : "things need"} a look</span>
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <StatusChip status={status} size="sm" />
                    <span className="text-caption text-text-secondary">{item.detail}</span>
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="font-mono text-label text-text-primary tabular-nums">{item.distanceText}</span>
                  {item.batteryPct !== null && item.batteryPct <= 15 ? (
                    <span className="inline-flex items-center gap-0.5 text-caption text-status-warning-fg">
                      <BatteryLow aria-hidden="true" className="size-3.5" />
                      {item.batteryPct}%
                    </span>
                  ) : item.last ? (
                    <Crosshair aria-hidden="true" className="size-3.5 text-text-tertiary" />
                  ) : null}
                </span>
              </button>
              <Link
                href={item.href}
                aria-label={`Open ${item.name}'s day`}
                className="grid size-9 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-surface-sunken hover:text-text-primary"
              >
                <ChevronRight aria-hidden="true" className="size-5" />
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
