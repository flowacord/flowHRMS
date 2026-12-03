import "server-only";

import { getPolicy, getPolicyVersion } from "@/lib/policies";
import { DEFAULT_FIELD_VISITS_POLICY, normalizeFieldVisitsPolicy, type FieldVisitsPolicy } from "./policy";

export interface PublishedFieldVisitsPolicy {
  policy: FieldVisitsPolicy;
  version: number;
}

/** The rules in force before a company publishes its own: version 0. */
export const DEFAULT_RULES_VERSION = 0;

/**
 * The company's field visit rules: the published version, or the default
 * rules (version 0) until it publishes its own (owner, 3 Dec 2026). Turning
 * the module on is enough to start recording; there is no Publish step
 * first. Trips record the version they started under, so 0 marks the
 * default rules. Never null (the type stays nullable for callers' sake).
 */
export async function loadFieldVisitsPolicy(
  tenantId: string,
): Promise<PublishedFieldVisitsPolicy | null> {
  const raw = await getPolicy<unknown>(tenantId, "field_visits");
  if (!raw) return { policy: DEFAULT_FIELD_VISITS_POLICY, version: DEFAULT_RULES_VERSION };
  const version = await getPolicyVersion(tenantId, "field_visits");
  return { policy: normalizeFieldVisitsPolicy(raw), version };
}
