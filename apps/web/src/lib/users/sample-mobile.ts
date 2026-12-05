/**
 * Made-up mobile numbers for seeds, sample data and test fixtures. They sit
 * in one block, +9170000000NN, matching the live sample block; past 100
 * people the same block simply runs on (+91700000NNNN, and so on). The first
 * digit after +91 is always 7, so every number passes the users_phone_format
 * CHECK (^\+91[6-9][0-9]{9}$). Never a real person's number.
 */
export function sampleMobile(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= 1_000_000_000) {
    throw new Error("sampleMobile: index must be a whole number from 0 to 999999999.");
  }
  return `+91${String(7_000_000_000 + index)}`;
}
