import { assertActiveAccountMatches, getAccessToken as getMsalAccessToken } from "@/lib/auth/authUtils";
import { getGraphEndpoint } from "@/lib/graph/endpoints";
import { hasHydrationMarker, isRunVisibleName, namesMatch } from "@/lib/utils/hydrationMarker";
import { GraphResponse } from "@/types/graph";
import { CLOUD_PKI_GRAPH_SCOPES } from "@/types/prerequisites";
import {
  MAX_RETRIES,
  RetryWait,
  RunCancelledError,
  getErrorRetryAfterMs,
  getRetryDelayMs,
  isAuthSessionError,
  isNotProcessedError,
  isOutcomeUnknownError,
  isRetryableError,
  isVerifiedAbsentRetryableError,
  parseRetryAfterMs,
  retryWithBackoff,
} from "@/lib/utils/retry";
import { BatchRequest, BatchResult } from "./batch";
import { parseGraphErrorBody } from "./graphError";

/**
 * Controls that a hydration run attaches to the client.
 */
export interface GraphRunControls {
  /** Wait used for retries and verification reads. Cancel and pause take effect during it. */
  wait: RetryWait;
  /**
   * Called when a token cannot be acquired. The run pauses until the user resumes it.
   * "retry": get the token again and send the request. "stop": throw the session error.
   * "cancelled": the run was cancelled.
   */
  onAuthSessionLost?: (error: Error) => Promise<"retry" | "stop" | "cancelled">;
}

/** An object that a create request made, found by name. */
export type FoundObject = { id: string } & Record<string, unknown>;

/**
 * Decides whether a tenant object with the name of a create is the object that the create made.
 * The default takes a name with the run prefix (any name outside strict prefix mode).
 */
export type IsCreatedObject = (object: FoundObject) => boolean;

/**
 * False when a tenant object with the name of a create is certainly another object: it has another
 * `@odata.type`, or a description or notes without the hydration marker that the body has. A list can
 * leave these fields out, so a missing field proves nothing. The same rule as the PowerShell module
 * (Resolve-HydrationUnknownCreate).
 */
function canBeCreatedObject(object: FoundObject, body: unknown): boolean {
  const sent = (body ?? {}) as Record<string, unknown>;
  const typeOf = (record: Record<string, unknown>) => String(record["@odata.type"] ?? "").toLowerCase();
  if (typeOf(sent) && typeOf(object) && typeOf(sent) !== typeOf(object)) return false;
  const texts = (record: Record<string, unknown>) =>
    [record.description, record.notes].filter((text): text is string => typeof text === "string" && text !== "");
  const isTagged = (record: Record<string, unknown>) => texts(record).some((text) => hasHydrationMarker(text));
  return !isTagged(sent) || isTagged(object) || texts(object).length === 0;
}

/** Called with each object that a create made and that the client found after a lost response. */
export type OnCreateRecovered = (endpoint: string, version: "v1.0" | "beta", object: FoundObject) => void;

/**
 * How the client gets its access token: from MSAL for the account confirmed in the
 * wizard, or from a token provider (code that runs without MSAL, for example a script
 * with an app-only token). With a provider, the MSAL account is not checked.
 */
export type GraphClientOptions =
  | { tenantId: string; homeAccountId: string }
  | { getToken: () => Promise<string> };

/** Per-request timeout for standard Microsoft Graph calls. */
export const GRAPH_REQUEST_TIMEOUT_MS = 30_000;
/** Per-request timeout for Microsoft Graph $batch calls (up to 20 sub-requests). */
export const GRAPH_BATCH_TIMEOUT_MS = 60_000;
/** Maximum pages followed via @odata.nextLink in a single getCollection call. */
export const MAX_COLLECTION_PAGES = 200;

/**
 * Validates a Microsoft Graph `@odata.nextLink` URL before sending Bearer auth to it.
 * Rejects non-HTTPS, malformed, credential-bearing, or cross-origin links.
 */
export function validateGraphNextLink(
  nextLink: string,
  baseUrl: string = getGraphEndpoint()
): string {
  let parsedNext: URL;
  try {
    parsedNext = new URL(nextLink);
  } catch {
    throw new Error("Invalid @odata.nextLink URL returned by Microsoft Graph.");
  }

  const expectedOrigin = new URL(baseUrl).origin;
  if (
    parsedNext.protocol !== "https:" ||
    parsedNext.origin !== expectedOrigin ||
    parsedNext.username !== "" ||
    parsedNext.password !== ""
  ) {
    throw new Error(
      `Untrusted @odata.nextLink origin "${parsedNext.origin}"; expected "${expectedOrigin}".`
    );
  }

  return nextLink;
}

/**
 * Waits before each read that verifies a write with an unknown outcome. A new object
 * can take a few seconds to appear in its collection.
 */
const VERIFY_READ_DELAYS_MS = [3000, 5000];

export const OUTCOME_UNKNOWN_NOT_FOUND =
  "Outcome unknown. The object was not found in the tenant after the error, so the request was not sent again. Run the hydration again to create it.";
export const OUTCOME_UNKNOWN_UNVERIFIED =
  "Outcome unknown. The tenant could not be read to verify the result, so the request was not sent again. Run the hydration again to verify.";
export const OUTCOME_UNKNOWN_NO_NAME =
  "Outcome unknown. The object has no name to look for in the tenant, so the request was not sent again. Check the tenant before you run the hydration again.";

/**
 * Name property and value of the object that a create body describes.
 */
export function getCreateName(body: unknown): { key: "name" | "displayName"; value: string } | undefined {
  const record = body as { name?: unknown; displayName?: unknown } | null;
  if (typeof record?.name === "string" && record.name) return { key: "name", value: record.name };
  if (typeof record?.displayName === "string" && record.displayName) {
    return { key: "displayName", value: record.displayName };
  }
  return undefined;
}

type ErrorWithGraphMetadata = Error & {
  status?: unknown;
  code?: unknown;
  retryAfterMs?: unknown;
};

/**
 * Copy of an error with a note added to the message. Status and code stay the same.
 */
export function addErrorNote(error: unknown, note: string): Error {
  const base: ErrorWithGraphMetadata = error instanceof Error ? error : new Error(String(error));
  const result: ErrorWithGraphMetadata = new Error(`${base.message} (${note})`);
  for (const key of ["status", "code", "retryAfterMs"] as const) {
    const value = base[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * True when a create with an unknown outcome can be sent again if the tenant then shows
 * that the object is absent: a 503 that is not a cancel or sign-in error, with retries
 * remaining and a name to look for. `retriesUsed` is the number of resends before this error.
 */
export function canResendCreateIfAbsent(error: unknown, body: unknown, retriesUsed: number): boolean {
  return (
    isVerifiedAbsentRetryableError(error) && retriesUsed < MAX_RETRIES && getCreateName(body) !== undefined
  );
}

/** What to do with a create that has an unknown outcome, after the tenant read. */
export type UnknownCreateDecision =
  | { action: "recovered"; object: FoundObject }
  | { action: "resend" }
  | { action: "fail"; error: Error };

/**
 * The one rule for a create with an unknown outcome, used by GraphClient.postCreate and by the
 * batch executor. A resend is safe only if the caller did these steps in this order: wait the
 * retry backoff, read the tenant, and then check for cancel or pause before the resend. A read
 * before the wait can miss an object that appears during the wait.
 */
export function decideUnknownCreate(create: {
  error: unknown;
  body: unknown;
  retriesUsed: number;
  /** Result of the tenant read after the backoff. `read: false` means that the tenant could not be read. */
  tenant: { read: true; found: FoundObject | undefined } | { read: false };
}): UnknownCreateDecision {
  const { error, body, retriesUsed, tenant } = create;
  if (tenant.read && tenant.found) return { action: "recovered", object: tenant.found };
  if (!getCreateName(body)) return { action: "fail", error: addErrorNote(error, OUTCOME_UNKNOWN_NO_NAME) };
  if (!tenant.read) {
    return { action: "fail", error: addErrorNote(error, OUTCOME_UNKNOWN_UNVERIFIED) };
  }
  if (canResendCreateIfAbsent(error, body, retriesUsed)) return { action: "resend" };
  return { action: "fail", error: addErrorNote(error, OUTCOME_UNKNOWN_NOT_FOUND) };
}

/** True for a Graph 404, or a 400 that says ResourceNotFound. */
export function isNotFoundError(error: unknown): boolean {
  const { status, message } = (error ?? {}) as { status?: number; message?: string };
  return status === 404 || (status === 400 && /resourcenotfound/i.test(message ?? ""));
}

/**
 * Microsoft Graph API client with retry logic
 */
export class GraphClient {
  private baseUrl: string;
  private readonly options: GraphClientOptions | undefined;
  private runControls: GraphRunControls | undefined;

  constructor(
    options?: GraphClientOptions,
    private readonly onBatchDispatch?: (requests: BatchRequest[]) => void,
    private readonly onCreateRecovered?: OnCreateRecovered
  ) {
    this.baseUrl = getGraphEndpoint();
    this.options = options;
  }

  /**
   * Attach the controls of a hydration run, or remove them with undefined.
   */
  setExecutionControls(controls: GraphRunControls | undefined): void {
    this.runControls = controls;
  }

  /** Waits through the run controls when they are attached, so cancel and pause apply. "cancelled" when the run was cancelled. */
  wait(ms: number): Promise<"completed" | "cancelled"> {
    if (this.runControls) return this.runControls.wait(ms);
    if (ms <= 0) return Promise.resolve("completed");
    return new Promise((resolve) => setTimeout(() => resolve("completed"), ms));
  }

  /** True when the client gets its token from a token provider instead of MSAL. */
  get hasTokenProvider(): boolean {
    return this.options !== undefined && "getToken" in this.options;
  }

  /**
   * Get the access token that the client sends: from the token provider, or from MSAL
   * after the active account is checked against the expected account.
   */
  async getAccessToken(extraScopes?: readonly string[]): Promise<string> {
    const options = this.options;
    if (options && "getToken" in options) return options.getToken();
    if (options) assertActiveAccountMatches(options.tenantId, options.homeAccountId);
    return extraScopes?.length ? getMsalAccessToken(extraScopes) : getMsalAccessToken();
  }

  /**
   * Additional Graph scopes required only for specific workload endpoints.
   * Cloud PKI certification authority endpoints require DeviceManagementCloudCA.ReadWrite.All.
   */
  private extraScopesForUrl(url: string): readonly string[] | undefined {
    const base = `${this.baseUrl}/`;
    if (!url.startsWith(base)) return undefined;
    const pathname = url.slice(base.length).split(/[?#]/, 1)[0] ?? "";
    if (/^(?:v1\.0|beta)\/deviceManagement\/cloudCertificationAuthority(?:\/|$)/i.test(pathname)) {
      return CLOUD_PKI_GRAPH_SCOPES;
    }
    return undefined;
  }

  /**
   * Get authorization headers with access token.
   * When the token cannot be acquired during a run, the run decides what to do.
   * No request was sent at that point, so the same request can be sent after recovery.
   */
  private async getHeaders(extraScopes?: readonly string[]): Promise<HeadersInit> {
    for (;;) {
      try {
        const token = await this.getAccessToken(extraScopes);
        return {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "client-request-id": crypto.randomUUID(),
        };
      } catch (error) {
        const onAuthSessionLost = this.runControls?.onAuthSessionLost;
        if (!isAuthSessionError(error) || !onAuthSessionLost) throw error;
        const decision = await onAuthSessionLost(error);
        if (decision === "cancelled") throw new RunCancelledError();
        if (decision === "stop") throw error;
      }
    }
  }

  /**
   * Handle Graph API errors
   * Handles both standard Graph API error format and Intune-specific error format
   */
  private async handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
      let errorMessage = `Graph API error: ${response.status} ${response.statusText}`;
      let errorCode: string | undefined;

      try {
        const responseText = await response.text();
        if (responseText) {
          const parsed = parseGraphErrorBody(JSON.parse(responseText));
          if (parsed.message) {
            errorMessage = parsed.message;
          }
          if (parsed.code) {
            errorCode = parsed.code;
          }

          // Log full error for debugging
          console.error("[GraphClient] Full error response:", responseText);
        }
      } catch (parseError) {
        // Non-JSON error bodies (such as HTML gateway pages) keep the HTTP status message.
        console.debug("[GraphClient] Could not parse error response JSON:", parseError);
      }

      // Always include status code in error message for proper error handling
      const error = new Error(`[${response.status}] ${errorMessage}`) as Error & {
        status: number;
        code?: string;
        retryAfterMs?: number;
      };
      error.status = response.status;

      if (errorCode) {
        error.code = errorCode;
      }

      // Retry-After is honoured on 429 and 503 responses
      if (response.status === 429 || response.status === 503) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get("Retry-After"));
        if (retryAfterMs !== undefined) {
          error.retryAfterMs = retryAfterMs;
        }
      }

      throw error;
    }

    // Handle 204 No Content or 201 Created with empty body
    if (response.status === 204) {
      return {} as T;
    }

    // Check Content-Length header or try to parse body safely
    const contentLength = response.headers.get("Content-Length");
    if (contentLength === "0") {
      return {} as T;
    }

    // Try to read the response text first to handle empty bodies
    const responseText = await response.text();
    if (!responseText || responseText.trim() === "") {
      return {} as T;
    }

    // Parse the JSON
    try {
      return JSON.parse(responseText) as T;
    } catch {
      console.warn("[GraphClient] Failed to parse response as JSON, returning empty object");
      return {} as T;
    }
  }

  private async fetchJsonOnce<T>(url: string, init: RequestInit): Promise<T> {
    const headers = await this.getHeaders(this.extraScopesForUrl(url));
    const response = await fetch(url, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS),
      headers: {
        ...headers,
        ...init.headers,
      },
    });
    return this.handleResponse<T>(response);
  }

  private async fetchJson<T>(
    url: string,
    init: RequestInit,
    isRetryable: (error: unknown) => boolean = isRetryableError
  ): Promise<T> {
    return retryWithBackoff(
      () => this.fetchJsonOnce<T>(url, init),
      { isRetryable, wait: (ms) => this.wait(ms) }
    );
  }

  /**
   * GET request to Graph API
   */
  async get<T>(endpoint: string, version: "v1.0" | "beta" = "beta"): Promise<T> {
    const url = `${this.baseUrl}/${version}${endpoint}`;

    return this.fetchJson<T>(url, { method: "GET" });
  }

  /**
   * GET request that returns a collection with automatic pagination
   */
  async getCollection<T>(
    endpoint: string,
    version: "v1.0" | "beta" = "beta",
    maxPages: number = MAX_COLLECTION_PAGES
  ): Promise<T[]> {
    const results: T[] = [];
    let url: string | undefined = `${this.baseUrl}/${version}${endpoint}`;
    let pagesFetched = 0;

    while (url) {
      if (pagesFetched >= maxPages) {
        throw new Error(
          `Microsoft Graph pagination exceeded maximum of ${maxPages} pages for ${endpoint}.`
        );
      }
      pagesFetched += 1;
      const response: GraphResponse<T> = await this.fetchJson<GraphResponse<T>>(url, { method: "GET" });
      if (response.value && Array.isArray(response.value)) {
        results.push(...response.value);
      }
      const nextLink = response["@odata.nextLink"];
      url = nextLink ? validateGraphNextLink(nextLink, this.baseUrl) : undefined;
    }

    return results;
  }

  /**
   * POST request (create) to Graph API.
   *
   * A create is sent again immediately only when the response proves that Graph did not
   * process it (429, or 503 with Retry-After). After any other 5xx response or a network
   * error, the object can exist. For a 503 with retries remaining within MAX_RETRIES, the
   * client waits the retry backoff first and then reads the collection to look for the
   * object by the name in the body, resending immediately only if it is still absent. A
   * found object is returned as the result. For any other unknown-outcome error, when the
   * tenant cannot be read, or when retries are exhausted, the error is thrown with a note
   * and the request is not sent again. `isCreatedObject` replaces the default rule of the
   * lookup, for objects that a run owns by another rule.
   */
  async post<T>(
    endpoint: string,
    data: unknown,
    version: "v1.0" | "beta" = "beta",
    isCreatedObject?: IsCreatedObject
  ): Promise<T> {
    return (await this.postCreate<T>(endpoint, data, version, isCreatedObject)).object;
  }

  /**
   * The same create as post. `recovered` is true when Graph did not answer the create and the
   * object was found by the lookup: the object then has only the fields of the list read, and
   * no proof that Graph applied the whole body (for example an `owners@odata.bind`).
   * Verified-absent 503 resends and immediate 429/503-with-Retry-After retries share one
   * MAX_RETRIES budget.
   */
  async postCreate<T>(
    endpoint: string,
    data: unknown,
    version: "v1.0" | "beta" = "beta",
    isCreatedObject?: IsCreatedObject
  ): Promise<{ object: T; recovered: boolean }> {
    const url = `${this.baseUrl}/${version}${endpoint}`;
    const body = JSON.stringify(data);

    for (let retryCount = 0; ; ) {
      try {
        const object = await this.fetchJsonOnce<T>(url, { method: "POST", body });
        return { object, recovered: false };
      } catch (error) {
        if (isNotProcessedError(error) && retryCount < MAX_RETRIES) {
          const delay = getRetryDelayMs(retryCount, getErrorRetryAfterMs(error));
          retryCount++;
          console.warn(
            `[GraphClient] POST ${endpoint} not processed. Retrying in ${delay}ms... (Attempt ${retryCount}/${MAX_RETRIES})`
          );
          if ((await this.wait(delay)) === "cancelled") {
            throw new RunCancelledError();
          }
          continue;
        }

        if (!isOutcomeUnknownError(error)) throw error;
        if (!getCreateName(data)) throw addErrorNote(error, OUTCOME_UNKNOWN_NO_NAME);

        if (canResendCreateIfAbsent(error, data, retryCount)) {
          const delay = getRetryDelayMs(retryCount);
          console.warn(
            `[GraphClient] POST ${endpoint} got 503. Waiting ${delay}ms before verifying tenant state... (Attempt ${retryCount + 1}/${MAX_RETRIES})`
          );
          if ((await this.wait(delay)) === "cancelled") {
            throw new RunCancelledError();
          }
        }

        console.warn(`[GraphClient] POST ${endpoint} outcome unknown - looking for the object before any resend`);
        let tenant: Parameters<typeof decideUnknownCreate>[0]["tenant"];
        try {
          const [found] = await this.findCreatedObjects(endpoint, [data], version, isCreatedObject);
          tenant = { read: true, found };
        } catch (readError) {
          if (readError instanceof RunCancelledError) throw readError;
          console.warn(`[GraphClient] Could not verify POST ${endpoint}:`, readError);
          tenant = { read: false };
        }

        const decision = decideUnknownCreate({ error, body: data, retriesUsed: retryCount, tenant });
        if (decision.action === "recovered") {
          console.log(`[GraphClient] POST ${endpoint} created the object despite the error (ID: ${decision.object.id})`);
          return { object: decision.object as T, recovered: true };
        }
        if (decision.action === "fail") throw decision.error;

        if ((await this.wait(0)) === "cancelled") {
          throw new RunCancelledError();
        }
        retryCount++;
        console.warn(
          `[GraphClient] POST ${endpoint} got 503 and was not found in the tenant. Resending... (Attempt ${retryCount}/${MAX_RETRIES})`
        );
      }
    }
  }

  /**
   * POST request to an action endpoint (for example `.../renewUpload` or `.../commit`).
   *
   * Use this only for an action that has the same result when it is sent again. The
   * request uses the normal retry policy (MAX_RETRIES, Retry-After, cancel and pause),
   * the same as GET, PATCH and DELETE. It does not do the create verification of post.
   * Never use it to create an object in a collection. `isRetryable` replaces the default
   * retry rule, for an action with one more response that is safe to retry.
   */
  async postAction<T>(
    endpoint: string,
    data: unknown,
    version: "v1.0" | "beta" = "beta",
    isRetryable?: (error: unknown) => boolean
  ): Promise<T> {
    const url = `${this.baseUrl}/${version}${endpoint}`;

    return this.fetchJson<T>(url, { method: "POST", body: JSON.stringify(data) }, isRetryable);
  }

  /**
   * Look for objects that create requests to a collection made. The objects are matched
   * by the name (name or displayName) in each body (see namesMatch), by canBeCreatedObject, and by
   * `isCreatedObject`. By default, in strict prefix mode only objects with the run prefix match.
   * Waits before each read, because a new object can take time to appear.
   * Returns one entry per body (undefined when not found), and reports each found object to
   * the onCreateRecovered callback of the client. Throws when the collection cannot be read,
   * or RunCancelledError when the run is cancelled.
   */
  async findCreatedObjects(
    endpoint: string,
    bodies: unknown[],
    version: "v1.0" | "beta" = "beta",
    isCreatedObject?: IsCreatedObject
  ): Promise<Array<FoundObject | undefined>> {
    const names = bodies.map(getCreateName);
    const found: Array<FoundObject | undefined> = bodies.map(() => undefined);

    for (const delay of VERIFY_READ_DELAYS_MS) {
      if ((await this.wait(delay)) === "cancelled") throw new RunCancelledError();
      const items = await this.getCollection<FoundObject>(endpoint, version);
      names.forEach((name, index) => {
        if (!name || found[index]) return;
        found[index] = items.find((item) => {
          const itemName = item[name.key];
          return (
            typeof itemName === "string" &&
            namesMatch(itemName, name.value) &&
            typeof item.id === "string" &&
            canBeCreatedObject(item, bodies[index]) &&
            (isCreatedObject ? isCreatedObject(item) : isRunVisibleName(itemName))
          );
        });
      });
      if (names.every((name, index) => !name || found[index])) break;
    }

    for (const object of found) if (object) this.onCreateRecovered?.(endpoint, version, object);
    return found;
  }

  /**
   * PATCH request to Graph API
   */
  async patch<T>(
    endpoint: string,
    data: unknown,
    version: "v1.0" | "beta" = "beta"
  ): Promise<T> {
    const url = `${this.baseUrl}/${version}${endpoint}`;

    return this.fetchJson<T>(url, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(data),
    });
  }

  /**
   * DELETE request to Graph API.
   * Treats 404 and 400/ResourceNotFound as success (idempotent delete - if resource is gone, mission accomplished).
   * When the delete still fails with a 5xx response or a network error after the retries,
   * the object is read again. A 404 then means that the delete was done.
   */
  async delete(endpoint: string, version: "v1.0" | "beta" = "beta"): Promise<void> {
    const url = `${this.baseUrl}/${version}${endpoint}`;

    try {
      return await retryWithBackoff(
        async () => {
          const headers = await this.getHeaders(this.extraScopesForUrl(url));
          const response = await fetch(url, {
            method: "DELETE",
            headers: { ...headers, Prefer: "return=minimal" },
            signal: AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS),
          });

          // Treat 404 as success for DELETE (idempotent - resource already gone)
          if (response.status === 404) {
            console.log(`[GraphClient] DELETE returned 404 - resource already deleted, treating as success`);
            return;
          }

          // Treat 400 with ResourceNotFound as success for DELETE
          // Microsoft Graph sometimes returns 400 instead of 404 when resource doesn't exist
          if (response.status === 400) {
            const responseText = await response.clone().text();
            if (responseText.toLowerCase().includes("resourcenotfound")) {
              console.log(`[GraphClient] DELETE returned 400/ResourceNotFound - resource already deleted, treating as success`);
              return;
            }
          }

          return this.handleResponse<void>(response);
        },
        { wait: (ms) => this.wait(ms) }
      );
    } catch (error) {
      if (!isOutcomeUnknownError(error)) throw error;
      if (await this.isGone(endpoint, version)) {
        console.log(`[GraphClient] DELETE ${endpoint} failed, but the object is gone - treating as success`);
        return;
      }
      throw error;
    }
  }

  /**
   * Read an object after a delete with an unknown outcome. True only for a not-found response.
   */
  private async isGone(endpoint: string, version: "v1.0" | "beta"): Promise<boolean> {
    if ((await this.wait(VERIFY_READ_DELAYS_MS[0] ?? 0)) === "cancelled") throw new RunCancelledError();
    try {
      await this.get(endpoint, version);
      return false;
    } catch (error) {
      if (error instanceof RunCancelledError) throw error;
      return isNotFoundError(error);
    }
  }

  /**
   * Execute a batch request against the Graph API $batch endpoint
   * All requests in a batch must use the same API version
   * Microsoft Graph supports up to 20 requests per batch
   * Batch requests intentionally do not use the generic retry wrapper.
   * The batch executor decides whether retrying an entire batch is safe.
   * An error for the outer request has status and retryAfterMs like other requests.
   *
   * @param requests - Array of batch requests (max 20)
   * @param version - API version (v1.0 or beta) - all requests must use same version
   * @returns BatchResult with responses for each request
   */
  async batch(
    requests: BatchRequest[],
    version: "v1.0" | "beta" = "beta"
  ): Promise<BatchResult> {
    if (requests.length === 0) {
      return { responses: [] };
    }

    if (requests.length > 20) {
      throw new Error(`Batch size exceeds maximum of 20 requests (got ${requests.length})`);
    }

    const url = `${this.baseUrl}/${version}/$batch`;

    console.log(`[GraphClient] Executing batch with ${requests.length} requests (${version})`);

    const headers = await this.getHeaders();
    this.onBatchDispatch?.(requests);
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ requests }),
      signal: AbortSignal.timeout(GRAPH_BATCH_TIMEOUT_MS),
    });
    return this.handleResponse<BatchResult>(response);
  }
}

/**
 * Create a new Graph API client instance
 */
export function createGraphClient(
  options?: GraphClientOptions,
  onBatchDispatch?: (requests: BatchRequest[]) => void,
  onCreateRecovered?: OnCreateRecovered
): GraphClient {
  return new GraphClient(options, onBatchDispatch, onCreateRecovered);
}
