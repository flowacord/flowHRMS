import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PHONE_FORMAT_PATTERN } from "@/lib/users/mobile-rules";

describe("mobile number pattern", () => {
  it("is exactly what Postgres must receive, backslash included", () => {
    expect(PHONE_FORMAT_PATTERN).toBe("^\\+91[6-9][0-9]{9}$");
    expect(PHONE_FORMAT_PATTERN).toContain("\\+");
  });

  it("accepts and refuses the right numbers", () => {
    const re = new RegExp(PHONE_FORMAT_PATTERN);
    expect(re.test("+919876543210")).toBe(true);
    expect(re.test("+915876543210")).toBe(false);
    expect(re.test("+9112345")).toBe(false);
    expect(re.test("919876543210")).toBe(false);
  });

  it("matches the pattern in the migration's CHECK", () => {
    const sql = readFileSync(
      join(process.cwd(), "../../prisma/migrations/20261206120000_mobile_identity/migration.sql"),
      "utf8",
    );
    expect(sql).toContain(`phone ~ '${PHONE_FORMAT_PATTERN}'`);
  });

  it("the precheck script passes the pattern as a bound parameter", () => {
    const src = readFileSync(join(process.cwd(), "scripts/mobile-precheck.ts"), "utf8");
    expect(src).toContain("phone ~ ${PHONE_FORMAT_PATTERN}");
    expect(src).not.toMatch(/phone ~ '/);
  });
});
