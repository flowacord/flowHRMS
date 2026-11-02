/**
 * Google Maps takes colours as strings, not CSS classes. Read them from the
 * design tokens so the map follows the theme, with the light values as a
 * fallback before the stylesheet has loaded.
 */
const FALLBACK = {
  brand: "#7166F3",
  success: "#148A5E",
  warning: "#A16207",
  error: "#C6293C",
  neutral: "#7A81A0",
  surface: "#FFFFFF",
} as const;

export type MapColor = keyof typeof FALLBACK;

const VARS: Record<MapColor, string> = {
  brand: "--fh-color-brand-primary",
  success: "--fh-color-status-success-fg",
  warning: "--fh-color-status-warning-fg",
  error: "--fh-color-status-error-fg",
  neutral: "--fh-color-status-neutral-fg",
  surface: "--fh-color-surface-default",
};

export function mapColor(name: MapColor): string {
  if (typeof window === "undefined") return FALLBACK[name];
  const value = getComputedStyle(document.documentElement).getPropertyValue(VARS[name]).trim();
  return value || FALLBACK[name];
}

/** A round marker drawn as an SVG data URL: no image files, any colour. */
export function dotIcon(
  google: { maps: { Size: new (w: number, h: number) => unknown; Point: new (x: number, y: number) => unknown } },
  fill: string,
  opts: { size?: number; ring?: string; text?: string } = {},
) {
  const size = opts.size ?? 28;
  const r = size / 2 - 2;
  const label = opts.text
    ? `<text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="system-ui,sans-serif" font-size="${Math.round(size * 0.38)}" font-weight="700" fill="#fff">${escapeXml(opts.text)}</text>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="${fill}" stroke="${opts.ring ?? "#fff"}" stroke-width="2.5"/>${label}</svg>`;
  return {
    url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
    scaledSize: new google.maps.Size(size, size),
    anchor: new google.maps.Point(size / 2, size / 2),
  };
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase() || "?";
}
