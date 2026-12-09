import { vi } from "vitest";

import type { ExecutionContext } from "@/lib/hydration/types";

type CachedItem = { id?: string } & Record<string, unknown>;

export interface LatencyGraphClient {
  client: ExecutionContext["client"];
  /** Highest number of GET requests that were in progress at the same time. */
  maxInFlight: () => number;
  /** Highest number of DELETE requests that were in progress at the same time. */
  maxDeletesInFlight: () => number;
  /** Endpoints of the GET requests, in the order that they started. */
  getEndpoints: string[];
  /** Endpoints of the DELETE requests, in the order that they started. */
  deleteEndpoints: string[];
}

/**
 * A Graph client fake for the delete resolver. A GET of an object reads the object by ID from
 * `objects`, and a GET of ".../assignments" gives `assignments(endpoint)` (default: none). Each
 * GET and each DELETE waits a random time, so the requests complete in a different order than they started.
 * `fail(endpoint)` can give an error to throw for a GET.
 */
export function createLatencyGraphClient(options: {
  objects: () => CachedItem[];
  assignments?: (endpoint: string) => unknown[];
  fail?: (endpoint: string) => Error | undefined;
  maxDelayMs?: number;
}): LatencyGraphClient {
  let inFlight = 0;
  let maxInFlight = 0;
  const getEndpoints: string[] = [];
  const deleteEndpoints: string[] = [];
  let deletesInFlight = 0;
  let maxDeletesInFlight = 0;
  const maxDelayMs = options.maxDelayMs ?? 4;
  const randomDelay = () => new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * (maxDelayMs + 1))));

  const get = vi.fn(async (endpoint: string) => {
    getEndpoints.push(endpoint);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await randomDelay();
      const error = options.fail?.(endpoint);
      if (error) throw error;
      if (endpoint.endsWith("/assignments")) return { value: options.assignments?.(endpoint) ?? [] };
      const id = endpoint.split("/").pop();
      const object = options.objects().find((item) => item.id === id);
      if (!object) throw Object.assign(new Error("[404] ResourceNotFound"), { status: 404 });
      return object;
    } finally {
      inFlight--;
    }
  });

  const client = {
    get,
    delete: vi.fn(async (endpoint: string) => {
      deleteEndpoints.push(endpoint);
      deletesInFlight++;
      maxDeletesInFlight = Math.max(maxDeletesInFlight, deletesInFlight);
      try {
        await randomDelay();
      } finally {
        deletesInFlight--;
      }
    }),
    post: vi.fn(),
    patch: vi.fn(),
    getCollection: vi.fn(),
  } as unknown as ExecutionContext["client"];

  return {
    client,
    maxInFlight: () => maxInFlight,
    maxDeletesInFlight: () => maxDeletesInFlight,
    getEndpoints,
    deleteEndpoints,
  };
}
