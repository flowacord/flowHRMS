import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({ provision: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/authz/guard", () => ({ requirePlatformAdmin: vi.fn(async () => ({ user: { id: "admin-1" } })) }));
vi.mock("@/lib/db", () => ({ getDb: () => ({ demoRequest: { updateMany: vi.fn() } }) }));
vi.mock("@/lib/platform/provision", () => ({ provisionTenant: h.provision }));

import { createTenantAction } from "@/lib/platform/actions";

const input = { name: "Acme", ownerName: "Priya", ownerEmail: "o@acme.example", ownerMobile: "+919876543210" };

describe("createTenantAction: owner mobile", () => {
  beforeEach(() => {
    h.provision.mockReset();
    h.provision.mockResolvedValue({ ok: false, error: "stop here" });
  });

  it("refuses a missing or invalid mobile without calling provision", async () => {
    for (const bad of ["", "12345", "+1555123456", "+915876543210"]) {
      const res = await createTenantAction({ ...input, ownerMobile: bad });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.field).toBe("ownerMobile");
    }
    expect(h.provision).not.toHaveBeenCalled();
  });

  it("hands provision the E.164 number", async () => {
    await createTenantAction({ ...input, ownerMobile: "98765 43210" });
    expect(h.provision.mock.calls[0]![1].ownerMobile).toBe("+919876543210");
  });
});
