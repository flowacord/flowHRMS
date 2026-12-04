import "server-only";

/**
 * Finish an overtime request once its punch has been closed. Task 5 replaces
 * this stub with the real work (presence tally, notifications).
 */
export async function finishOvertime(
  tenantId: string,
  requestId: string,
  toAt: Date,
  closedBy: "PERSON" | "CUTOFF",
): Promise<void> {
  void tenantId;
  void requestId;
  void toAt;
  void closedBy;
  throw new Error("not implemented");
}
