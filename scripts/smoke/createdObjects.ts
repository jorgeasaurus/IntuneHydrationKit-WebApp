/**
 * Records the objects that a run created, from the Graph requests themselves: every successful
 * POST to a top-level collection (direct or inside a $batch) that answers with an id, and every
 * object that GraphClient found after a create whose response was lost (`recordRecovered`, its
 * onCreateRecovered callback). An object that the same run deleted again with a successful DELETE
 * (the cleanup after a failed Win32 upload) is removed; after a 404 it stays, because a new app can
 * answer 404 before Intune lists it. The DELETE URL of an object is its collection URL plus its id.
 */
import type { OnCreateRecovered } from "@/lib/graph/client";
import { GRAPH_COLLECTIONS, type GraphCollection } from "./collections";

const GRAPH_URL = /^https:\/\/graph\.microsoft\.com\/(v1\.0|beta)(\/[^?]*)/;

export interface CreatedObjectRecord {
  collection: GraphCollection;
  id: string;
  rawName: string | null;
  /** The Graph URL that a DELETE of the object uses. */
  url: string;
}

interface SubRequest {
  id: string;
  method: string;
  url: string;
  body?: unknown;
}

function asCollection(path: string): GraphCollection | undefined {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return GRAPH_COLLECTIONS.find((collection) => collection === normalized);
}

function nameOf(...bodies: unknown[]): string | null {
  for (const body of bodies) {
    const { displayName, name } = (body ?? {}) as { displayName?: unknown; name?: unknown };
    if (typeof displayName === "string" && displayName) return displayName;
    if (typeof name === "string" && name) return name;
  }
  return null;
}

function parseJson(text: unknown): unknown {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export interface CreatedObjectRecorder {
  fetch: typeof fetch;
  created: () => CreatedObjectRecord[];
  recordRecovered: OnCreateRecovered;
}

export function createCreatedObjectRecorder(inner: typeof fetch): CreatedObjectRecorder {
  const created = new Map<string, CreatedObjectRecord>();

  function record(version: string, path: string, id: unknown, ...bodies: unknown[]): void {
    const collection = asCollection(path.split("?")[0]);
    if (!collection || typeof id !== "string") return;
    const url = `https://graph.microsoft.com/${version}${collection}/${id}`;
    created.set(`${collection}/${id}`, { collection, id, rawName: nameOf(...bodies), url });
  }

  function recordCreate(version: string, path: string, requestBody: unknown, status: number, responseBody: unknown): void {
    if (status >= 200 && status < 300) record(version, path, (responseBody as { id?: unknown } | null)?.id, responseBody, requestBody);
  }

  function recordDelete(path: string, status: number): void {
    if (status >= 200 && status < 300) created.delete(path.split("?")[0].replace(/^\/?/, "/"));
  }

  const recorder = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const response = await inner(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const match = GRAPH_URL.exec(url);
    if (!match || (method !== "POST" && method !== "DELETE")) return response;
    const [, version, path] = match;
    if (method === "DELETE") {
      recordDelete(path, response.status);
      return response;
    }
    const responseBody = await response.clone().json().catch(() => undefined);
    if (path !== "/$batch") {
      recordCreate(version, path, parseJson(init?.body), response.status, responseBody);
      return response;
    }
    const requests = (parseJson(init?.body) as { requests?: SubRequest[] } | undefined)?.requests ?? [];
    const responses = (responseBody as { responses?: Array<{ id: string; status: number; body?: unknown }> } | undefined)?.responses ?? [];
    for (const subResponse of responses) {
      const subRequest = requests.find((request) => request.id === subResponse.id);
      if (subRequest?.method.toUpperCase() === "POST") {
        recordCreate(version, subRequest.url, subRequest.body, subResponse.status, subResponse.body);
      } else if (subRequest?.method.toUpperCase() === "DELETE") {
        recordDelete(subRequest.url, subResponse.status);
      }
    }
    return response;
  }) as typeof fetch;

  return {
    fetch: recorder,
    created: () => [...created.values()],
    recordRecovered: (endpoint, version, object) => record(version, endpoint, object.id, object),
  };
}
