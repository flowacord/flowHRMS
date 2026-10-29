/**
 * Build the app's icons from the approved FlowHRMS mark, replacing Expo's
 * template artwork (which is what phones showed in the app drawer).
 *
 * Source: apps/web/public/brand/flowacord-mark.svg — the same four-shape
 * mark the website's install icons use (apps/web/src/lib/brand/icon-art.tsx).
 * Nothing is redrawn; the mark is placed on the brand navy (#010123).
 *
 * Writes (app.json points at the first five):
 *   assets/images/icon.png                    1024  full icon, navy square (iOS, fallback)
 *   assets/images/android-icon-foreground.png 1024  mark inside Android's adaptive safe zone, transparent
 *   assets/images/android-icon-background.png 1024  navy
 *   assets/images/android-icon-monochrome.png 1024  mark in white, for Android 13+ themed icons
 *   assets/images/splash-icon.png             1024  mark, transparent (the splash background is navy)
 *   assets/images/favicon.png                   48  web build only
 *   assets/store/play-icon-512.png             512  the Play Console listing icon (upload by hand)
 *
 * Re-run after any change to the mark:  node scripts/build-icons.mjs
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "..");
const MARK = path.resolve(app, "../web/public/brand/flowacord-mark.svg");
const NAVY = "#010123";

const markSvg = readFileSync(MARK, "utf8");
const white = markSvg.replace(/fill:#[0-9a-f]{6}/gi, "fill:#ffffff");

/** The mark rendered `size` px on its longer side, transparent around it. */
async function markPng(svg, size) {
  return sharp(Buffer.from(svg), { density: 600 }).resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
}

/** `mark` centred on a `canvas`-px square of `background` (or transparent). */
async function compose(out, canvas, markSize, { svg = markSvg, background = null } = {}) {
  const base = sharp({
    create: {
      width: canvas,
      height: canvas,
      channels: 4,
      background: background ?? { r: 0, g: 0, b: 0, alpha: 0 },
    },
  });
  const mark = await markPng(svg, markSize);
  const offset = Math.round((canvas - markSize) / 2);
  await base.composite([{ input: mark, left: offset, top: offset }]).png().toFile(path.join(app, out));
  console.log(`wrote ${out}`);
}

mkdirSync(path.join(app, "assets/store"), { recursive: true });

// Android's adaptive icon is a 108dp square; only the central 66dp circle
// is always visible. The mark is about square, so its side must stay under
// 66/108 ÷ √2 ≈ 43% of the canvas for every launcher shape to show all of it.
const SAFE = 0.42;

await compose("assets/images/android-icon-foreground.png", 1024, Math.round(1024 * SAFE));
await compose("assets/images/android-icon-monochrome.png", 1024, Math.round(1024 * SAFE), { svg: white });
await sharp({ create: { width: 1024, height: 1024, channels: 4, background: NAVY } }).png().toFile(path.join(app, "assets/images/android-icon-background.png"));
console.log("wrote assets/images/android-icon-background.png");

// Full-bleed square icons: the platform rounds the corners itself.
await compose("assets/images/icon.png", 1024, Math.round(1024 * 0.6), { background: NAVY });
await compose("assets/store/play-icon-512.png", 512, Math.round(512 * 0.6), { background: NAVY });
await compose("assets/images/favicon.png", 48, 32, { background: NAVY });

// The splash shows the image on the navy background set in app.json.
await compose("assets/images/splash-icon.png", 1024, Math.round(1024 * 0.8));
