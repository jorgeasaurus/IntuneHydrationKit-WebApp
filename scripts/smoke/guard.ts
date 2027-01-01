/**
 * The tenant guard of the smoke runner (plan section 1, layer F) and the fetch gate that keeps
 * every write behind it. The guard runs before any other Graph request: it reads the claims of
 * the access token and the tenant's organization, and fails closed on anything unexpected.
 */

const GRAPH_ORIGIN = "https://graph.microsoft.com";

/** The guard refused the token or the tenant. The runner exits with code 2. */
export class TenantGuardError extends Error {
  override readonly name = "TenantGuardError";
}

export interface TenantIdentity {
  token: string;
  tenantId: string;
  clientId: string;
}

/** Replace bearer tokens, and the token itself when it is known, in text that the runner writes. */
export function redactSecrets(text: string, token?: string): string {
  let redacted = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  if (token) redacted = redacted.split(token).join("[REDACTED]");
  return redacted.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, "[REDACTED]");
}

/** The payload of a JWT, without a signature check. Throws TenantGuardError when it cannot be read. */
export function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new TenantGuardError("The access token is not a JWT.");
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (payload && typeof payload === "object" && !Array.isArray(payload)) return payload as Record<string, unknown>;
  } catch {
    // Reported below.
  }
  throw new TenantGuardError("The payload of the access token cannot be read.");
}

const sameId = (left: unknown, right: string) => typeof left === "string" && left.toLowerCase() === right.toLowerCase();

/** tid is the expected tenant, appid or azp (each that is present) is the smoke app, and the token has application roles. */
export function assertTokenClaims(payload: Record<string, unknown>, expected: Omit<TenantIdentity, "token">): void {
  if (!sameId(payload.tid, expected.tenantId)) {
    throw new TenantGuardError(`The token is for tenant "${String(payload.tid ?? "(none)")}", not the expected tenant.`);
  }
  const appIds = [payload.appid, payload.azp].filter((value) => value !== undefined);
  if (appIds.length === 0 || !appIds.every((value) => sameId(value, expected.clientId))) {
    throw new TenantGuardError("The token was not issued to the smoke app (appid / azp).");
  }
  const { roles } = payload;
  if (!Array.isArray(roles) || roles.length === 0 || !roles.every((role) => typeof role === "string")) {
    throw new TenantGuardError("The token has no application roles (roles claim), so it is not an app-only token.");
  }
}

/** GET /v1.0/organization?$select=id must return exactly one organization, the expected tenant. */
export async function assertOrganization(fetchImpl: typeof fetch, identity: TenantIdentity): Promise<void> {
  let response: Response;
  try {
    response = await fetchImpl(`${GRAPH_ORIGIN}/v1.0/organization?$select=id`, {
      method: "GET",
      headers: { Authorization: `Bearer ${identity.token}` },
    });
  } catch (error) {
    throw new TenantGuardError(`The organization read failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new TenantGuardError(`The organization read returned HTTP ${response.status}.`);
  const body = (await response.json().catch(() => null)) as { value?: Array<{ id?: unknown }> } | null;
  const organizations = Array.isArray(body?.value) ? body.value : [];
  if (organizations.length !== 1) {
    throw new TenantGuardError(`The organization read returned ${organizations.length} organizations, not exactly one.`);
  }
  if (!sameId(organizations[0].id, identity.tenantId)) {
    throw new TenantGuardError("The organization ID is not the expected tenant.");
  }
}

/** Layers C and D of the tenant guard. Throws TenantGuardError. */
export async function assertTenant(fetchImpl: typeof fetch, identity: TenantIdentity): Promise<void> {
  assertTokenClaims(decodeJwtPayload(identity.token), identity);
  await assertOrganization(fetchImpl, identity);
}

export interface FetchGate {
  fetch: typeof fetch;
  /** Allow writes from now on (when the gate allows them at all). Call it after the guard passed. */
  open(): void;
  /** The requests that the gate refused, as "METHOD url". */
  refused: string[];
}

function describeRequest(input: Parameters<typeof fetch>[0], init?: RequestInit): { method: string; url: string } {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return { method, url };
}

/**
 * A fetch that refuses every request other than GET until open() is called, and every request
 * other than GET for the whole run when writes are not allowed (dry-run mode, delete-plan phase).
 * A refused request throws, so the engine sees a failed request, and it is recorded.
 */
export function createFetchGate(inner: typeof fetch, writesAllowed: boolean): FetchGate {
  const refused: string[] = [];
  let open = false;
  const gated = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { method, url } = describeRequest(input, init);
    if (method !== "GET" && (!open || !writesAllowed)) {
      refused.push(`${method} ${url.split("?")[0]}`);
      return Promise.reject(
        new Error(`Smoke gate refused ${method} ${url.split("?")[0]}: ${open ? "this run sends GET requests only" : "the tenant guard has not passed"}.`)
      );
    }
    return inner(input, init);
  }) as typeof fetch;
  return {
    fetch: gated,
    open: () => {
      open = true;
    },
    refused,
  };
}
