import { beforeEach, describe, expect, it } from "vitest";
import { notifySignOut } from "@/lib/auth/sessionEvents";
import {
  beginExecution,
  forceResetExecutionSessionForTests,
  getExecutionState,
} from "@/lib/hydration/executionStateStore";

describe("executionStateStore sign-out integration", () => {
  beforeEach(() => {
    forceResetExecutionSessionForTests();
  });

  it("resets execution state when sign-out event fires", () => {
    const runId = beginExecution({
      tenantId: "tenant-1",
      homeAccountId: "account-1",
      operationMode: "create",
      isPreview: false,
      selectedObjectCount: 3,
    });
    expect(runId).not.toBeNull();
    expect(getExecutionState().phase).toBe("building");

    notifySignOut();

    expect(getExecutionState().phase).toBe("cancelling");
    expect(getExecutionState().configuration).toBeNull();
  });
});
