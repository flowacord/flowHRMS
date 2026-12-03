import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/v1/route/tracked — retired (3 Dec 2026).
 *
 * There is no per-person choice any more: everyone except owners is tracked
 * wherever the company has Field visits and its location check on
 * (lib/route/switch.ts). Older app builds still offer "Who's tracked"; they
 * get this answer.
 */
export async function PATCH(req: NextRequest) {
  const auth = await resolveApiAuth(req, { module: "FIELD_VISITS" });
  if (!auth.ok) return apiAuthError(auth);
  return NextResponse.json(
    {
      ok: false,
      error:
        "Everyone except the owner is tracked automatically while Field visits and the location check are on in Module Management.",
    },
    { status: 409 },
  );
}
