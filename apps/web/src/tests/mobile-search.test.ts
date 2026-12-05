import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  mobileSearchDigits,
  mobileSearchUserWhere,
  oneDigitOffPatterns,
  oneDigitOffUserIds,
} from "@/lib/users/mobile-search";

describe("mobileSearchDigits: any way a number is typed", () => {
  it.each([
    ["9876543210", "9876543210"],
    ["98765 43210", "9876543210"],
    ["+91 98765 43210", "9876543210"],
    ["+91-98765-43210", "9876543210"],
    ["(+91) 98765.43210", "9876543210"],
    ["919876543210", "9876543210"],
    ["09876543210", "9876543210"],
    ["098765", "98765"],
    ["+9198765", "98765"],
    ["43210", "43210"],
    ["45", "45"],
  ])("%s → %s", (typed, digits) => {
    expect(mobileSearchDigits(typed)).toBe(digits);
  });

  it.each([["Ravi"], ["EMP-0042"], ["ravi@x.in"], ["4"], ["+91"], ["0"], [""], ["   "]])(
    "%s is not a number search",
    (typed) => {
      expect(mobileSearchDigits(typed)).toBeNull();
    },
  );

  it("keeps at most 10 digits", () => {
    expect(mobileSearchDigits("98765432109999")).toBe("9876543210");
  });
});

describe("mobileSearchUserWhere", () => {
  it("two digits match the end of the number (what the masked list shows)", () => {
    expect(mobileSearchUserWhere("45")).toEqual({ phone: { endsWith: "45" } });
  });
  it("three or more digits match anywhere in the number", () => {
    expect(mobileSearchUserWhere("765")).toEqual({ phone: { contains: "765" } });
  });
});

describe("oneDigitOffPatterns", () => {
  it("is empty below 7 digits", () => {
    expect(oneDigitOffPatterns("987654")).toEqual([]);
  });
  it("puts a one-character wildcard at each position", () => {
    expect(oneDigitOffPatterns("9876543")).toEqual([
      "%_876543%",
      "%9_76543%",
      "%98_6543%",
      "%987_543%",
      "%9876_43%",
      "%98765_3%",
      "%987654_%",
    ]);
  });
  it("a full number gets 10 patterns", () => {
    expect(oneDigitOffPatterns("9876543210")).toHaveLength(10);
  });
});

describe("oneDigitOffUserIds", () => {
  it("asks the database only inside the company, with the patterns", async () => {
    const queryRaw = vi.fn(async (..._args: unknown[]) => [{ id: "u1" }, { id: "u2" }]);
    const ids = await oneDigitOffUserIds({ $queryRaw: queryRaw } as never, "9876543210", "t-1");
    expect(ids).toEqual(["u1", "u2"]);
    const [strings, ...values] = queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = Array.from(strings).join("?").replace(/\s+/g, " ");
    expect(sql).toContain("LIKE ANY");
    expect(sql).toContain('m."tenantId" = ?::uuid');
    expect(values).toContain("t-1");
    expect(values).toContainEqual(oneDigitOffPatterns("9876543210"));
  });

  it("does not query for short input", async () => {
    const queryRaw = vi.fn();
    expect(await oneDigitOffUserIds({ $queryRaw: queryRaw } as never, "98765", "t-1")).toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("returns nothing (never throws) when the query fails", async () => {
    const queryRaw = vi.fn(async () => {
      throw new Error("boom");
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await oneDigitOffUserIds({ $queryRaw: queryRaw } as never, "9876543210", "t-1")).toEqual([]);
    log.mockRestore();
  });
});
