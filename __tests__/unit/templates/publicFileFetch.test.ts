// @vitest-environment node
import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installPublicFileFetch } from "@/lib/templates/serverCatalog";

describe("installPublicFileFetch", () => {
  let originalFetch: typeof fetch;
  let networkFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    networkFetch = vi.fn(async () => new Response("from the network"));
    globalThis.fetch = networkFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("reads a site-relative URL from public/ and sends an absolute URL to the original fetch", async () => {
    const uninstall = installPublicFileFetch();

    const response = await fetch("/IntuneTemplates/.module-ref");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(await readFile(path.join(process.cwd(), "public/IntuneTemplates/.module-ref"), "utf8"));

    const init = { method: "POST", body: "{}" };
    expect(await (await fetch("https://graph.microsoft.com/v1.0/groups", init)).text()).toBe("from the network");
    expect(networkFetch).toHaveBeenCalledExactlyOnceWith("https://graph.microsoft.com/v1.0/groups", init);

    uninstall();
    expect(globalThis.fetch).toBe(networkFetch);
  });

  it("answers 404 for a missing file and for a path outside public/", async () => {
    const uninstall = installPublicFileFetch();

    expect((await fetch("/IntuneTemplates/missing.json")).status).toBe(404);
    expect((await fetch("/../package.json")).status).toBe(404);
    expect(networkFetch).not.toHaveBeenCalled();

    uninstall();
  });

  it("does nothing when it is already installed, and does not remove a later wrapper", async () => {
    const uninstall = installPublicFileFetch();
    const installed = globalThis.fetch;

    installPublicFileFetch()();
    expect(globalThis.fetch).toBe(installed);

    const laterWrapper = vi.fn(installed);
    globalThis.fetch = laterWrapper as unknown as typeof fetch;
    uninstall();
    expect(globalThis.fetch).toBe(laterWrapper);
  });
});
