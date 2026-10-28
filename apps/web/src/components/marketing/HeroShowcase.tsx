"use client";

import { useEffect, useRef } from "react";

/**
 * The hero's dashboard-and-phone picture, gently turning to face the cursor.
 *
 * It is the owner's own artwork (public/marketing/hero-dashboard-phone.webp),
 * shown as one image and tilted as one unit. It stays exactly where the
 * layout puts it: only rotation — a few degrees — never movement across
 * the page.
 *
 * The motion runs outside React: pointer events set a target, one
 * requestAnimationFrame loop eases towards it and writes the transform
 * straight to the element, then stops once settled. Nothing re-renders.
 * Touch screens and reduced-motion settings get the still picture.
 *
 * The listening area is the nearest [data-tilt-zone] (the hero), so the
 * picture responds wherever the cursor is in the hero.
 */

/** Degrees at the edge of the zone. */
const MAX_X = 5;
const MAX_Y = 7;
/** Share of the remaining distance covered per 60 Hz frame. */
const EASE = 0.08;

const clamp = (v: number) => Math.max(-1, Math.min(1, v));

export function HeroShowcase() {
  const root = useRef<HTMLDivElement>(null);
  const tilt = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const zone = el.closest<HTMLElement>("[data-tilt-zone]") ?? el;
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

    let targetX = 0;
    let targetY = 0;
    let x = 0;
    let y = 0;
    let frame = 0;
    let last = 0;

    // Facing the cursor: towards the left turns the face left (rotateY < 0),
    // upwards tips the top back (rotateX > 0).
    const paint = () => {
      if (tilt.current) {
        tilt.current.style.transform = `rotateX(${(-y * MAX_X).toFixed(3)}deg) rotateY(${(x * MAX_Y).toFixed(3)}deg)`;
      }
    };

    const tick = (now: number) => {
      // Time-based easing: the same feel at 60 Hz, 120 Hz or a slow machine.
      const dt = last ? Math.min(now - last, 100) : 16.7;
      last = now;
      const k = 1 - Math.pow(1 - EASE, dt / 16.7);
      x += (targetX - x) * k;
      y += (targetY - y) * k;
      if (Math.abs(targetX - x) < 0.0005 && Math.abs(targetY - y) < 0.0005) {
        x = targetX;
        y = targetY;
        paint();
        frame = 0;
        last = 0;
        return;
      }
      paint();
      frame = requestAnimationFrame(tick);
    };

    const start = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || !finePointer.matches || reduced.matches) return;
      const r = zone.getBoundingClientRect();
      targetX = clamp(((e.clientX - r.left) / r.width) * 2 - 1);
      targetY = clamp(((e.clientY - r.top) / r.height) * 2 - 1);
      start();
    };

    const onLeave = () => {
      targetX = 0;
      targetY = 0;
      start();
    };

    // Turning reduced motion on mid-visit puts the picture straight back.
    const onReducedChange = () => {
      if (reduced.matches) onLeave();
    };

    zone.addEventListener("pointermove", onMove, { passive: true });
    zone.addEventListener("pointerleave", onLeave);
    reduced.addEventListener("change", onReducedChange);
    return () => {
      zone.removeEventListener("pointermove", onMove);
      zone.removeEventListener("pointerleave", onLeave);
      reduced.removeEventListener("change", onReducedChange);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div ref={root} className="m-showcase">
      <div ref={tilt} className="m-showcase-tilt">
        {/* A plain <img>, not next/image: the artwork is already a sized
            WebP with a phone-width copy, and the host's image optimiser is
            not something the homepage should depend on. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/marketing/hero-dashboard-phone.webp"
          srcSet="/marketing/hero-dashboard-phone-960.webp 960w, /marketing/hero-dashboard-phone.webp 1799w"
          sizes="(min-width: 1024px) 66vw, 100vw"
          width={1799}
          height={874}
          fetchPriority="high"
          decoding="async"
          alt="The FlowHRMS dashboard on a laptop screen, showing today's attendance, and the FlowHRMS app on a phone with check-in, leave, team and payroll shortcuts."
          className="m-showcase-img"
        />
      </div>
    </div>
  );
}
