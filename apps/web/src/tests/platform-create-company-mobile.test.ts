import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  provision: vi.fn(),
  /** The user already holding the owner's email, if any. */
  existingOwner: null as { id: string } | null,
  findUser: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/authz/guard", () => ({ requirePlatformAdmin: vi.fn(async () => ({ user: { id: "admin-1" } })) }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({ demoRequest: { updateMany: vi.fn() }, user: { findUnique: h.findUser } }),
}));
vi.mock("@/lib/platform/provision", () => ({ provisionTenant: h.provision }));

import { createTenantAction } from "@/lib/platform/actions";

const input = { name: "Acme", ownerName: "Priya", ownerEmail: "o@acme.example", ownerMobile: "+919876543210" };
const provisioned = {
  ok: true,
  tenantId: "t1",
  slug: "acme",
  inviteLink: "https://x/invite/abc",
  inviteToken: "abc",
  ownerUserId: "u1",
  alsoOwns: [] as string[],
};

describe("createTenantAction: owner mobile", () => {
  beforeEach(() => {
    h.provision.mockReset();
    h.provision.mockResolvedValue({ ok: false, error: "stop here" });
    h.existingOwner = null;
    h.findUser.mockReset().mockImplementation(async () => h.existingOwner);
  });

  it("refuses a new owner with a missing or invalid mobile without calling provision", async () => {
    for (const bad of ["", "12345", "+1555123456", "+915876543210"]) {
      const res = await createTenantAction({ ...input, ownerMobile: bad });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.field).toBe("ownerMobile");
    }
    expect(h.provision).not.toHaveBeenCalled();
  });

  it("looks the owner up by the normalised email", async () => {
    await createTenantAction({ ...input, ownerEmail: "  O@Acme.Example " });
    expect(h.findUser.mock.calls[0]![0]).toMatchObject({ where: { email: "o@acme.example" } });
  });

  it("hands provision the E.164 number for a new owner", async () => {
    await createTenantAction({ ...input, ownerMobile: "98765 43210" });
    expect(h.provision.mock.calls[0]![1].ownerMobile).toBe("+919876543210");
  });

  it("an existing owner needs no mobile: anything typed is not checked or passed on", async () => {
    h.existingOwner = { id: "u-existing" };
    for (const typed of ["", "12345", "+919000000001"]) {
      h.provision.mockClear();
      await createTenantAction({ ...input, ownerMobile: typed });
      expect(h.provision).toHaveBeenCalledTimes(1);
      expect(h.provision.mock.calls[0]![1].ownerMobile).toBeUndefined();
    }
  });

  it("says so when a typed mobile was ignored for an existing owner", async () => {
    h.existingOwner = { id: "u-existing" };
    h.provision.mockResolvedValue({ ...provisioned, alsoOwns: ["Beta Ltd"] });
    const res = await createTenantAction({ ...input, ownerMobile: "+919000000001" });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.detail).toContain("Beta Ltd");
      expect(res.detail).toContain("They keep their own mobile number; the one typed here was not used.");
    }
  });

  it("no note about the mobile for a new owner", async () => {
    h.provision.mockResolvedValue(provisioned);
    const res = await createTenantAction(input);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.detail).not.toContain("mobile");
  });
});
