import { afterEach, describe, expect, it, vi } from "vitest";
import { X509Certificate, generateKeyPairSync } from "node:crypto";

import { getCloudPkiCertificateContent, validateX509DerCertificate } from "@/lib/hydration/cloudPkiCertificate";

/**
 * Build a minimal structurally valid ASN.1 DER X.509 v3 certificate using a fresh ephemeral
 * public key only (no private key is persisted or stored anywhere in the repository).
 */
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

function createTestCertificateDer(commonName = "IHD Test Root"): Uint8Array {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spkiDer = new Uint8Array(publicKey.export({ type: "spki", format: "der" }));
  // ecdsa-with-SHA256 OID 1.2.840.10045.4.3.2
  const sigAlg = derTlv(0x30, derTlv(0x06, [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
  // CN=<commonName>
  const cnOid = derTlv(0x06, [0x55, 0x04, 0x03]);
  const cnVal = derTlv(0x0c, new TextEncoder().encode(commonName));
  const rdn = derTlv(0x31, derTlv(0x30, concatBytes(cnOid, cnVal)));
  const name = derTlv(0x30, rdn);
  const validity = derTlv(
    0x30,
    concatBytes(
      derTlv(0x17, new TextEncoder().encode("260101000000Z")),
      derTlv(0x17, new TextEncoder().encode("360101000000Z"))
    )
  );
  const version = derTlv(0xa0, derTlv(0x02, [0x02])); // v3
  const serial = derTlv(0x02, [0x01, 0x02, 0x03]);
  const tbs = derTlv(0x30, concatBytes(version, serial, sigAlg, name, validity, name, spkiDer));
  // Valid DER BIT STRING with 0 unused bits containing dummy signature bytes
  const sigValue = derTlv(0x03, concatBytes(Uint8Array.from([0x00]), derTlv(0x30, concatBytes(derTlv(0x02, [0x01]), derTlv(0x02, [0x01])))));
  return derTlv(0x30, concatBytes(tbs, sigAlg, sigValue));
}

const TEST_CERT_DER = createTestCertificateDer("IHD Test Root");
const TEST_CERT_BASE64 = Buffer.from(TEST_CERT_DER).toString("base64");
const TEST_CERT_PEM = `-----BEGIN CERTIFICATE-----\n${TEST_CERT_BASE64.match(/.{1,64}/g)?.join("\n")}\n-----END CERTIFICATE-----\n`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("cloudPkiCertificate", () => {
  it("uses a fixture that Node crypto X509Certificate also recognizes as valid X.509", () => {
    const parsed = new X509Certificate(TEST_CERT_DER);
    expect(parsed.subject).toContain("CN=IHD Test Root");
    expect(() => validateX509DerCertificate(TEST_CERT_DER)).not.toThrow();
  });

  it("returns canonical base64 DER from a DER data URI", async () => {
    const result = await getCloudPkiCertificateContent(
      `data:application/x-x509-ca-cert;base64,${TEST_CERT_BASE64}`
    );

    expect(result).toBe(TEST_CERT_BASE64);
  });

  it("accepts a PEM certificate inside a data URI", async () => {
    const pemBase64 = Buffer.from(TEST_CERT_PEM, "ascii").toString("base64");

    const result = await getCloudPkiCertificateContent(
      `data:application/x-pem-file;base64,${pemBase64}`
    );

    expect(result).toBe(TEST_CERT_BASE64);
  });

  it.each(["DER", "PEM"] as const)(
    "downloads and validates %s certificates from an HTTP(S) URL",
    async (format) => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(format === "DER" ? Buffer.from(TEST_CERT_DER) : TEST_CERT_PEM, { status: 200 })
      );
      vi.stubGlobal("fetch", fetchMock);

      const url = "https://primary-cdn.pki.azure.net/ca/root.cer";
      const result = await getCloudPkiCertificateContent(url);

      expect(result).toBe(TEST_CERT_BASE64);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(url, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    }
  );

  it("throws when downloaded HTTP response is not OK", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Not Found", { status: 404, statusText: "Not Found" }))
    );

    await expect(
      getCloudPkiCertificateContent("https://primary-cdn.pki.azure.net/ca/missing.cer")
    ).rejects.toThrow("HTTP 404 Not Found");
  });

  it("throws for content that is not an X.509 certificate", async () => {
    const notCert = Buffer.from("not a certificate", "ascii").toString("base64");

    await expect(
      getCloudPkiCertificateContent(`data:application/x-x509-ca-cert;base64,${notCert}`)
    ).rejects.toThrow("not a valid X.509 certificate");
  });

  it("rejects truncated DER and trailing garbage bytes", () => {
    expect(() => validateX509DerCertificate(TEST_CERT_DER.subarray(0, TEST_CERT_DER.length - 5))).toThrow();
    expect(() => validateX509DerCertificate(concatBytes(TEST_CERT_DER, Uint8Array.from([0x00])))).toThrow(
      "trailing bytes"
    );
    expect(() => validateX509DerCertificate(new Uint8Array())).toThrow("empty");
  });

  it("throws for an unsupported URL format", async () => {
    await expect(getCloudPkiCertificateContent("ftp://example.com/root.cer")).rejects.toThrow(
      "Unsupported certificate download URL format"
    );
  });
});
