import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { executeTasks } from "@/lib/hydration/engine";
import { buildTaskQueueAsync } from "@/lib/hydration/taskQueue";
import {
  executeCloudPkiTask,
  isCloudPkiCaReady,
  waitForCloudPkiCaReady,
} from "@/lib/hydration/taskExecutors/cloudPkiTask";
import type { ExecutionContext } from "@/lib/hydration/types";
import { LICENSE_SKIP_REASONS } from "@/lib/hydration/utils";
import {
  CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT,
  CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT,
  type TenantCloudCertificationAuthority,
} from "@/lib/templates/cloudPkiTypes";
import {
  cacheTemplates,
  clearCategoryCache,
  fetchCloudPkiTemplates,
  type CloudPkiTemplate,
} from "@/lib/templates/loader";
import { HYDRATION_MARKER, IMPORT_PREFIX, configureImportPrefix } from "@/lib/utils/hydrationMarker";
import type { HydrationTask } from "@/types/hydration";

const CERTIFICATES_DIR = path.join(process.cwd(), "public/IntuneTemplates/Certificates");
const SCEP_URL =
  "https://{{CloudPKIFQDN}}/TrafficGateway/PassThroughRoutingService/CloudPki/CloudPkiService/Scep/issuing-1";

function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const octets: number[] = [];
  let remaining = length;
  while (remaining > 0) {
    octets.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return [0x80 | octets.length, ...octets];
}

function derTlv(tag: number, content: Uint8Array | number[]): Uint8Array {
  const body = content instanceof Uint8Array ? content : Uint8Array.from(content);
  const len = derLength(body.length);
  const out = new Uint8Array(1 + len.length + body.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function createTestCertBase64(commonName: string): string {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spkiDer = new Uint8Array(publicKey.export({ type: "spki", format: "der" }));
  const sigAlg = derTlv(0x30, derTlv(0x06, [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
  const cn = derTlv(0x30, concatBytes(derTlv(0x06, [0x55, 0x04, 0x03]), derTlv(0x0c, new TextEncoder().encode(commonName))));
  const name = derTlv(0x30, derTlv(0x31, cn));
  const validity = derTlv(
    0x30,
    concatBytes(
      derTlv(0x17, new TextEncoder().encode("260101000000Z")),
      derTlv(0x17, new TextEncoder().encode("360101000000Z"))
    )
  );
  const tbs = derTlv(
    0x30,
    concatBytes(derTlv(0xa0, derTlv(0x02, [0x02])), derTlv(0x02, [0x01]), sigAlg, name, validity, name, spkiDer)
  );
  const sig = derTlv(0x03, concatBytes(Uint8Array.from([0x00]), derTlv(0x30, concatBytes(derTlv(0x02, [0x01]), derTlv(0x02, [0x01])))));
  return Buffer.from(derTlv(0x30, concatBytes(tbs, sigAlg, sig))).toString("base64");
}

const ROOT_CERT_BASE64 = createTestCertBase64("IHD Test Root");
const ISSUING_CERT_BASE64 = createTestCertBase64("IHD Test Issuing");

function installLocalTemplateFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (!url.startsWith("/")) {
        throw new Error(`Unexpected external fetch in offline test: ${url}`);
      }
      const filePath = path.join(process.cwd(), "public", decodeURIComponent(url));
      return new Response(new Uint8Array(readFileSync(filePath)));
    })
  );
}

function listAllCertificateFiles(dir = CERTIFICATES_DIR, base = CERTIFICATES_DIR): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...listAllCertificateFiles(full, base));
    else if (entry.name.endsWith(".json")) results.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return results.sort();
}

function makeCa(overrides: Partial<TenantCloudCertificationAuthority> & { id: string; displayName: string; cloudCertificationAuthorityType: string }): TenantCloudCertificationAuthority {
  const isRoot = overrides.cloudCertificationAuthorityType === "rootCertificationAuthority";
  return {
    description: `CA - ${HYDRATION_MARKER}`,
    certificationAuthorityStatus: "active",
    certificateDownloadUrl: `data:application/x-x509-ca-cert;base64,${isRoot ? ROOT_CERT_BASE64 : ISSUING_CERT_BASE64}`,
    scepServerUrl: SCEP_URL,
    ...overrides,
  };
}

interface MockGraphState {
  cas: TenantCloudCertificationAuthority[];
  profiles: Array<{ id: string; displayName?: string; description?: string; "@odata.type"?: string; assignments?: unknown[] }>;
  creates: Array<{ endpoint: string; body: Record<string, unknown> }>;
  deletes: string[];
  gets: string[];
  collections: string[];
  createdCaStatus: string;
  failCreateFor: Set<string>;
  failDeleteFor: Set<string>;
  failCaList: boolean;
  subscribedSkus: unknown[] | Error;
}

function createMockGraph(overrides: Partial<MockGraphState> = {}) {
  const state: MockGraphState = {
    cas: [],
    profiles: [],
    creates: [],
    deletes: [],
    gets: [],
    collections: [],
    createdCaStatus: "active",
    failCreateFor: new Set(),
    failDeleteFor: new Set(),
    failCaList: false,
    subscribedSkus: [
      {
        skuId: "sku-cloud-pki",
        skuPartNumber: "Microsoft_Cloud_PKI",
        capabilityStatus: "Enabled",
        servicePlans: [{ servicePlanId: "plan-1", servicePlanName: "CLOUD_PKI", appliesTo: "User", provisioningStatus: "Success" }],
      },
    ],
    ...overrides,
  };

  let nextId = 1;
  const wait = vi.fn().mockResolvedValue("completed");

  const client = {
    wait,
    setExecutionControls: vi.fn(),
    getCollection: vi.fn(async (endpoint: string) => {
      state.collections.push(endpoint);
      if (endpoint.startsWith("/subscribedSkus")) {
        if (state.subscribedSkus instanceof Error) throw state.subscribedSkus;
        return state.subscribedSkus;
      }
      if (endpoint.startsWith(CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT)) {
        if (state.failCaList) throw Object.assign(new Error("[403] CA list failed"), { status: 403 });
        return state.cas.map((ca) => ({ ...ca }));
      }
      if (endpoint.startsWith(CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT)) {
        return state.profiles.map((profile) => ({ ...profile }));
      }
      throw new Error(`Unexpected getCollection: ${endpoint}`);
    }),
    get: vi.fn(async (endpoint: string) => {
      state.gets.push(endpoint);
      if (endpoint.endsWith("/assignments")) {
        const id = endpoint.split("/").at(-2);
        const profile = state.profiles.find((item) => item.id === id);
        return { value: profile?.assignments ?? [] };
      }
      if (endpoint.startsWith(`${CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT}/`)) {
        const id = endpoint.slice(`${CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT}/`.length);
        const ca = state.cas.find((item) => item.id === id);
        if (!ca) throw Object.assign(new Error("[404] ResourceNotFound"), { status: 404 });
        return { ...ca };
      }
      if (endpoint.startsWith(`${CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT}/`)) {
        const id = endpoint.slice(`${CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT}/`.length);
        const profile = state.profiles.find((item) => item.id === id);
        if (!profile) throw Object.assign(new Error("[404] ResourceNotFound"), { status: 404 });
        return { ...profile };
      }
      throw new Error(`Unexpected GET: ${endpoint}`);
    }),
    post: vi.fn(async (endpoint: string, body: Record<string, unknown>) => {
      state.creates.push({ endpoint, body });
      const displayName = String(body.displayName ?? "");
      if (state.failCreateFor.has(displayName)) {
        throw Object.assign(new Error(`[400] Create failed for ${displayName}`), { status: 400 });
      }
      const id = `id-${nextId++}`;
      if (endpoint === CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT) {
        const caType = String(body.cloudCertificationAuthorityType ?? "");
        const created = makeCa({
          id,
          displayName,
          description: String(body.description ?? ""),
          cloudCertificationAuthorityType: caType,
          certificationAuthorityStatus: state.createdCaStatus,
          ...(typeof body.certificationAuthorityIssuerId === "string"
            ? { certificationAuthorityIssuerId: body.certificationAuthorityIssuerId }
            : {}),
        });
        state.cas.push(created);
        return { ...created };
      }
      if (endpoint === CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT) {
        const created = {
          id,
          displayName,
          description: String(body.description ?? ""),
          "@odata.type": String(body["@odata.type"] ?? ""),
        };
        state.profiles.push(created);
        return { ...created };
      }
      throw new Error(`Unexpected POST: ${endpoint}`);
    }),
    delete: vi.fn(async (endpoint: string) => {
      const id = endpoint.split("/").pop() ?? "";
      if (state.failDeleteFor.has(id)) {
        throw Object.assign(new Error(`[400] Delete failed for ${id}`), { status: 400 });
      }
      state.deletes.push(endpoint);
      state.cas = state.cas.filter((ca) => ca.id !== id);
      state.profiles = state.profiles.filter((profile) => profile.id !== id);
    }),
  };

  return { client: client as unknown as ExecutionContext["client"], state, wait };
}

beforeEach(() => {
  clearCategoryCache("cloudPki");
  installLocalTemplateFetch();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  configureImportPrefix({ prefix: IMPORT_PREFIX, strict: false });
  clearCategoryCache("cloudPki");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Cloud PKI bundled template contracts", () => {
  it("bundles 14 templates across Android, CloudPKI, iOS, macOS, and Windows", () => {
    const files = listAllCertificateFiles();
    const folders = readdirSync(CERTIFICATES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(files).toHaveLength(14);
    expect(folders).toEqual(["Android", "CloudPKI", "Windows", "iOS", "macOS"]);
  });

  it("defines valid CA properties, EKU hierarchy, macOS userChannel alignment, and zero secrets or runtime bindings", () => {
    const root = JSON.parse(readFileSync(path.join(CERTIFICATES_DIR, "CloudPKI/Cloud-PKI-Root-CA.json"), "utf8"));
    const issuing = JSON.parse(readFileSync(path.join(CERTIFICATES_DIR, "CloudPKI/Cloud-PKI-Issuing-CA.json"), "utf8"));

    for (const ca of [root, issuing]) {
      expect(ca["@odata.type"]).toBe("#microsoft.graph.cloudCertificationAuthority");
      expect(ca.commonName).toBeTruthy();
      expect(["rsa2048", "rsa3072", "rsa4096"]).toContain(ca.certificateKeySize);
      expect(["sha256", "sha384", "sha512"]).toContain(ca.cloudCertificationAuthorityHashingAlgorithm);
      const oids = (ca.extendedKeyUsages as Array<{ objectIdentifier: string }>).map((e) => e.objectIdentifier);
      expect(oids).toContain("1.3.6.1.5.5.7.3.2");
      expect(oids).not.toContain("2.5.29.37.0");
    }
    expect(root.cloudCertificationAuthorityType).toBe("rootCertificationAuthority");
    expect(issuing.cloudCertificationAuthorityType).toBe("issuingCertificationAuthority");
    expect(issuing.validityPeriodInYears).toBeLessThan(root.validityPeriodInYears);

    const rootOids = new Set((root.extendedKeyUsages as Array<{ objectIdentifier: string }>).map((e) => e.objectIdentifier));
    const issuingOids = new Set((issuing.extendedKeyUsages as Array<{ objectIdentifier: string }>).map((e) => e.objectIdentifier));
    for (const oid of issuingOids) expect(rootOids.has(oid)).toBe(true);

    const forbiddenKeys = [
      "id",
      "assignments",
      "trustedRootCertificate",
      "scepServerUrls",
      "rootCertificate@odata.bind",
      "certificationAuthorityIssuerId",
      "certificateDownloadUrl",
      "scepServerUrl",
      "certificateSigningRequest",
      "privateKey",
    ];

    for (const file of listAllCertificateFiles()) {
      const raw = readFileSync(path.join(CERTIFICATES_DIR, file), "utf8");
      expect(raw).not.toMatch(/PRIVATE KEY/);
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const forbidden of forbiddenKeys) {
        expect(parsed, `${file} must not contain ${forbidden}`).not.toHaveProperty(forbidden);
      }
      expect(parsed.roleScopeTagIds).toEqual(["0"]);
      if (file.includes("SCEP")) {
        const scepOids = (parsed.extendedKeyUsages as Array<{ objectIdentifier: string }>).map((e) => e.objectIdentifier);
        for (const oid of scepOids) expect(issuingOids.has(oid)).toBe(true);
      }
    }

    // Intune only links a macOS SCEP profile to trusted profiles on the same deployment channel.
    const macScep = JSON.parse(
      readFileSync(path.join(CERTIFICATES_DIR, "macOS/macOS-Cloud-PKI-SCEP-User-Certificate.json"), "utf8")
    );
    expect(macScep.certificateStore).toBe("user");
    expect(macScep.deploymentChannel).toBe("userChannel");
    for (const trustedFile of ["macOS/macOS-Cloud-PKI-Trusted-Root.json", "macOS/macOS-Cloud-PKI-Trusted-Issuing-CA.json"]) {
      const trusted = JSON.parse(readFileSync(path.join(CERTIFICATES_DIR, trustedFile), "utf8"));
      expect(trusted.deploymentChannel).toBe(macScep.deploymentChannel);
    }
  });

  it("loads all 14 templates in create dependency order and orders delete queues in reverse dependency order", async () => {
    const templates = await fetchCloudPkiTemplates();
    expect(templates).toHaveLength(14);
    expect(templates[0]._cloudPkiKind).toBe("RootCA");
    expect(templates[1]._cloudPkiKind).toBe("IssuingCA");
    expect(templates.slice(2, 10).every((t) => t._cloudPkiKind === "TrustedRoot")).toBe(true);
    expect(templates.slice(10).every((t) => t._cloudPkiKind === "Scep")).toBe(true);

    const createQueue = await buildTaskQueueAsync(["cloudPki"], "create");
    expect(createQueue[0].itemName).toBe(`${IMPORT_PREFIX}Cloud PKI Root CA`);
    expect(createQueue[1].itemName).toBe(`${IMPORT_PREFIX}Cloud PKI Issuing CA`);
    expect(createQueue.slice(10).every((t) => t.itemName.includes("SCEP"))).toBe(true);

    const deleteQueue = await buildTaskQueueAsync(["cloudPki"], "delete");
    expect(deleteQueue.slice(0, 4).every((t) => t.itemName.includes("SCEP"))).toBe(true);
    expect(deleteQueue.slice(4, 12).every((t) => t.itemName.includes("Trusted"))).toBe(true);
    expect(deleteQueue[12].itemName).toBe(`${IMPORT_PREFIX}Cloud PKI Issuing CA`);
    expect(deleteQueue[13].itemName).toBe(`${IMPORT_PREFIX}Cloud PKI Root CA`);

    // Direct selection in reverse order is also re-ordered into safe delete order.
    const directDeleteQueue = await buildTaskQueueAsync(["cloudPki"], "delete", {
      categorySelections: {
        cloudPki: {
          selectedItems: [
            `${IMPORT_PREFIX}Cloud PKI Root CA`,
            `${IMPORT_PREFIX}Cloud PKI Issuing CA`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
          ],
        },
      },
    });
    expect(directDeleteQueue.map((t) => t.itemName)).toEqual([
      `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
      `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
      `${IMPORT_PREFIX}Cloud PKI Issuing CA`,
      `${IMPORT_PREFIX}Cloud PKI Root CA`,
    ]);
  });
});

describe("Cloud PKI license gate (fail closed)", () => {
  it("skips every template with a clear message and makes zero Graph calls when the Cloud PKI license is missing", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph();
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: false,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results).toHaveLength(14);
    expect(results.every((r) => r.skipped && r.skipKind === "blocked")).toBe(true);
    expect(results[0].error).toBe(LICENSE_SKIP_REASONS.cloudPki);
    expect(state.creates).toHaveLength(0);
    expect(state.collections).toHaveLength(0);
  });

  it("skips every template in preview mode when the Cloud PKI license is missing", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph();
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: true,
      stopOnFirstError: false,
      hasCloudPkiLicense: false,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results).toHaveLength(14);
    expect(results.every((r) => r.skipped && r.error?.includes("license is missing"))).toBe(true);
    expect(state.creates).toHaveLength(0);
  });

  it("fails closed when hasCloudPkiLicense is omitted and subscribedSkus cannot be read", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      subscribedSkus: new Error("[403] subscribedSkus failed"),
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results).toHaveLength(14);
    expect(results.every((r) => r.skipped && r.skipKind === "blocked")).toBe(true);
    expect(results[0].error).toContain("could not be verified");
    expect(results[0].error).toContain("Nothing was created");
    expect(state.creates).toHaveLength(0);
    expect(state.collections).toEqual(["/subscribedSkus?$select=skuId,skuPartNumber,capabilityStatus,servicePlans"]);
  });
});

describe("Cloud PKI create and preview execution", () => {
  it("plans all 14 creates in preview mode without writes, certificate fetches, or CA polling", async () => {
    vi.useFakeTimers();
    const { client, state, wait } = createMockGraph();
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: true,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results).toHaveLength(14);
    expect(results.every((r) => r.success && !r.skipped)).toBe(true);
    expect(state.creates).toHaveLength(0);
    expect(state.deletes).toHaveLength(0);
    expect(wait).not.toHaveBeenCalled();
  });

  it("reports existing CAs as skipped and plans dependent profiles in preview mode", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      cas: [
        makeCa({ id: "root-1", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority" }),
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityIssuerId: "root-1" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: true,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results.slice(0, 2).every((r) => r.skipped && r.skipKind === "noOp")).toBe(true);
    expect(results.slice(2).every((r) => r.success && !r.skipped)).toBe(true);
    expect(state.creates).toHaveLength(0);
  });

  it("creates all 14 objects in dependency order with runtime references and no assignments", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph();
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results).toHaveLength(14);
    expect(results.every((r) => r.success && !r.skipped)).toBe(true);
    expect(state.creates).toHaveLength(14);

    const [rootCreate, issuingCreate, ...profileCreates] = state.creates;
    expect(rootCreate.endpoint).toBe(CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT);
    expect(rootCreate.body.displayName).toBe(`${IMPORT_PREFIX}Cloud PKI Root CA`);
    expect(rootCreate.body.description).toContain(HYDRATION_MARKER);
    expect(rootCreate.body).not.toHaveProperty("certificationAuthorityIssuerId");
    expect(rootCreate.body.roleScopeTagIds).toEqual(["0"]);

    expect(issuingCreate.endpoint).toBe(CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT);
    expect(issuingCreate.body.displayName).toBe(`${IMPORT_PREFIX}Cloud PKI Issuing CA`);
    expect(issuingCreate.body.certificationAuthorityIssuerId).toBe("id-1");

    for (const create of profileCreates) {
      expect(create.endpoint).toBe(CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT);
      expect(String(create.body.displayName)).toMatch(/^\[IHD\] /);
      expect(String(create.body.description)).toContain(HYDRATION_MARKER);
      expect(create.body).not.toHaveProperty("assignments");
      expect(create.body.roleScopeTagIds).toEqual(["0"]);
    }

    for (const platformPrefix of ["Windows", "macOS", "iOS", "Android Enterprise Fully Managed"]) {
      const platformCreates = state.creates
        .map((entry, index) => ({ ...entry, id: `id-${index + 1}`, index }))
        .filter((entry) => String(entry.body.displayName).startsWith(`${IMPORT_PREFIX}${platformPrefix} - `));

      const trustedRoot = platformCreates.find((e) => String(e.body.displayName).endsWith("Trusted Root Certificate"))!;
      const trustedIssuing = platformCreates.find((e) => String(e.body.displayName).endsWith("Trusted Issuing CA Certificate"))!;
      const scep = platformCreates.find((e) => String(e.body["@odata.type"]).endsWith("ScepCertificateProfile") || String(e.body["@odata.type"]).endsWith("SCEPCertificateProfile"))!;

      expect(trustedRoot.body.trustedRootCertificate).toBe(ROOT_CERT_BASE64);
      expect(trustedIssuing.body.trustedRootCertificate).toBe(ISSUING_CERT_BASE64);
      expect(scep.index).toBeGreaterThan(trustedRoot.index);
      expect(scep.body.scepServerUrls).toEqual([SCEP_URL]);
      expect(scep.body["rootCertificate@odata.bind"]).toBe(
        `https://graph.microsoft.com/beta/deviceManagement/deviceConfigurations('${trustedRoot.id}')`
      );
    }
  });

  it("reuses existing kit CAs and trusted root profile and never adopts untagged or unprefixed CAs", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      cas: [
        // Untagged CA with prefixed name and tagged CA with legacy unprefixed name must BOTH be ignored.
        makeCa({ id: "admin-root", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority", description: "Admin CA" }),
        makeCa({ id: "legacy-root", displayName: "Cloud PKI Root CA", cloudCertificationAuthorityType: "rootCertificationAuthority", description: HYDRATION_MARKER }),
        // Wrong CA type with root name must also be ignored.
        makeCa({ id: "wrong-type", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority" }),
      ],
      profiles: [
        {
          id: "trusted-win",
          "@odata.type": "#microsoft.graph.windows81TrustedRootCertificate",
          displayName: `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
          description: HYDRATION_MARKER,
        },
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create", {
      categorySelections: {
        cloudPki: {
          selectedItems: [
            `${IMPORT_PREFIX}Cloud PKI Root CA`,
            `${IMPORT_PREFIX}Cloud PKI Issuing CA`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Issuing CA Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
          ],
        },
      },
    });

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results.map((r) => (r.skipped ? "skipped" : "created"))).toEqual([
      "created",
      "created",
      "created",
      "skipped",
      "created",
    ]);
    // Fresh kit Root CA was created (id-1), Issuing CA links to id-1, and SCEP reuses existing trusted-win.
    expect(state.creates[0].body.cloudCertificationAuthorityType).toBe("rootCertificationAuthority");
    expect(state.creates[1].body.certificationAuthorityIssuerId).toBe("id-1");
    const scepCreate = state.creates.find((c) => c.body["@odata.type"] === "#microsoft.graph.windows81SCEPCertificateProfile");
    expect(scepCreate?.body["rootCertificate@odata.bind"]).toBe(
      "https://graph.microsoft.com/beta/deviceManagement/deviceConfigurations('trusted-win')"
    );
  });

  it("polls a newly created CA until active and skips dependents with a warning if it never becomes active", async () => {
    vi.useFakeTimers();
    const { client, state, wait } = createMockGraph({ createdCaStatus: "signingPending" });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create", {
      categorySelections: {
        cloudPki: {
          selectedItems: [
            `${IMPORT_PREFIX}Cloud PKI Root CA`,
            `${IMPORT_PREFIX}Cloud PKI Issuing CA`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
          ],
        },
      },
    });

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results[0].success).toBe(true);
    expect(results[0].warning).toContain("not active yet");
    expect(results[0].warning).toContain("Run the hydration again");
    expect(results.slice(1).every((r) => r.skipped && r.skipKind === "blocked")).toBe(true);
    expect(state.creates).toHaveLength(1);
    expect(wait).toHaveBeenCalledTimes(5);
  });

  it("waitForCloudPkiCaReady returns immediately when ready and polls until active otherwise", async () => {
    const readyCa = makeCa({
      id: "ca-ready",
      displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`,
      cloudCertificationAuthorityType: "rootCertificationAuthority",
    });
    const { client, wait } = createMockGraph();
    const context = { client, operationMode: "create", isPreview: false, stopOnFirstError: false } as ExecutionContext;

    expect(isCloudPkiCaReady(readyCa, ["certificateDownloadUrl"])).toBe(true);
    await expect(waitForCloudPkiCaReady(context, readyCa, ["certificateDownloadUrl"])).resolves.toBe(readyCa);
    expect(wait).not.toHaveBeenCalled();

    let reads = 0;
    (client.get as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      reads += 1;
      return reads < 2
        ? { id: "ca-1", certificationAuthorityStatus: "signingPending" }
        : { id: "ca-1", certificationAuthorityStatus: "active", certificateDownloadUrl: `data:application/x-x509-ca-cert;base64,${ROOT_CERT_BASE64}` };
    });
    const polled = await waitForCloudPkiCaReady(
      context,
      { id: "ca-1", certificationAuthorityStatus: "signingPending" },
      ["certificateDownloadUrl"],
      [1, 1, 1]
    );
    expect(polled.certificationAuthorityStatus).toBe("active");
    expect(reads).toBe(2);
  });

  it.each([
    ["revoked", "Run the delete to remove it"],
    ["paused", "Resume it in the Intune admin center"],
  ] as const)("stops at an existing %s kit CA without polling", async (status, expectedHint) => {
    vi.useFakeTimers();
    const { client, state, wait } = createMockGraph({
      cas: [
        makeCa({ id: "root-1", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority" }),
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: status, certificationAuthorityIssuerId: "root-1" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create", {
      categorySelections: {
        cloudPki: {
          selectedItems: [
            `${IMPORT_PREFIX}Cloud PKI Root CA`,
            `${IMPORT_PREFIX}Cloud PKI Issuing CA`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Issuing CA Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
          ],
        },
      },
    });

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    const scepResult = results.find((r) => r.task.itemName.includes("SCEP"))!;
    expect(scepResult.skipped).toBe(true);
    expect(scepResult.error).toContain(`is ${status}`);
    expect(scepResult.error).toContain(expectedHint);
    expect(state.creates.map((c) => c.body.displayName)).toEqual([
      `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
    ]);
    expect(wait).not.toHaveBeenCalled();
  });

  it("propagates issuing CA failure only to issuing-CA dependents while still creating trusted root profiles", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      failCreateFor: new Set([`${IMPORT_PREFIX}Cloud PKI Issuing CA`]),
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results.find((r) => r.task.itemName.endsWith("Cloud PKI Issuing CA"))?.success).toBe(false);
    const createdTrustedRoot = results.filter((r) => r.task.itemName.endsWith("Trusted Root Certificate") && r.success && !r.skipped);
    expect(createdTrustedRoot).toHaveLength(4);
    const skippedTrustedIssuing = results.filter((r) => r.task.itemName.endsWith("Trusted Issuing CA Certificate") && r.skipped);
    expect(skippedTrustedIssuing).toHaveLength(4);
    const skippedScep = results.filter((r) => r.task.itemName.includes("SCEP") && r.skipped);
    expect(skippedScep).toHaveLength(4);
    expect(skippedScep[0].error).toContain("Cloud PKI Issuing CA");
    expect(state.creates.filter((c) => String(c.body["@odata.type"]).toLowerCase().includes("scep"))).toHaveLength(0);
  });

  it("does not create CAs or dependents when existing CAs cannot be read", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({ failCaList: true });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create", {
      categorySelections: {
        cloudPki: {
          selectedItems: [
            `${IMPORT_PREFIX}Cloud PKI Root CA`,
            `${IMPORT_PREFIX}Cloud PKI Issuing CA`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
          ],
        },
      },
    });

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results.slice(0, 2).every((r) => !r.success && !r.skipped)).toBe(true);
    expect(results.slice(2).every((r) => r.skipped && r.skipKind === "blocked")).toBe(true);
    expect(state.creates).toHaveLength(0);
  });
});

describe("Cloud PKI safe delete execution", () => {
  it("deletes SCEP before trusted profiles, skips untagged admin duplicates, and keeps active CAs with manual steps", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      profiles: [
        { id: "admin-trusted", "@odata.type": "#microsoft.graph.windows81TrustedRootCertificate", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`, description: "Admin profile" },
        { id: "trusted-win", "@odata.type": "#microsoft.graph.windows81TrustedRootCertificate", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`, description: HYDRATION_MARKER },
        { id: "scep-win", "@odata.type": "#microsoft.graph.windows81SCEPCertificateProfile", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`, description: HYDRATION_MARKER },
      ],
      cas: [
        makeCa({ id: "root-1", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority" }),
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: "active", certificationAuthorityIssuerId: "root-1" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "delete");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(state.deletes).toEqual([
      `${CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT}/scep-win`,
      `${CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT}/trusted-win`,
    ]);
    const issuingResult = results.find((r) => r.task.itemName.endsWith("Cloud PKI Issuing CA"))!;
    expect(issuingResult.skipped).toBe(true);
    expect(issuingResult.skipKind).toBe("blocked");
    expect(issuingResult.error).toContain("CA status is 'active'");
    expect(issuingResult.error).toContain("does not revoke CAs");

    const rootResult = results.find((r) => r.task.itemName.endsWith("Cloud PKI Root CA"))!;
    expect(rootResult.skipped).toBe(true);
    expect(rootResult.skipKind).toBe("blocked");
    expect(rootResult.error).toContain("1 issuing CA(s) are still anchored to this root CA");
  });

  it("deletes a revoked issuing CA and then its root CA", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      cas: [
        makeCa({ id: "root-1", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority" }),
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: "revoked", certificationAuthorityIssuerId: "root-1" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "delete");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(state.deletes).toEqual([
      `${CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT}/issuing-1`,
      `${CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT}/root-1`,
    ]);
    expect(results.filter((r) => r.task.itemName.endsWith(" CA")).every((r) => r.success && !r.skipped)).toBe(true);
  });

  it("keeps a root CA that anchors an admin-owned issuing CA and never deletes unmarked CAs", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      cas: [
        makeCa({ id: "root-1", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority" }),
        makeCa({ id: "admin-issuing", displayName: "Contoso Issuing CA", cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: "revoked", certificationAuthorityIssuerId: "root-1", description: "Admin CA" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "delete");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(state.deletes).toHaveLength(0);
    expect(results.find((r) => r.task.itemName.endsWith("Cloud PKI Root CA"))?.skipped).toBe(true);
  });

  it.each([
    ["an admin-owned unprefixed", "Contoso Issuing CA"],
    ["a differently prefixed", "[Other] Cloud PKI Issuing CA"],
  ])("keeps a root CA anchoring %s issuing CA in strict prefix mode", async (_label, issuingName) => {
    vi.useFakeTimers();
    configureImportPrefix({ prefix: IMPORT_PREFIX, strict: true });
    const { client, state } = createMockGraph({
      cas: [
        makeCa({ id: "root-1", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority" }),
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: "revoked", certificationAuthorityIssuerId: "root-1" }),
        makeCa({ id: "foreign-issuing", displayName: issuingName, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: "active", certificationAuthorityIssuerId: "ROOT-1" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "delete");

    for (const isPreview of [true, false]) {
      const promise = executeTasks(tasks, {
        client,
        operationMode: "delete",
        isPreview,
        stopOnFirstError: false,
        hasCloudPkiLicense: true,
        strictPrefix: true,
      });
      await vi.runAllTimersAsync();
      const results = await promise;

      const rootResult = results.find((r) => r.task.itemName.endsWith("Cloud PKI Root CA"))!;
      expect(rootResult.success).toBe(false);
      expect(rootResult.skipped).toBe(true);
      expect(rootResult.skipKind).toBe("blocked");
      expect(rootResult.error).toContain("1 issuing CA(s) are still anchored to this root CA");
    }

    expect(state.deletes).toEqual([`${CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT}/issuing-1`]);
    expect(state.cas.map((ca) => ca.id).sort()).toEqual(["foreign-issuing", "root-1"]);
  });

  it("keeps the root CA when the fresh anchoring check cannot list tenant CAs", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      cas: [
        makeCa({ id: "root-1", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "delete");
    const getCollection = vi.mocked(client.getCollection);
    const original = getCollection.getMockImplementation()!;
    let caLists = 0;
    getCollection.mockImplementation(async (endpoint: string, ...rest: unknown[]) => {
      if (endpoint.startsWith(CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT) && ++caLists > 1) {
        throw Object.assign(new Error("[503] CA list failed"), { status: 503 });
      }
      return (original as (endpoint: string, ...args: unknown[]) => Promise<unknown[]>)(endpoint, ...rest);
    });

    const promise = executeTasks(tasks, {
      client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    const rootResult = results.find((r) => r.task.itemName.endsWith("Cloud PKI Root CA"))!;
    expect(rootResult.success).toBe(false);
    expect(rootResult.skipped).toBe(false);
    expect(rootResult.error).toContain("Safety checks did not complete, so the object was not deleted");
    expect(state.deletes).toHaveLength(0);
  });

  it("leaves shared CAs untouched and never lists cloudCertificationAuthority on profile-only deletes", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      profiles: [
        { id: "scep-win", "@odata.type": "#microsoft.graph.windows81SCEPCertificateProfile", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`, description: HYDRATION_MARKER },
        { id: "trusted-win", "@odata.type": "#microsoft.graph.windows81TrustedRootCertificate", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`, description: HYDRATION_MARKER },
      ],
      cas: [
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: "revoked" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "delete", {
      categorySelections: {
        cloudPki: {
          selectedItems: [
            `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
          ],
        },
      },
    });

    const promise = executeTasks(tasks, {
      client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    await promise;

    expect(state.deletes).toEqual([
      `${CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT}/scep-win`,
      `${CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT}/trusted-win`,
    ]);
    expect(state.collections.some((c) => c.startsWith(CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT))).toBe(false);
  });

  it("stops trusted profile and CA deletes when a SCEP profile delete fails or has active assignments", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      profiles: [
        { id: "scep-win", "@odata.type": "#microsoft.graph.windows81SCEPCertificateProfile", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`, description: HYDRATION_MARKER, assignments: [{ id: "assign-1" }] },
        { id: "trusted-win", "@odata.type": "#microsoft.graph.windows81TrustedRootCertificate", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`, description: HYDRATION_MARKER },
      ],
      cas: [
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: "revoked" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "delete");

    const promise = executeTasks(tasks, {
      client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(state.deletes).toHaveLength(0);
    expect(results.find((r) => r.task.itemName.includes("Windows - Cloud PKI Trusted Root"))?.error).toContain(
      "not all SCEP profiles"
    );
    expect(results.find((r) => r.task.itemName.endsWith("Cloud PKI Issuing CA"))?.error).toContain(
      "not all certificate profiles"
    );
  });

  it("stops CA deletes when a trusted profile delete fails, but continues past already-deleted SCEP profiles", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      profiles: [
        { id: "trusted-win", "@odata.type": "#microsoft.graph.windows81TrustedRootCertificate", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`, description: HYDRATION_MARKER },
      ],
      cas: [
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: "revoked" }),
      ],
      failDeleteFor: new Set(["trusted-win"]),
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "delete", {
      categorySelections: {
        cloudPki: {
          selectedItems: [
            `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
            `${IMPORT_PREFIX}Cloud PKI Issuing CA`,
          ],
        },
      },
    });

    const promise = executeTasks(tasks, {
      client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    // SCEP was already gone (noOp), so trusted delete ran and failed; CA delete was stopped.
    expect(results[0].skipped).toBe(true);
    expect(results[0].skipKind).toBe("noOp");
    expect(results[1].success).toBe(false);
    expect(results[1].skipped).toBe(false);
    expect(results[2].skipped).toBe(true);
    expect(results[2].error).toContain("not all certificate profiles");
    expect(state.deletes).toHaveLength(0);
  });

  it("resolves existing kit CAs from tenant cache when creating only platform profiles", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      cas: [
        makeCa({ id: "root-1", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority" }),
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityIssuerId: "root-1" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "create", {
      categorySelections: {
        cloudPki: {
          selectedItems: [
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
          ],
        },
      },
    });

    const promise = executeTasks(tasks, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(results.every((r) => r.success && !r.skipped)).toBe(true);
    expect(state.creates).toHaveLength(2);
    expect(state.creates[0].body.trustedRootCertificate).toBe(ROOT_CERT_BASE64);
    expect(state.creates[1].body["rootCertificate@odata.bind"]).toBe(
      "https://graph.microsoft.com/beta/deviceManagement/deviceConfigurations('id-1')"
    );
  });

  it("skips CA deletes when the CA list fails on a verified unlicensed tenant, but fails when licensed or unverifiable", async () => {
    vi.useFakeTimers();
    // Case 1: Verified unlicensed tenant
    const unlicensed = createMockGraph({ failCaList: true });
    const tasks1 = await buildTaskQueueAsync(["cloudPki"], "delete");
    const p1 = executeTasks(tasks1, {
      client: unlicensed.client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: false,
    });
    await vi.runAllTimersAsync();
    const res1 = await p1;
    const caResults1 = res1.filter((r) => r.task.itemName.endsWith(" CA"));
    expect(caResults1).toHaveLength(2);
    expect(caResults1.every((r) => r.skipped && r.skipKind === "noOp" && r.error?.includes("license is missing"))).toBe(true);

    // Case 2: Licensed tenant where CA list fails -> Failed
    const licensed = createMockGraph({ failCaList: true });
    const tasks2 = await buildTaskQueueAsync(["cloudPki"], "delete");
    const p2 = executeTasks(tasks2, {
      client: licensed.client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    await vi.runAllTimersAsync();
    const res2 = await p2;
    expect(res2.filter((r) => r.task.itemName.endsWith(" CA")).every((r) => !r.success && !r.skipped)).toBe(true);

    // Case 3: Unverifiable license + CA list failure -> Failed (does not pretend unlicensed)
    const unverifiable = createMockGraph({
      failCaList: true,
      subscribedSkus: new Error("[403] subscribedSkus read failed"),
    });
    const tasks3 = await buildTaskQueueAsync(["cloudPki"], "delete");
    const p3 = executeTasks(tasks3, {
      client: unverifiable.client,
      operationMode: "delete",
      isPreview: false,
      stopOnFirstError: false,
    });
    await vi.runAllTimersAsync();
    const res3 = await p3;
    expect(res3.filter((r) => r.task.itemName.endsWith(" CA")).every((r) => !r.success && !r.skipped)).toBe(true);
  });

  it("reports planned deletes in preview mode without writes, including revoked issuing CA and its anchored root CA", async () => {
    vi.useFakeTimers();
    const { client, state } = createMockGraph({
      profiles: [
        { id: "scep-win", "@odata.type": "#microsoft.graph.windows81SCEPCertificateProfile", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`, description: HYDRATION_MARKER },
        { id: "trusted-win", "@odata.type": "#microsoft.graph.windows81TrustedRootCertificate", displayName: `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`, description: HYDRATION_MARKER },
      ],
      cas: [
        makeCa({ id: "root-1", displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`, cloudCertificationAuthorityType: "rootCertificationAuthority" }),
        makeCa({ id: "issuing-1", displayName: `${IMPORT_PREFIX}Cloud PKI Issuing CA`, cloudCertificationAuthorityType: "issuingCertificationAuthority", certificationAuthorityStatus: "revoked", certificationAuthorityIssuerId: "root-1" }),
      ],
    });
    const tasks = await buildTaskQueueAsync(["cloudPki"], "delete", {
      categorySelections: {
        cloudPki: {
          selectedItems: [
            `${IMPORT_PREFIX}Windows - Cloud PKI SCEP User Certificate`,
            `${IMPORT_PREFIX}Windows - Cloud PKI Trusted Root Certificate`,
            `${IMPORT_PREFIX}Cloud PKI Issuing CA`,
            `${IMPORT_PREFIX}Cloud PKI Root CA`,
          ],
        },
      },
    });

    const promise = executeTasks(tasks, {
      client,
      operationMode: "delete",
      isPreview: true,
      stopOnFirstError: false,
      hasCloudPkiLicense: false,
    });
    await vi.runAllTimersAsync();
    const results = await promise;

    expect(state.deletes).toHaveLength(0);
    expect(results.every((r) => r.success && !r.skipped)).toBe(true);
  });

  it("returns error when called directly for a missing template or duplicate CA templates", async () => {
    const { client } = createMockGraph();
    const task: HydrationTask = {
      id: "t-1",
      category: "cloudPki",
      operation: "create",
      itemName: `${IMPORT_PREFIX}Missing Template`,
      status: "pending",
    };

    const missing = await executeCloudPkiTask(task, {
      client,
      operationMode: "create",
      isPreview: false,
      stopOnFirstError: false,
      hasCloudPkiLicense: true,
    });
    expect(missing.success).toBe(false);
    expect(missing.error).toBe("Template not found");

    const duplicateRoot: CloudPkiTemplate = {
      "@odata.type": "#microsoft.graph.cloudCertificationAuthority",
      displayName: `${IMPORT_PREFIX}Cloud PKI Root CA`,
      description: HYDRATION_MARKER,
      cloudCertificationAuthorityType: "rootCertificationAuthority",
      _cloudPkiFilePath: "Certificates/CloudPKI/Root1.json",
      _cloudPkiFolder: "CloudPKI",
      _cloudPkiKind: "RootCA",
    };
    cacheTemplates("cloudPki", [duplicateRoot, { ...duplicateRoot, _cloudPkiFilePath: "Certificates/CloudPKI/Root2.json" }]);
    const duplicateResult = await executeCloudPkiTask(
      { ...task, itemName: duplicateRoot.displayName },
      { client, operationMode: "create", isPreview: false, stopOnFirstError: false, hasCloudPkiLicense: true }
    );
    expect(duplicateResult.success).toBe(false);
    expect(duplicateResult.error).toContain("one root CA and one issuing CA");
  });
});
