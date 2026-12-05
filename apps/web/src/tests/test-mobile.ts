import { createHash, randomInt } from "node:crypto";
import { sampleMobile } from "@/lib/users/sample-mobile";

/**
 * A made-up mobile number for a throwaway test user, inside the sample block
 * (+91700...). Every user now needs one, and it is unique in the database,
 * so parallel tests must never share one: a random start per process plus a
 * counter. Index 0 to 99,999,999 is left alone for the sample-data script.
 */
let mobileCounter = 0;
const mobileStart = 100_000_000 + randomInt(0, 800_000_000);
export function uniqueTestMobile(): string {
  return sampleMobile(mobileStart + mobileCounter++);
}

/**
 * The same, but stable for a tag: a fixed person is kept between runs, so
 * the number must come out the same each time (the lock trigger refuses to
 * change it afterwards).
 */
export function fixedMobile(tag: string): string {
  const n = createHash("sha256").update(`fixed-mobile:${tag}`).digest().readUInt32BE(0);
  return sampleMobile(100_000_000 + (n % 800_000_000));
}
