"use client";

import { useEffect, useRef, useState } from "react";
import { MapPinOff } from "lucide-react";
import { loadMaps, MAPS_KEY } from "@/lib/maps/load";
import type { RouteMapData } from "@/lib/route/map-data";
import { dotIcon, mapColor } from "./map-colors";

/**
 * One person's working day on a map (ROUTE-TRACKING.md §6): the road they
 * travelled, numbered stops, the spots they tapped Reached, and a dashed
 * red line wherever the phone sent nothing. Tap any marker for its detail.
 *
 * Needs the browser Maps key (NEXT_PUBLIC_GOOGLE_MAPS_API_KEY); without it
 * the day is shown as the timeline alone.
 */
export function RouteMap({ data, label }: { data: RouteMapData; label: string }) {
  const div = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    if (!MAPS_KEY) return;
    let cancelled = false;
    (async () => {
      try {
        const google = await loadMaps();
        const [{ Map, Polyline, InfoWindow }, { Marker }] = await Promise.all([
          google.maps.importLibrary("maps"),
          google.maps.importLibrary("marker"),
        ]);
        if (cancelled || !div.current) return;
        const brand = mapColor("brand");
        const error = mapColor("error");
        const warning = mapColor("warning");
        const success = mapColor("success");
        const map = new Map(div.current, {
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: true,
          clickableIcons: false,
          gestureHandling: "cooperative",
        });
        const info = new InfoWindow();
        const bounds = new google.maps.LatLngBounds();
        const ll = ([lat, lng]: [number, number]) => ({ lat, lng });
        const pin = (position: { lat: number; lng: number }, icon: unknown, title: string, z: number) => {
          bounds.extend(position);
          const marker = new Marker({ map, position, icon, title, zIndex: z });
          marker.addListener("click", () => {
            info.setContent(`<div style="font:500 13px system-ui,sans-serif;padding:2px 4px">${escapeHtml(title)}</div>`);
            info.open({ map, anchor: marker });
          });
        };

        for (const line of data.lines) {
          const path = line.map(ll);
          path.forEach((p) => bounds.extend(p));
          // A white casing under the line keeps it readable on any map tile.
          new Polyline({ map, path, strokeColor: "#ffffff", strokeOpacity: 0.9, strokeWeight: 8, zIndex: 1 });
          new Polyline({ map, path, strokeColor: brand, strokeOpacity: 0.95, strokeWeight: 4.5, zIndex: 2 });
        }
        for (const g of data.gaps) {
          const path = [ll(g.from), ll(g.to)];
          path.forEach((p) => bounds.extend(p));
          new Polyline({
            map,
            path,
            strokeOpacity: 0,
            zIndex: 3,
            icons: [{ icon: { path: "M 0,-1 0,1", strokeColor: error, strokeOpacity: 1, strokeWeight: 3, scale: 3 }, offset: "0", repeat: "12px" }],
          });
        }
        if (data.start) pin(ll(data.start), dotIcon(google, success, { size: 22 }), "Checked in", 10);
        data.stops.forEach((s) => pin(ll(s.at), dotIcon(google, brand, { size: 26, text: s.label }), s.title, 20));
        data.visits.forEach((v) =>
          pin(ll(v.at), dotIcon(google, v.flagged ? error : warning, { size: 18 }), v.title, 30),
        );
        if (data.end) {
          pin(
            ll(data.end.at),
            dotIcon(google, data.end.live ? brand : mapColor("neutral"), { size: data.end.live ? 30 : 22, ring: data.end.live ? "#ffffff" : undefined }),
            data.end.live ? "Last seen here" : "Last position of the day",
            40,
          );
        }

        if (bounds.isEmpty()) throw new Error("nothing to show");
        const ne = bounds.getNorthEast();
        const sw = bounds.getSouthWest();
        if (ne.lat() === sw.lat() && ne.lng() === sw.lng()) {
          map.setCenter(ne);
          map.setZoom(16);
        } else {
          map.fitBounds(bounds, 40);
        }
        setState("ready");
      } catch {
        if (!cancelled) setState("failed");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data]);

  if (!MAPS_KEY || state === "failed") {
    return (
      <div className="flex h-40 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border-default bg-surface-sunken text-center">
        <MapPinOff aria-hidden="true" className="size-5 text-text-tertiary" />
        <p className="text-caption text-text-secondary">The map can&apos;t be shown right now. The day is listed below.</p>
      </div>
    );
  }
  return (
    <div className="relative">
      <div
        ref={div}
        role="img"
        aria-label={label}
        className="h-72 w-full overflow-hidden rounded-md border border-border-subtle bg-surface-sunken sm:h-96"
      />
      {state === "loading" && <div className="skeleton absolute inset-0 rounded-md" aria-hidden="true" />}
    </div>
  );
}

function escapeHtml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]!);
}
