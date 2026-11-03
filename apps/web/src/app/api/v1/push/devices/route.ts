import { NextRequest, NextResponse } from "next/server";
import { resolveApiAuth, apiAuthError } from "@/lib/auth/api-auth";
import { isExpoPushToken } from "@/lib/push/expo";
import { forgetDevice, registerDevice } from "@/lib/push/outbox";

export const dynamic = "force-dynamic";

async function tokenFrom(req: NextRequest): Promise<{ token: string | null; platform: string }> {
  const body: unknown = await req.json().catch(() => null);
  const b = body && typeof body === "object" ? (body as { token?: unknown; platform?: unknown }) : {};
  return {
    token: isExpoPushToken(b.token) ? b.token : null,
    platform: b.platform === "ios" ? "ios" : "android",
  };
}

/**
 * POST /api/v1/push/devices  { token, platform }
 *
 * This phone should buzz for the signed-in person, in the company they are
 * signed in to (PUSH-NOTIFICATIONS.md §2). Sent after sign-in, on opening,
 * and after switching company; the same phone again just moves its row.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req);
    if (!auth.ok) return apiAuthError(auth);
    const { token, platform } = await tokenFrom(req);
    if (!token) return NextResponse.json({ ok: false, error: "That isn't a push token." }, { status: 400 });
    await registerDevice({ tenantId: auth.tenantId, userId: auth.user.id, token, platform });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[API_V1_PUSH_DEVICES_POST]", err);
    return NextResponse.json({ ok: false, error: "Couldn't turn on notifications." }, { status: 500 });
  }
}

/**
 * DELETE /api/v1/push/devices  { token }
 *
 * Signing out: this phone stops buzzing for this person. Only their own row
 * goes, whatever token is sent.
 */
export async function DELETE(req: NextRequest) {
  try {
    const auth = await resolveApiAuth(req, { allowConsentPending: true, allowPaused: true });
    if (!auth.ok) return apiAuthError(auth);
    const { token } = await tokenFrom(req);
    if (token) await forgetDevice(auth.user.id, token);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[API_V1_PUSH_DEVICES_DELETE]", err);
    return NextResponse.json({ ok: false, error: "Couldn't turn off notifications." }, { status: 500 });
  }
}
