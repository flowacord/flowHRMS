import { describe, expect, it } from "vitest";
import { sampleMobile } from "@/lib/users/sample-mobile";

const FORMAT = /^\+91[6-9][0-9]{9}$/; // the users_phone_format CHECK

describe("sampleMobile", () => {
  it("gives +9170000000NN for the first hundred people", () => {
    expect(sampleMobile(0)).toBe("+917000000000");
    expect(sampleMobile(1)).toBe("+917000000001");
    expect(sampleMobile(99)).toBe("+917000000099");
  });

  it("extends in the same block past a hundred, never reusing a number", () => {
    expect(sampleMobile(100)).toBe("+917000000100");
    expect(sampleMobile(9999)).toBe("+917000009999");
    const seen = new Set<string>();
    for (let i = 0; i < 20000; i++) seen.add(sampleMobile(i));
    expect(seen.size).toBe(20000);
  });

  it("always matches the database format", () => {
    for (const i of [0, 7, 99, 100, 12345, 999_999_999]) expect(sampleMobile(i)).toMatch(FORMAT);
  });

  it("refuses an index that is not a whole number in range", () => {
    for (const bad of [-1, 1.5, Number.NaN, 1_000_000_000]) expect(() => sampleMobile(bad)).toThrow();
  });
});
