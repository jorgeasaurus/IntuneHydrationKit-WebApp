/**
 * The log lines of the Win32 create and delete lookups. A failed lookup in a live run must say
 * how many Win32 apps each read saw, how many had the name, and how many had the kit markers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExecutionContext } from "@/lib/hydration/types";
import type { HydrationTask } from "@/types/hydration";

const { mockGetWin32LobApps } = vi.hoisted(() => ({ mockGetWin32LobApps: vi.fn() }));

vi.mock("@/lib/graph/win32Apps", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/graph/win32Apps")>();
  return { ...original, getWin32LobApps: mockGetWin32LobApps };
});

import { executeWin32AppTask } from "@/lib/hydration/taskExecutors/win32AppTask";
import { HYDRATION_MARKER } from "@/lib/utils/hydrationMarker";
import { SEVEN_ZIP_WIN32_APP } from "@/templates/win32Apps";

const NAME = SEVEN_ZIP_WIN32_APP.displayName;
const DELETE_LINE = /^\[Win32\] Delete lookup for "(.+)" \(read (\d) of 4\): (\d+) Win32 apps, (\d+) name matches, (\d+) owned, result (found|blocked|notFound)\.$/;
const SUMMARY_LINE = /^\[Win32\] Delete lookup for "(.+)": (blocked|notFound) after (\d) reads\. Last read: (\d+) Win32 apps, (\d+) name matches, (\d+) owned\.$/;
const CREATE_LINE = /^\[Win32\] Create lookup for "(.+)": (\d+) Win32 apps, (\d+) name matches, result (exists|absent)\.$/;

const otherApp = { id: "other-app", displayName: "Google Chrome - [IHD]" };
const ownedApp = { id: "owned-app", displayName: NAME, description: HYDRATION_MARKER, notes: SEVEN_ZIP_WIN32_APP.notes };

function task(operation: HydrationTask["operation"]): HydrationTask {
  return { id: "task-1", category: "win32Apps", operation, itemName: NAME, status: "pending" };
}

/** A client that answers a read by ID from the apps, the assignments with an empty list, and a 404 otherwise. */
function createContext(apps: Array<{ id: string } & Record<string, unknown>>, isPreview = false): ExecutionContext {
  return {
    client: {
      delete: vi.fn(),
      get: vi.fn(async (url: string) => {
        if (url.endsWith("/assignments")) return { value: [] };
        const app = apps.find((candidate) => url.endsWith(`/mobileApps/${candidate.id}`));
        if (app) return app;
        throw Object.assign(new Error("Resource not found"), { status: 404 });
      }),
    } as unknown as ExecutionContext["client"],
    operationMode: "delete",
    isPreview,
    stopOnFirstError: false,
  };
}

async function runTask(operation: HydrationTask["operation"], apps: Array<{ id: string } & Record<string, unknown>>, isPreview = false) {
  mockGetWin32LobApps.mockResolvedValue(apps);
  vi.useFakeTimers();
  const resultPromise = executeWin32AppTask(task(operation), createContext(apps, isPreview));
  await vi.runAllTimersAsync();
  return resultPromise;
}

describe("Win32 lookup diagnostics", () => {
  let lines: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    lines = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const deleteReads = () => lines.map((line) => DELETE_LINE.exec(line)).filter((match) => match !== null);
  const summaries = () => lines.map((line) => SUMMARY_LINE.exec(line)).filter((match) => match !== null);

  it("reports the counts and notFound when the list has no app with the name", async () => {
    const result = await runTask("delete", [otherApp]);

    expect(result).toMatchObject({ skipped: true, skipKind: "noOp", error: "Not found in tenant" });
    expect(deleteReads().map((match) => match.slice(1))).toEqual(
      [1, 2, 3, 4].map((read) => [NAME, String(read), "1", "0", "0", "notFound"])
    );
    expect(summaries().map((match) => match.slice(1))).toEqual([[NAME, "notFound", "4", "1", "0", "0"]]);
  });

  it("reports blocked when the name match has no kit markers", async () => {
    const result = await runTask("delete", [otherApp, { id: "unowned-app", displayName: NAME, description: "Made by hand" }]);

    expect(result).toMatchObject({ skipped: true, skipKind: "blocked" });
    expect(deleteReads().map((match) => match[6])).toEqual(["blocked", "blocked", "blocked", "blocked"]);
    expect(deleteReads()[3].slice(3, 6)).toEqual(["2", "1", "0"]);
    expect(summaries().map((match) => match.slice(1))).toEqual([[NAME, "blocked", "4", "2", "1", "0"]]);
  });

  it("reports found with one owned app and sends one line for each read", async () => {
    const result = await runTask("delete", [otherApp, ownedApp]);

    expect(result).toMatchObject({ success: true, skipped: false });
    expect(deleteReads().map((match) => match.slice(1))).toEqual([[NAME, "1", "2", "1", "1", "found"]]);
    expect(summaries()).toEqual([]);
  });

  it("reports the create lookup counts with exists or absent", async () => {
    await runTask("create", [otherApp, ownedApp], true);
    await runTask("create", [otherApp], true);

    const creates = lines.map((line) => CREATE_LINE.exec(line)).filter((match) => match !== null);
    expect(creates.map((match) => match.slice(1))).toEqual([
      [NAME, "2", "1", "exists"],
      [NAME, "1", "0", "absent"],
    ]);
  });

  it("logs no notes or description text", async () => {
    const sentinel = "SENTINEL-7f3c";
    await runTask("delete", [{ id: "unowned-app", displayName: NAME, description: sentinel, notes: sentinel }]);
    await runTask("create", [{ ...ownedApp, description: `${HYDRATION_MARKER} ${sentinel}`, notes: `${ownedApp.notes}\n${sentinel}` }], true);

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).not.toContain(sentinel);
  });
});
