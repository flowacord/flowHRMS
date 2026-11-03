import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/security/rate-limiter";
import { ingestRoute } from "@/lib/route/service";

export const dynamic = "force-dynamic";

const when = z
  .string()
  .datetime({ offset: true })
  .transform((s) => new Date(s));

const pointSchema = z.object({
  at: when,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().nonnegative().max(100_000).nullable().optional(),
  speedMps: z.number().min(0).max(500).nullable().optional(),
  isMocked: z.boolean().optional(),
  batteryPct: z.number().int().min(0).max(100).nullable().optional(),
  activity: z.enum(["still", "walking", "running", "cycling", "vehicle"]).nullable().optional(),
});

const stepSchema = z.object({
  at: when,
  steps: z.number().int().min(1).max(100),
  headingDeg: z.number().min(0).max(360).nullable().optional(),
});

const signalSchema = z.object({
  at: when,
  kind: z.enum([
    "STARTED",
    "STOPPED",
    "RESUMED",
    "PERMISSION_DENIED",
    "BACKGROUND_DENIED",
    "LOCATION_OFF",
    "BATTERY_SAVER",
    "CONSENT_MISSING",
  ]),
  detail: z.string().max(200).nullable().optional(),
});

const bodySchema = z.object({
  points: z.array(pointSchema).max(500).default([]),
  steps: z.array(stepSchema).max(1000).default([]),
  signals: z.array(signalSchema).max(50).default([]),
});

/**
 * POST /api/v1/route/points
 *
 * A batch of fixes and signals from the phone (ROUTE-TRACKING.md §3). The
 * reply says whether to keep recording: "stop" once the day has closed,
 * tracking was switched off, or consent was withdrawn.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);

    const limit = await checkRateLimit(req, {
      action: "route:points",
      identifier: auth.membership.id,
      maxRequests: 120,
      windowSeconds: 10 * 60,
    });
    if (!limit.allowed) return rateLimitResponse(limit);

    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ ok: false, error: "Bad batch." }, { status: 400 });
    }
    const result = await ingestRoute(auth.session, {
      points: parsed.data.points.map((p) => ({
        at: p.at,
        lat: p.lat,
        lng: p.lng,
        accuracyM: p.accuracyM ?? null,
        speedMps: p.speedMps ?? null,
        isMocked: p.isMocked ?? false,
        batteryPct: p.batteryPct ?? null,
        activity: p.activity ?? null,
      })),
      steps: parsed.data.steps.map((s) => ({ at: s.at, steps: s.steps, headingDeg: s.headingDeg ?? null })),
      signals: parsed.data.signals.map((s) => ({ at: s.at, kind: s.kind, detail: s.detail ?? null })),
    });
    return NextResponse.json({ ok: true, data: result });
  } catch (err) {
    console.error("[API_V1_ROUTE_POINTS]", err);
    return NextResponse.json({ ok: false, error: "Couldn't save the route. It will be sent again." }, { status: 500 });
  }
}
