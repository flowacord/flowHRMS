import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ send: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/email/send", () => ({ sendMail: m.send }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/db", () => ({ getDb: () => ({ employeeInvite: { findFirst: m.create }, $transaction: m.create }) }));

import { deliverInvite } from "@/lib/invites/deliver";
import { hiddenSignInAddress } from "@/lib/auth/sign-in-identifier";

describe("deliverInvite never mails a hidden sign-in address", () => {
  it("creates nothing and sends nothing", async () => {
    const out = await deliverInvite(
      { tenantId: "t", companyName: "C", timeZone: "Asia/Kolkata", invitedByUserId: null, invitedByName: "A" },
      { membershipId: "m", employeeName: "R", email: hiddenSignInAddress("u1"), isResend: false },
    );
    expect(out.sent).toBe(false);
    expect(out.link).toBeNull();
    expect(m.send).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled();
  });
});
