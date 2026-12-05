import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const state = vi.hoisted(() => ({
  executeRaw: vi.fn(async (..._args: unknown[]) => 2),
}));

vi.mock("@/lib/db", () => ({
  getDb: () => ({ $executeRaw: state.executeRaw }),
}));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdmin: () => null }));
vi.mock("@/lib/users/mobile-change/service", () => ({ dropMobileChangeVotesFor: vi.fn() }));

import { endSessions } from "@/lib/employees/leaving";

/** The SQL text of a tagged-template $executeRaw call, placeholders joined. */
function sqlOf(call: unknown[]): string {
  const strings = call[0] as TemplateStringsArray;
  return Array.from(strings).join("?").replace(/\s+/g, " ").trim();
}

describe("endSessions", () => {
  beforeEach(() => {
    state.executeRaw.mockReset();
    state.executeRaw.mockImplementation(async () => 2);
  });

  it("deletes every Supabase session of that sign-in (refresh tokens go with them)", async () => {
    await endSessions("11111111-2222-3333-4444-555555555555");
    expect(state.executeRaw).toHaveBeenCalledTimes(1);
    const call = state.executeRaw.mock.calls[0];
    expect(sqlOf(call)).toBe("DELETE FROM auth.sessions WHERE user_id = ?::uuid");
    expect(call[1]).toBe("11111111-2222-3333-4444-555555555555");
  });

  it("does nothing without a sign-in", async () => {
    await endSessions(null);
    expect(state.executeRaw).not.toHaveBeenCalled();
  });

  it("never throws, and logs only the error's name and code", async () => {
    const err = Object.assign(new Error("permission denied for table sessions +919876543210"), { code: "P2010" });
    state.executeRaw.mockImplementation(async () => {
      throw err;
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(endSessions("11111111-2222-3333-4444-555555555555")).resolves.toBeUndefined();
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("P2010");
    expect(logged).not.toContain("+919876543210");
    expect(logged).not.toContain("11111111-2222-3333-4444-555555555555");
    log.mockRestore();
  });
});
