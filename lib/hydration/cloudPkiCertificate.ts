/**
 * Reads and validates the public X.509 CA certificate from a Cloud PKI CA's certificateDownloadUrl.
 * Mirrors Get-HydrationCloudPkiCertificateContent.ps1 in the PowerShell module:
 * accepts data: URIs or HTTP(S) URLs, accepts DER or PEM encoding, validates the ASN.1 DER
 * X.509 Certificate structure, and returns the DER bytes as base64 for trustedRootCertificate.
 * Only public CA certificates are handled; no private keys or secrets are read or stored.
 */

import { bytesToBase64 } from "@/lib/utils/base64";

const CERTIFICATE_FETCH_TIMEOUT_MS = 30_000;
const DATA_URI_BASE64_PATTERN = /^data:[^,]*;base64,(.+)$/s;
const HTTP_URL_PATTERN = /^https?:\/\//i;
const PEM_CERTIFICATE_PATTERN = /-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const TAG_INTEGER = 0x02;
const TAG_BIT_STRING = 0x03;
const TAG_OBJECT_IDENTIFIER = 0x06;
const TAG_UTC_TIME = 0x17;
const TAG_GENERALIZED_TIME = 0x18;
const TAG_SEQUENCE = 0x30;
const TAG_CONTEXT_EXPLICIT_0 = 0xa0;
const TAG_CONTEXT_IMPLICIT_1 = 0x81;
const TAG_CONTEXT_IMPLICIT_2 = 0x82;
const TAG_CONTEXT_EXPLICIT_3 = 0xa3;

interface DerElement {
  tag: number;
  valueStart: number;
  valueEnd: number;
  end: number;
}

function decodeBase64Strict(raw: string): Uint8Array {
  const cleaned = raw.replace(/\s+/g, "");
  if (cleaned.length === 0 || cleaned.length % 4 !== 0 || !BASE64_PATTERN.test(cleaned)) {
    throw new Error("invalid base64 encoding");
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function byteAt(bytes: Uint8Array, index: number): number {
  const value = bytes[index];
  if (value === undefined) {
    throw new Error("unexpected end of ASN.1 DER data");
  }
  return value;
}

function readDerElement(bytes: Uint8Array, offset: number, limit: number): DerElement {
  if (offset + 2 > limit) {
    throw new Error("unexpected end of ASN.1 DER data");
  }

  const tag = byteAt(bytes, offset);
  const lengthByte = byteAt(bytes, offset + 1);
  let length: number;
  let valueStart: number;

  if (lengthByte < 0x80) {
    length = lengthByte;
    valueStart = offset + 2;
  } else {
    const lengthOctets = lengthByte & 0x7f;
    if (lengthOctets === 0 || lengthOctets > 4) {
      throw new Error("unsupported ASN.1 DER length encoding");
    }
    if (offset + 2 + lengthOctets > limit) {
      throw new Error("truncated ASN.1 DER length");
    }
    if (bytes[offset + 2] === 0) {
      throw new Error("non-canonical ASN.1 DER length");
    }
    length = 0;
    for (let i = 0; i < lengthOctets; i += 1) {
      length = length * 256 + byteAt(bytes, offset + 2 + i);
    }
    if (length < 0x80) {
      throw new Error("non-canonical ASN.1 DER length");
    }
    valueStart = offset + 2 + lengthOctets;
  }

  const valueEnd = valueStart + length;
  if (valueEnd > limit) {
    throw new Error("ASN.1 DER element extends past buffer boundary");
  }

  return { tag, valueStart, valueEnd, end: valueEnd };
}

function readRequiredTag(bytes: Uint8Array, offset: number, limit: number, expectedTag: number, label: string): DerElement {
  const element = readDerElement(bytes, offset, limit);
  if (element.tag !== expectedTag) {
    throw new Error(`expected ${label}`);
  }
  return element;
}

function validateAlgorithmIdentifier(bytes: Uint8Array, element: DerElement, label: string): void {
  const oid = readRequiredTag(bytes, element.valueStart, element.valueEnd, TAG_OBJECT_IDENTIFIER, `${label} OID`);
  if (oid.valueEnd === oid.valueStart) {
    throw new Error(`${label} OID is empty`);
  }
  let cursor = oid.end;
  if (cursor < element.valueEnd) {
    const params = readDerElement(bytes, cursor, element.valueEnd);
    cursor = params.end;
  }
  if (cursor !== element.valueEnd) {
    throw new Error(`${label} has trailing bytes`);
  }
}

function validateBitString(bytes: Uint8Array, element: DerElement, label: string): void {
  if (element.valueEnd - element.valueStart < 1) {
    throw new Error(`${label} is empty`);
  }
  const unusedBits = byteAt(bytes, element.valueStart);
  if (unusedBits > 7) {
    throw new Error(`${label} has invalid unused bit count`);
  }
}

function validateTbsCertificate(bytes: Uint8Array, tbs: DerElement): void {
  let cursor = tbs.valueStart;
  const limit = tbs.valueEnd;

  // Optional [0] EXPLICIT Version (v1 = 0, v2 = 1, v3 = 2)
  if (cursor < limit && bytes[cursor] === TAG_CONTEXT_EXPLICIT_0) {
    const versionWrapper = readDerElement(bytes, cursor, limit);
    const versionInt = readRequiredTag(bytes, versionWrapper.valueStart, versionWrapper.valueEnd, TAG_INTEGER, "certificate version");
    if (versionInt.end !== versionWrapper.valueEnd || versionInt.valueEnd - versionInt.valueStart !== 1 || byteAt(bytes, versionInt.valueStart) > 2) {
      throw new Error("invalid X.509 version");
    }
    cursor = versionWrapper.end;
  }

  // serialNumber INTEGER
  const serial = readRequiredTag(bytes, cursor, limit, TAG_INTEGER, "serialNumber");
  if (serial.valueEnd === serial.valueStart) {
    throw new Error("serialNumber is empty");
  }
  cursor = serial.end;

  // signature AlgorithmIdentifier
  const signatureAlg = readRequiredTag(bytes, cursor, limit, TAG_SEQUENCE, "tbsCertificate.signature");
  validateAlgorithmIdentifier(bytes, signatureAlg, "tbsCertificate.signature");
  cursor = signatureAlg.end;

  // issuer Name (SEQUENCE)
  const issuer = readRequiredTag(bytes, cursor, limit, TAG_SEQUENCE, "issuer");
  cursor = issuer.end;

  // validity Validity (SEQUENCE of two UTCTime or GeneralizedTime values)
  const validity = readRequiredTag(bytes, cursor, limit, TAG_SEQUENCE, "validity");
  const notBefore = readDerElement(bytes, validity.valueStart, validity.valueEnd);
  if (notBefore.tag !== TAG_UTC_TIME && notBefore.tag !== TAG_GENERALIZED_TIME) {
    throw new Error("expected validity.notBefore time");
  }
  const notAfter = readDerElement(bytes, notBefore.end, validity.valueEnd);
  if ((notAfter.tag !== TAG_UTC_TIME && notAfter.tag !== TAG_GENERALIZED_TIME) || notAfter.end !== validity.valueEnd) {
    throw new Error("expected validity.notAfter time");
  }
  cursor = validity.end;

  // subject Name (SEQUENCE)
  const subject = readRequiredTag(bytes, cursor, limit, TAG_SEQUENCE, "subject");
  cursor = subject.end;

  // subjectPublicKeyInfo SubjectPublicKeyInfo (SEQUENCE { algorithm, subjectPublicKey })
  const spki = readRequiredTag(bytes, cursor, limit, TAG_SEQUENCE, "subjectPublicKeyInfo");
  const spkiAlg = readRequiredTag(bytes, spki.valueStart, spki.valueEnd, TAG_SEQUENCE, "subjectPublicKeyInfo.algorithm");
  validateAlgorithmIdentifier(bytes, spkiAlg, "subjectPublicKeyInfo.algorithm");
  const spkiKey = readRequiredTag(bytes, spkiAlg.end, spki.valueEnd, TAG_BIT_STRING, "subjectPublicKeyInfo.subjectPublicKey");
  validateBitString(bytes, spkiKey, "subjectPublicKeyInfo.subjectPublicKey");
  if (spkiKey.end !== spki.valueEnd) {
    throw new Error("subjectPublicKeyInfo has trailing bytes");
  }
  cursor = spki.end;

  // Optional fields: issuerUniqueID [1], subjectUniqueID [2], extensions [3]
  const optionalOrder = [TAG_CONTEXT_IMPLICIT_1, TAG_CONTEXT_IMPLICIT_2, TAG_CONTEXT_EXPLICIT_3];
  let minOptionalIndex = 0;
  while (cursor < limit) {
    const field = readDerElement(bytes, cursor, limit);
    const optionalIndex = optionalOrder.indexOf(field.tag);
    if (optionalIndex === -1 || optionalIndex < minOptionalIndex) {
      throw new Error("unexpected field in tbsCertificate");
    }
    minOptionalIndex = optionalIndex + 1;
    cursor = field.end;
  }
}

/**
 * Validate that a byte array is a structurally valid ASN.1 DER X.509 certificate (RFC 5280).
 * Throws an Error describing the structural problem when invalid.
 */
export function validateX509DerCertificate(derBytes: Uint8Array): void {
  if (derBytes.length === 0) {
    throw new Error("certificate content is empty");
  }

  const outer = readRequiredTag(derBytes, 0, derBytes.length, TAG_SEQUENCE, "Certificate SEQUENCE");
  if (outer.end !== derBytes.length) {
    throw new Error("trailing bytes after Certificate SEQUENCE");
  }

  const tbs = readRequiredTag(derBytes, outer.valueStart, outer.valueEnd, TAG_SEQUENCE, "tbsCertificate");
  validateTbsCertificate(derBytes, tbs);

  const signatureAlgorithm = readRequiredTag(derBytes, tbs.end, outer.valueEnd, TAG_SEQUENCE, "signatureAlgorithm");
  validateAlgorithmIdentifier(derBytes, signatureAlgorithm, "signatureAlgorithm");

  const signatureValue = readRequiredTag(derBytes, signatureAlgorithm.end, outer.valueEnd, TAG_BIT_STRING, "signatureValue");
  validateBitString(derBytes, signatureValue, "signatureValue");

  if (signatureValue.end !== outer.valueEnd) {
    throw new Error("trailing bytes inside Certificate SEQUENCE");
  }
}

/**
 * Returns the base64 DER content of a Cloud PKI CA certificate from its certificateDownloadUrl.
 * Accepts data: URIs and HTTP(S) URLs, in DER or PEM format, validates X.509 structure,
 * and returns canonical base64 DER bytes.
 */
export async function getCloudPkiCertificateContent(certificateDownloadUrl: string): Promise<string> {
  let bytes: Uint8Array;
  const dataUriPayload = DATA_URI_BASE64_PATTERN.exec(certificateDownloadUrl)?.[1];

  if (dataUriPayload !== undefined) {
    try {
      bytes = decodeBase64Strict(dataUriPayload);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`The CA certificate download is not a valid X.509 certificate: ${reason}`);
    }
  } else if (HTTP_URL_PATTERN.test(certificateDownloadUrl)) {
    const response = await fetch(certificateDownloadUrl, {
      signal: AbortSignal.timeout(CERTIFICATE_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(
        `Failed to download CA certificate from ${certificateDownloadUrl}: HTTP ${response.status} ${response.statusText}`
      );
    }
    bytes = new Uint8Array(await response.arrayBuffer());
  } else {
    throw new Error(`Unsupported certificate download URL format: ${certificateDownloadUrl}`);
  }

  // Decode as ASCII to check for PEM armor without corrupting raw binary bytes if DER.
  let asciiText = "";
  for (const byte of bytes) {
    asciiText += String.fromCharCode(byte);
  }
  const pemPayload = PEM_CERTIFICATE_PATTERN.exec(asciiText)?.[1];
  if (pemPayload !== undefined) {
    try {
      bytes = decodeBase64Strict(pemPayload);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`The CA certificate download is not a valid X.509 certificate: ${reason}`);
    }
  }

  try {
    validateX509DerCertificate(bytes);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`The CA certificate download is not a valid X.509 certificate: ${reason}`);
  }

  return bytesToBase64(bytes);
}
