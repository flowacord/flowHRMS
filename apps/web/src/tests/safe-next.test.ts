import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/auth/safe-next";

describe("where sign-in sends you next", () => {
  it("keeps a path on this site, with its query and fragment", () => {
    expect(safeNextPath("/account/privacy")).toBe("/account/privacy");
    expect(safeNextPath("/admin/attendance?date=2026-10-28#late")).toBe("/admin/attendance?date=2026-10-28#late");
    expect(safeNextPath("/")).toBe("/");
  });

  it("falls back when there is nothing to follow", () => {
    expect(safeNextPath(null)).toBe("/");
    expect(safeNextPath(undefined)).toBe("/");
    expect(safeNextPath("")).toBe("/");
    expect(safeNextPath(null, "/home")).toBe("/home");
  });

  it("never leaves the site", () => {
    for (const next of [
      "https://evil.example",
      "//evil.example",
      "//evil.example/sign-in",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "\\\\evil.example",
      "javascript:alert(1)",
      "evil.example",
      " /account",
    ]) {
      expect(safeNextPath(next), next).toBe("/");
    }
  });

  it("leaves an encoded slash as part of a path here", () => {
    expect(safeNextPath("/%2F%2Fevil.example")).toBe("/%2F%2Fevil.example");
  });
});
