import { describe, expect, it } from "vitest";

import {
  OUTCOME_UNKNOWN_NO_NAME,
  OUTCOME_UNKNOWN_NOT_FOUND,
  OUTCOME_UNKNOWN_UNVERIFIED,
  canResendCreateIfAbsent,
  decideUnknownCreate,
} from "@/lib/graph/client";
import { MAX_RETRIES, RunCancelledError } from "@/lib/utils/retry";

const BODY = { displayName: "[IHD] Group A" };
const ABSENT = { read: true, found: undefined } as const;

function httpError(status: number, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(`[${status}] Graph error`), { status, ...extra });
}

describe("decideUnknownCreate", () => {
  it("resends only a named 503 create with retries remaining that is absent in the tenant", () => {
    for (let retriesUsed = 0; retriesUsed < MAX_RETRIES; retriesUsed++) {
      expect(decideUnknownCreate({ error: httpError(503), body: BODY, retriesUsed, tenant: ABSENT })).toEqual({
        action: "resend",
      });
    }
  });

  it("returns the object when the tenant has it, for every error and retry count", () => {
    const found = { id: "group-a" };
    for (const error of [httpError(503), httpError(500), new TypeError("Failed to fetch")]) {
      expect(
        decideUnknownCreate({ error, body: BODY, retriesUsed: MAX_RETRIES, tenant: { read: true, found } })
      ).toEqual({ action: "recovered", object: found });
    }
  });

  it.each([
    ["500", httpError(500)],
    ["502", httpError(502)],
    ["504", httpError(504)],
    ["a network error", new TypeError("Failed to fetch")],
    ["a cancel", new RunCancelledError()],
    ["a sign-in error with status 503", httpError(503, { name: "AuthSessionExpiredError" })],
  ])("does not resend after %s", (_name, error) => {
    expect(canResendCreateIfAbsent(error, BODY, 0)).toBe(false);
    expect(decideUnknownCreate({ error, body: BODY, retriesUsed: 0, tenant: ABSENT })).toMatchObject({
      action: "fail",
      error: { message: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) },
    });
  });

  it("does not resend when the retries are used", () => {
    expect(
      decideUnknownCreate({ error: httpError(503), body: BODY, retriesUsed: MAX_RETRIES, tenant: ABSENT })
    ).toMatchObject({ action: "fail", error: { message: expect.stringContaining(OUTCOME_UNKNOWN_NOT_FOUND) } });
  });

  it.each([
    ["the tenant could not be read", BODY, { read: false } as const, OUTCOME_UNKNOWN_UNVERIFIED],
    ["the body has no name", { description: "d" }, ABSENT, OUTCOME_UNKNOWN_NO_NAME],
    ["the body has no name and the tenant could not be read", { description: "d" }, { read: false } as const, OUTCOME_UNKNOWN_NO_NAME],
  ])("does not resend and gives the reason when %s", (_name, body, tenant, note) => {
    expect(decideUnknownCreate({ error: httpError(503), body, retriesUsed: 0, tenant })).toMatchObject({
      action: "fail",
      error: { status: 503, message: expect.stringContaining(note) },
    });
  });
});
