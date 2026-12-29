import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { maxDuration, POST } from "@/app/api/win32-upload/route";
import { WIN32_UPLOAD_POLICY } from "@/lib/win32/uploadPolicy";

const uploadUrl = "https://tenant.blob.core.windows.net/package?sig=secret-signature";
const contentFileEndpoint = "/deviceAppManagement/mobileApps/app-id/microsoft.graph.win32LobApp/contentVersions/content-id/files/file-id";
const authenticatedHeaders = {
  authorization: "Bearer graph-access-token",
  "content-type": "application/octet-stream",
  origin: "http://localhost",
  "x-intune-content-file-endpoint": contentFileEndpoint,
  "x-intune-upload-url": uploadUrl,
};

function createGraphTargetResponse({
  azureStorageUri = uploadUrl,
  uploadState = "azureStorageUriRequestSuccess",
  sizeEncrypted = 3 as number | null,
} = {}): Response {
  return Response.json({
    azureStorageUri,
    uploadState,
    ...(sizeEncrypted === null ? {} : { sizeEncrypted }),
  });
}

function createUploadRequest(
  body: Uint8Array,
  headers: Record<string, string> = authenticatedHeaders
): Request {
  return new Request("http://localhost/api/win32-upload", {
    method: "POST",
    headers,
    body: body as BodyInit,
  });
}

describe("POST /api/win32-upload", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("forwards a package only to the signed Azure Blob URL", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1, 2, 3])));

    expect(response.status).toBe(204);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `https://graph.microsoft.com/beta${contentFileEndpoint}?$select=azureStorageUri,uploadState,sizeEncrypted`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: "Bearer graph-access-token",
        },
        cache: "no-store",
        signal: expect.any(AbortSignal),
      }
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${uploadUrl}&comp=block&blockid=MDAwMDAwMDA%3D`,
      expect.objectContaining({
        method: "PUT",
        redirect: "manual",
        signal: expect.any(AbortSignal),
        headers: expect.objectContaining({ "Content-Type": "application/octet-stream" }),
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `${uploadUrl}&comp=blocklist`,
      expect.objectContaining({
        method: "PUT",
        redirect: "manual",
        signal: expect.any(AbortSignal),
        headers: expect.objectContaining({ "Content-Type": "application/xml; charset=UTF-8" }),
        body: '<?xml version="1.0" encoding="utf-8"?><BlockList><Latest>MDAwMDAwMDA=</Latest></BlockList>',
      })
    );
  });

  it("rejects non-Azure upload URLs without issuing a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1]), {
      ...authenticatedHeaders,
      "x-intune-upload-url": "https://example.com/package",
    }));

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a body that is not application/octet-stream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1]), {
      ...authenticatedHeaders,
      "content-type": "text/plain",
    }));

    expect(response.status).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects packages over the maximum size before reading or forwarding them", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1]), {
      ...authenticatedHeaders,
      "content-length": String((4 * 1024 * 1024) + 1),
    }));

    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed Content-Length header", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1]), {
      ...authenticatedHeaders,
      "content-length": "1e3",
    }));

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a Content-Length that differs from the size declared to Intune", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(createGraphTargetResponse({ sizeEncrypted: 3 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1, 2]), {
      ...authenticatedHeaders,
      "content-length": "2",
    }));

    expect(response.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops streaming when the body grows past the declared size", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(createGraphTargetResponse({ sizeEncrypted: 2 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1, 2, 3])));

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      error: "The Win32 package is larger than its declared size.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not commit a body that is shorter than the declared size", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse({ sizeEncrypted: 5 }))
      .mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1, 2, 3])));

    expect(response.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a content file without a declared encrypted size", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      createGraphTargetResponse({ sizeEncrypted: null })
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1, 2, 3])));

    expect(response.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a declared encrypted size over the maximum", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      createGraphTargetResponse({ sizeEncrypted: (4 * 1024 * 1024) + 1 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1, 2, 3])));

    expect(response.status).toBe(413);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    "https://tenant.blob.core.usgovcloudapi.net/package?sig=value",
    "https://tenant.blob.core.chinacloudapi.cn/package?sig=value",
    "https://tenant.blob.core.cloudapi.de/package?sig=value",
  ])("rejects sovereign cloud upload URL %s without issuing a request", async (sovereignUploadUrl) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1]), {
      ...authenticatedHeaders,
      "x-intune-upload-url": sovereignUploadUrl,
    }));

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uploads packages larger than one block in Azure blocks", async () => {
    const packageSize = (2 * 1024 * 1024) + 1;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse({ sizeEncrypted: packageSize }))
      .mockResolvedValue(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array(packageSize)));

    expect(response.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const fullBlock = fetchMock.mock.calls[1][1]?.body as Uint8Array;
    const partialBlock = fetchMock.mock.calls[3][1]?.body as Uint8Array;
    expect(fullBlock).toBeInstanceOf(Uint8Array);
    expect(fullBlock.byteLength).toBe(1024 * 1024);
    expect(partialBlock.byteLength).toBe(1);
    expect(partialBlock.buffer).toBe(fullBlock.buffer);
  });

  it("retries a transient Azure block failure before committing", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockResolvedValueOnce(new Response(null, { status: 500, statusText: "Transient" }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.runAllTimersAsync();

    await expect(responsePromise).resolves.toMatchObject({ status: 204 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("returns a generic error and does not reflect Azure failure details", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockResolvedValue(new Response("<Error>internal detail</Error>", {
        status: 500,
        statusText: "Server Busy secret-signature",
        headers: { "x-ms-error-code": "ServerBusy" },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.runAllTimersAsync();
    const response = await responsePromise;

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: "Azure Storage upload failed." });
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("ServerBusy");
    expect(logged).not.toContain("secret-signature");
    expect(logged).not.toContain("graph-access-token");
  });

  const SAS_IDENTIFIER_NOT_FOUND = "SAS identifier cannot be found for specified signed identifier";

  function azureAuthenticationFailed(detail = "Signature did not match. String to sign used was secret-string-to-sign"): Response {
    return new Response(
      `<?xml version="1.0" encoding="utf-8"?><Error><Code>AuthenticationFailed</Code><Message>Server failed to authenticate the request.</Message><AuthenticationErrorDetail>${detail}</AuthenticationErrorDetail></Error>`,
      { status: 403, headers: { "x-ms-error-code": "AuthenticationFailed" } }
    );
  }

  it("retries the same upload URL once after 403 AuthenticationFailed", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockResolvedValueOnce(azureAuthenticationFailed())
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.runAllTimersAsync();

    await expect(responsePromise).resolves.toMatchObject({ status: 204 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const blockUrl = `${uploadUrl}&comp=block&blockid=MDAwMDAwMDA%3D`;
    expect(fetchMock.mock.calls[1][0]).toBe(blockUrl);
    expect(fetchMock.mock.calls[2][0]).toBe(blockUrl);
  });

  it("applies the backoff to the block-list commit", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(azureAuthenticationFailed())
      .mockResolvedValueOnce(azureAuthenticationFailed())
      .mockResolvedValueOnce(azureAuthenticationFailed())
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(7999);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1);

    await expect(responsePromise).resolves.toMatchObject({ status: 204 });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    for (const call of fetchMock.mock.calls.slice(2)) expect(call[0]).toBe(`${uploadUrl}&comp=blocklist`);
  });

  it("recovers on the third same-URL retry and logs sameUrlTries 3 and secondsToSuccess 14", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T17:42:00Z"));
    const sasUrl =
      "https://fakeacct01.blob.core.windows.net/fakecontainer/fake.intunewin.bin?si=policy&sr=b&sv=2026-06-06&sig=secret-signature";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse({ azureStorageUri: sasUrl }))
      .mockResolvedValueOnce(azureAuthenticationFailed(SAS_IDENTIFIER_NOT_FOUND))
      .mockResolvedValueOnce(azureAuthenticationFailed(SAS_IDENTIFIER_NOT_FOUND))
      .mockResolvedValueOnce(azureAuthenticationFailed(SAS_IDENTIFIER_NOT_FOUND))
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3]), {
      ...authenticatedHeaders,
      "x-intune-upload-url": sasUrl,
    }));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(3999);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(7999);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);

    await expect(responsePromise).resolves.toMatchObject({ status: 204 });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(console.error).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("[win32-upload]"),
      expect.objectContaining({ phase: "sameUrlRetry", sameUrlTries: 2, azureAuthDetail: "signedIdentifierNotFound" })
    );
    expect(console.warn).toHaveBeenLastCalledWith(
      "[win32-upload] Azure Storage accepted the upload URL after same-URL retries.",
      {
        operation: "block upload",
        recovered: true,
        sameUrlTries: 3,
        secondsToSuccess: 14,
        azureAuthDetail: "signedIdentifierNotFound",
        host: "fakeacct01.blob.core.windows.net",
        sasParams: "si,sig,sr,sv",
      }
    );
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
    for (const secret of ["secret-signature", "sig=", "si=", "policy", "fakecontainer", "graph-access-token"]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("uses all 5 same-URL retries and then asks for renewal", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockImplementation(async () => azureAuthenticationFailed())
      .mockResolvedValueOnce(createGraphTargetResponse());
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.advanceTimersByTimeAsync(2000 + 4000 + 8000 + 16000 + 15999);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(1);
    const response = await responsePromise;

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({ code: "azureStorageAuthorizationFailed", sameUrlRetries: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(console.warn).not.toHaveBeenCalledWith(
      expect.stringContaining("accepted the upload URL"),
      expect.anything()
    );
  });

  it("classifies an XML body with a BOM as signedIdentifierNotFound", async () => {
    vi.useFakeTimers();
    const xml =
      '<?xml version="1.0" encoding="utf-8"?><Error><Code>AuthenticationFailed</Code>' +
      "<Message>Server failed to authenticate the request. Make sure the value of Authorization header is formed correctly including the signature.\n" +
      "RequestId:00000000-0000-0000-0000-000000000000\nTime:2026-12-08T22:00:00.0000000Z</Message>" +
      "<AuthenticationErrorDetail>SAS identifier cannot be found for specified signed identifier</AuthenticationErrorDetail></Error>";
    const body = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(xml)]);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockResolvedValueOnce(new Response(body, { status: 403, headers: { "content-type": "application/xml" } }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.runAllTimersAsync();

    await expect(responsePromise).resolves.toMatchObject({ status: 204 });
    expect(console.warn).toHaveBeenCalledWith(
      "[win32-upload] Azure Storage rejected the upload URL. Retrying the same URL.",
      expect.objectContaining({
        azureErrorCode: "AuthenticationFailed",
        azureAuthDetail: "signedIdentifierNotFound",
        phase: "initial",
        sameUrlTries: 0,
      })
    );
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("SAS identifier");
  });

  it("exports a maxDuration that covers two full backoffs", () => {
    const backoffMs = WIN32_UPLOAD_POLICY.sameUrlAuthRetryDelaysMs.reduce((sum, delay) => sum + delay, 0);
    expect(maxDuration * 1000).toBeGreaterThanOrEqual(2 * backoffMs + 60_000);
  });

  it("asks for renewal when every same-URL retry also gets 403", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockImplementation(async () => azureAuthenticationFailed())
      .mockResolvedValueOnce(createGraphTargetResponse());
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.runAllTimersAsync();
    const response = await responsePromise;

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: "Azure Storage rejected the upload signature.",
      code: "azureStorageAuthorizationFailed",
      operation: "block upload",
      azureStatus: 403,
      azureErrorCode: "AuthenticationFailed",
      sameUrlRetries: 5,
    });
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it("reads the Azure error code from the response body when the header is missing", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockResolvedValueOnce(new Response("<Error><Code>AuthenticationFailed</Code></Error>", { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.runAllTimersAsync();

    await expect(responsePromise).resolves.toMatchObject({ status: 204 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not return Azure response text as the error code", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockResolvedValueOnce(new Response("<Error><Code>Denied for account fakeacct01</Code></Error>", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.runAllTimersAsync();
    const response = await responsePromise;

    await expect(response.json()).resolves.toMatchObject({ azureErrorCode: "", sameUrlRetries: 0 });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("fakeacct01");
  });

  it("does not retry the same URL on a 403 without AuthenticationFailed", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockResolvedValueOnce(new Response(null, {
        status: 403,
        headers: { "x-ms-error-code": "AuthorizationPermissionMismatch" },
      }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.runAllTimersAsync();
    const response = await responsePromise;

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: "Azure Storage rejected the upload signature.",
      code: "azureStorageAuthorizationFailed",
      operation: "block upload",
      azureStatus: 403,
      azureErrorCode: "AuthorizationPermissionMismatch",
      sameUrlRetries: 0,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("logs host, se, sasExpiresInSeconds and the SAS parameter names and never the signature or the URL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T17:42:00Z"));
    const sasUrl =
      "https://fakeacct01.blob.core.windows.net/fakecontainer/fake.intunewin.bin" +
      "?sv=2023-11-03&st=2026-12-08T17:40:00Z&se=2026-12-08T18:40:00Z&sr=b&sp=rw&sig=secret-signature";
    const fetchMock = vi.fn()
      .mockImplementation(async () => azureAuthenticationFailed())
      .mockResolvedValueOnce(createGraphTargetResponse({ azureStorageUri: sasUrl }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3]), {
      ...authenticatedHeaders,
      "x-intune-upload-url": sasUrl,
    }));
    await vi.runAllTimersAsync();
    const response = await responsePromise;

    const expectedFields = {
      operation: "block upload",
      status: 403,
      azureErrorCode: "AuthenticationFailed",
      azureAuthDetail: "signatureMismatch",
      host: "fakeacct01.blob.core.windows.net",
      sv: "2023-11-03",
      st: "2026-12-08T17:40:00Z",
      se: "2026-12-08T18:40:00Z",
      sp: "rw",
      sasParams: "se,sig,sp,sr,st,sv",
    };
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("[win32-upload]"),
      expect.objectContaining({ ...expectedFields, phase: "initial", sameUrlTries: 0, sasExpiresInSeconds: 3480 })
    );
    expect(console.error).toHaveBeenCalledWith(
      "[win32-upload] Azure Storage request failed",
      expect.objectContaining({ ...expectedFields, phase: "sameUrlRetry", sameUrlTries: 5, sasExpiresInSeconds: 3434 })
    );

    const logged = JSON.stringify([vi.mocked(console.warn).mock.calls, vi.mocked(console.error).mock.calls]);
    for (const secret of ["secret-signature", "sig=", "?sv=", "fakecontainer", "secret-string-to-sign", "graph-access-token"]) {
      expect(logged).not.toContain(secret);
    }
    await expect(response.json()).resolves.toEqual({
      error: "Azure Storage rejected the upload signature.",
      code: "azureStorageAuthorizationFailed",
      operation: "block upload",
      azureStatus: 403,
      azureErrorCode: "AuthenticationFailed",
      sameUrlRetries: 5,
    });
  });

  it("rejects an upload request without Microsoft Graph authentication", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const headers: Record<string, string> = { ...authenticatedHeaders };
    delete headers.authorization;
    const response = await POST(createUploadRequest(new Uint8Array([1]), headers));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: "Microsoft Graph authentication is required.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "/deviceAppManagement/mobileApps/../microsoft.graph.win32LobApp/contentVersions/1/files/file-id",
    "/deviceAppManagement/mobileApps/app-id/microsoft.graph.win32LobApp/contentVersions/../files/file-id",
    "/deviceAppManagement/mobileApps/app-id/microsoft.graph.win32LobApp/contentVersions/1/files/..",
    "/deviceAppManagement/mobileApps/./microsoft.graph.win32LobApp/contentVersions/1/files/file-id",
    "/deviceAppManagement/mobileApps/app-id/microsoft.graph.win32LobApp/contentVersions/1/files/file-id?$expand=x",
    "/users/me",
  ])("rejects the content file endpoint %s without calling Graph", async (endpoint) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1]), {
      ...authenticatedHeaders,
      "x-intune-content-file-endpoint": endpoint,
    }));

    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a signed URL that does not match the current Intune content file", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(createGraphTargetResponse({
      azureStorageUri: "https://tenant.blob.core.windows.net/other?sig=value",
    }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1])));

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "The upload URL does not match the current Intune content target.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects cross-origin upload requests before forwarding content", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1]), {
      ...authenticatedHeaders,
      origin: "https://untrusted.example",
    }));

    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts the configured public origin when Vercel uses an immutable request host", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_MSAL_REDIRECT_URI",
      "https://intune-hydration-kit-web-app-git-dev.example.vercel.app/"
    );
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(new Request(
      "https://intune-hydration-kit-web-immutable.example.vercel.app/api/win32-upload",
      {
        method: "POST",
        headers: {
          ...authenticatedHeaders,
          origin: "https://intune-hydration-kit-web-app-git-dev.example.vercel.app",
          "x-intune-upload-url": "https://example.com/package",
        },
        body: new Uint8Array([1]),
      }
    ));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid Intune upload URL." });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("retries an Azure block upload after a fetch timeout with a fresh AbortSignal", async () => {
    vi.useFakeTimers();
    const timeoutError = new DOMException("The operation timed out.", "TimeoutError");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(createGraphTargetResponse())
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);

    const responsePromise = POST(createUploadRequest(new Uint8Array([1, 2, 3])));
    await vi.runAllTimersAsync();

    await expect(responsePromise).resolves.toMatchObject({ status: 204 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const firstBlockSignal = fetchMock.mock.calls[1][1]?.signal;
    const retryBlockSignal = fetchMock.mock.calls[2][1]?.signal;
    expect(firstBlockSignal).toBeInstanceOf(AbortSignal);
    expect(retryBlockSignal).toBeInstanceOf(AbortSignal);
    expect(retryBlockSignal).not.toBe(firstBlockSignal);
  });

  it("returns 502 without leaking tokens when Graph target authorization times out", async () => {
    const timeoutError = new DOMException("The operation timed out.", "TimeoutError");
    const fetchMock = vi.fn().mockRejectedValueOnce(timeoutError);
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(createUploadRequest(new Uint8Array([1, 2, 3])));

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: "Azure Storage upload failed." });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("TimeoutError");
    expect(logged).not.toContain("graph-access-token");
    expect(logged).not.toContain("secret-signature");
  });
});
