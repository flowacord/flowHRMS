import { describe, expect, it } from "vitest";
import { DEFAULT_TRIAL_SETTINGS, normaliseTrialSettings } from "@/lib/platform/trial-defaults";
import { DEFAULT_TRIAL_DAYS } from "@/lib/platform/trial-length";

describe("new free trial length", () => {
  it("is 7 days when nothing is saved in /platform/settings", () => {
    expect(DEFAULT_TRIAL_DAYS).toBe(7);
    expect(DEFAULT_TRIAL_SETTINGS.days).toBe(7);
    expect(normaliseTrialSettings(undefined).days).toBe(7);
    expect(normaliseTrialSettings({ days: 0 }).days).toBe(7);
  });

  it("uses the length Flowacord saved, when it is valid", () => {
    expect(normaliseTrialSettings({ days: 14 }).days).toBe(14);
  });
});
