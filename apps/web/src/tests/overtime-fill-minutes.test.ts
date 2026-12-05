/**
 * fillApprovedMinutes (the self-heal for an approved request that was
 * finished without minutes) never overwrites minutes an approver has set:
 * it reads only requests with no minutes, and its write is guarded by the
 * same condition, so an approval landing in between wins.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn(), recordSystemAuditEvent: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notify: {} }));
vi.mock("@/lib/actions/service", () => ({ raiseActionRequest: vi.fn(), resolveActionRequest: vi.fn() }));
vi.mock("@/lib/policies", () => ({ getPolicy: vi.fn(async () => ({})), getPolicyVersion: vi.fn(async () => 1) }));
vi.mock("@/lib/attendance/service", () => ({ loadAttendancePolicyMeta: vi.fn(async () => ({ radiusM: 100, version: 1 })) }));
vi.mock("@/lib/authz/entitlements", () => ({ loadEntitlements: vi.fn(async () => ({ modules: {}, features: {}, userExceptions: {} })) }));

const h = vi.hoisted(() => ({
  request: null as Record<string, unknown> | null,
  findFirst: vi.fn(),
  updateMany: vi.fn(async (..._a: unknown[]) => ({ count: 0 })),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    overtimeRequest: { findFirst: h.findFirst, updateMany: h.updateMany },
    tenantMembership: { findFirst: vi.fn(async () => ({ overtimeRatePerHour: null })) },
  }),
}));

import { fillApprovedMinutes } from "@/lib/overtime/service";

beforeEach(() => {
  h.findFirst.mockReset();
  h.updateMany.mockClear();
});

describe("fillApprovedMinutes", () => {
  it("does nothing to a request whose approver already set the minutes", async () => {
    // The read asks for approvedMinutes: null, so a request with minutes is not found.
    h.findFirst.mockResolvedValue(null);
    await fillApprovedMinutes("t1", "req1");
    expect(h.findFirst.mock.calls[0]![0]).toMatchObject({
      where: { id: "req1", tenantId: "t1", status: "APPROVED", approvedMinutes: null },
    });
    expect(h.updateMany).not.toHaveBeenCalled();
  });

  it("its write is conditional on there still being no minutes, so an approval in between is kept", async () => {
    h.findFirst.mockResolvedValue({ membershipId: "m1", insideMinutes: 90 });
    await fillApprovedMinutes("t1", "req1");
    expect(h.updateMany).toHaveBeenCalledTimes(1);
    expect(h.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: "req1", tenantId: "t1", status: "APPROVED", approvedMinutes: null },
      data: { approvedMinutes: 90 },
    });
  });
});
