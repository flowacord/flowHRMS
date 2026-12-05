/**
 * settleOvertimeQuietly (final review I4): the whole company is settled,
 * and a failure is logged with "[overtime]", never thrown, so the
 * Overtime page, the phone's lists and payroll keep working.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ settle: vi.fn() }));
vi.mock("@/lib/attendance/auto-checkout", () => ({ settleAutoCheckOuts: h.settle }));

import { settleOvertimeQuietly } from "@/lib/overtime/settle";

beforeEach(() => {
  h.settle.mockReset();
});

describe("settleOvertimeQuietly", () => {
  it("settles the whole company (no person given)", async () => {
    h.settle.mockResolvedValue([]);
    const now = new Date("2026-12-05T18:00:00.000Z");
    await settleOvertimeQuietly("t1", "Asia/Kolkata", now);
    expect(h.settle).toHaveBeenCalledWith({ tenantId: "t1", timezone: "Asia/Kolkata", now });
  });

  it("logs a failure and carries on", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.settle.mockRejectedValue(new Error("database away"));
    await expect(settleOvertimeQuietly("t1", "Asia/Kolkata")).resolves.toBeUndefined();
    expect(spy.mock.calls[0][0]).toContain("[overtime]");
    spy.mockRestore();
  });
});
