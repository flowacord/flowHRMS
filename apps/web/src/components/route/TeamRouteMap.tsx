"use client";

import { useEffect, useRef, useState } from "react";
import { MapPinOff } from "lucide-react";
import { loadMaps, MAPS_KEY } from "@/lib/maps/load";
import type { LiveStatus } from "@/lib/route/analyse";
import { dotIcon, initials, mapColor, type MapColor } from "./map-colors";

export interface TeamPin {
  membershipId: string;
  name: string;
  status: LiveStatus;
  statusText: string;
  lat: number;
  lng: number;
  /** "Last seen 11:42", ready to show. */
  seen: string;
  href: string;
  flagged: boolean;
}

export const STATUS_COLOR: Record<LiveStatus, MapColor> = {
  moving: "success",
  stopped: "brand",
  offline: "error",
  not_sharing: "error",
  checked_out: "neutral",
  not_checked_in: "neutral",
};

/**
 * The team, where each was last seen (ROUTE-TRACKING.md §6): one round
 * marker with initials per person, coloured by how they are doing. Tap a
 * marker for their name and a link to the full day.
 */
export function TeamRouteMap({ pins, focus }: { pins: TeamPin[]; focus?: string | null }) {
  const div = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const opened = useRef<(id: string) => void>(() => {});

  useEffect(() => {
    if (!MAPS_KEY) return;
    let cancelled = false;
    (async () => {
      try {
        const google = await loadMaps();
        const [{ Map, InfoWindow }, { Marker }] = await Promise.all([
          google.maps.importLibrary("maps"),
          google.maps.importLibrary("marker"),
        ]);
        if (cancelled || !div.current) return;
        const map = new Map(div.current, {
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: true,
          clickableIcons: false,
          gestureHandling: "cooperative",
          center: { lat: 20.6, lng: 78.9 },
          zoom: 4,
        });
        const info = new InfoWindow();
        const bounds = new google.maps.LatLngBounds();
        const markers = new globalThis.Map<string, unknown>();
        for (const p of pins) {
          const position = { lat: p.lat, lng: p.lng };
          bounds.extend(position);
          const marker = new Marker({
            map,
            position,
            title: `${p.name} — ${p.statusText}`,
            icon: dotIcon(google, mapColor(STATUS_COLOR[p.status]), {
              size: 34,
              text: initials(p.name),
              ring: p.flagged ? mapColor("error") : "#ffffff",
            }),
            zIndex: p.status === "offline" || p.status === "not_sharing" ? 30 : 20,
          });
          const open = () => {
            info.setContent(popup(p));
            info.open({ map, anchor: marker });
          };
          marker.addListener("click", open);
          markers.set(p.membershipId, { marker, open });
        }
        opened.current = (id: string) => {
          const m = markers.get(id) as { marker: { getPosition: () => unknown }; open: () => void } | undefined;
          if (!m) return;
          map.panTo(m.marker.getPosition());
          if ((map.getZoom() ?? 0) < 14) map.setZoom(14);
          m.open();
        };
        if (pins.length === 1) {
          map.setCenter({ lat: pins[0].lat, lng: pins[0].lng });
          map.setZoom(14);
        } else if (pins.length > 1) {
          map.fitBounds(bounds, 48);
        }
        setState("ready");
      } catch {
        if (!cancelled) setState("failed");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pins]);

  useEffect(() => {
    if (focus && state === "ready") opened.current(focus);
  }, [focus, state]);

  if (!MAPS_KEY || state === "failed") {
    return (
      <div className="flex h-full min-h-64 flex-col items-center justify-center gap-2 bg-surface-sunken p-6 text-center">
        <MapPinOff aria-hidden="true" className="size-5 text-text-tertiary" />
        <p className="text-caption text-text-secondary">The map can&apos;t be shown right now. Everyone is listed alongside.</p>
      </div>
    );
  }
  return (
    <div className="relative h-full min-h-72">
      <div ref={div} role="img" aria-label="Map of where your team was last seen" className="absolute inset-0" />
      {state === "loading" && <div className="skeleton absolute inset-0" aria-hidden="true" />}
    </div>
  );
}

function popup(p: TeamPin): string {
  const esc = (s: string) =>
    s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]!);
  return `<div style="font:13px/1.4 system-ui,sans-serif;padding:2px 4px;min-width:160px">
    <div style="font-weight:600;font-size:14px">${esc(p.name)}</div>
    <div style="color:#5b6180">${esc(p.statusText)} · ${esc(p.seen)}</div>
    <a href="${esc(p.href)}" style="display:inline-block;margin-top:6px;font-weight:600;color:${mapColor("brand")}">Open the day →</a>
  </div>`;
}
