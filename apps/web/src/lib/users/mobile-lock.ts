import type { Prisma } from "@/generated/prisma/client";

/**
 * The one way to change a person's mobile number.
 *
 * The database refuses any change of users.phone (trigger users_phone_lock)
 * unless the transaction has declared a reason. This declares it with
 * set_config(..., is_local = true), so it lasts for this transaction only
 * and cannot leak to other work on a pooled connection.
 *
 * Pass the transaction client, never the shared one: outside a transaction
 * the setting would not be tied to the update that follows it.
 */
export async function withMobileChangeAllowance<T>(
  tx: Prisma.TransactionClient,
  reason: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (!reason.trim()) throw new Error("A reason is required to change a mobile number.");
  await tx.$executeRaw`SELECT set_config('flowhrms.mobile_change', ${reason}, true)`;
  return fn();
}
