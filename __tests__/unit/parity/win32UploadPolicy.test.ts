/**
 * The Win32 upload policy comes from the module manifest through templates/generated/moduleContract.json.
 * `npm run check:templates` compares that file with the module. This test checks the shape that the code reads.
 */
import { describe, expect, it } from "vitest";

import { WIN32_UPLOAD_POLICY } from "@/lib/win32/uploadPolicy";
import moduleContract from "@/templates/generated/moduleContract.json";

describe("WIN32_UPLOAD_POLICY", () => {
  it("is the win32Upload block of the module contract", () => {
    expect(WIN32_UPLOAD_POLICY).toEqual(moduleContract.win32Upload);
  });

  it("has exactly the keys that the upload code reads, with their types", () => {
    const policy = WIN32_UPLOAD_POLICY;
    expect(Object.keys(policy).sort()).toEqual([
      "appAttempts",
      "appRemovalWaitDelaysMs",
      "contentNotCommittedMessage",
      "renewalRefusedMessage",
      "sameUrlAuthRetries",
      "sameUrlAuthRetryDelayMs",
      "terminalStateSuffixes",
    ]);
    expect(policy.terminalStateSuffixes.length).toBeGreaterThan(0);
    expect(policy.terminalStateSuffixes.every((suffix) => typeof suffix === "string" && suffix.length > 0)).toBe(true);
    for (const key of ["sameUrlAuthRetries", "sameUrlAuthRetryDelayMs"] as const) {
      expect(Number.isSafeInteger(policy[key]) && policy[key] >= 0, key).toBe(true);
    }
    expect(Number.isSafeInteger(policy.appAttempts) && policy.appAttempts >= 1).toBe(true);
    expect(policy.appRemovalWaitDelaysMs.length).toBeGreaterThan(0);
    expect(policy.appRemovalWaitDelaysMs.every((delay) => Number.isSafeInteger(delay) && delay >= 0)).toBe(true);
    for (const key of ["renewalRefusedMessage", "contentNotCommittedMessage"] as const) {
      expect(policy[key].trim().length, key).toBeGreaterThan(0);
    }
  });
});
