/**
 * Shared Cloud PKI template constants, types, and classification helpers.
 * Mirrors Templates/Certificates and Import-IntuneCloudPki in the PowerShell module.
 */

export const CLOUD_CERTIFICATION_AUTHORITY_ENDPOINT = "/deviceManagement/cloudCertificationAuthority";
export const CLOUD_PKI_DEVICE_CONFIGURATIONS_ENDPOINT = "/deviceManagement/deviceConfigurations";

export const CLOUD_CERTIFICATION_AUTHORITY_TYPE = "#microsoft.graph.cloudCertificationAuthority";
export const ROOT_CA_TYPE = "rootCertificationAuthority";
export const ISSUING_CA_TYPE = "issuingCertificationAuthority";
export const CLOUD_PKI_CA_FOLDER = "CloudPKI";

export type CloudPkiTemplateKind = "RootCA" | "IssuingCA" | "TrustedRoot" | "Scep";
export type CloudPkiCertSource = "RootCA" | "IssuingCA";

export interface CloudPkiTemplate {
  "@odata.type": string;
  displayName: string;
  description: string;
  cloudCertificationAuthorityType?: string;
  certFileName?: string;
  _cloudPkiFilePath: string;
  _cloudPkiFolder: string;
  _cloudPkiKind: CloudPkiTemplateKind;
  _cloudPkiCertSource?: CloudPkiCertSource;
  [key: string]: unknown;
}

export interface TenantCloudCertificationAuthority {
  id: string;
  displayName?: string;
  description?: string;
  cloudCertificationAuthorityType?: string;
  certificationAuthorityStatus?: string;
  certificationAuthorityIssuerId?: string;
  certificateDownloadUrl?: string;
  scepServerUrl?: string;
  "@odata.type"?: string;
}

/**
 * Classify a Cloud PKI template by its @odata.type and cloudCertificationAuthorityType.
 * Mirrors Import-IntuneCloudPki in the PowerShell module.
 */
export function classifyCloudPkiTemplate(
  odataType: string | undefined,
  caType: string | undefined
): CloudPkiTemplateKind | undefined {
  if (!odataType) return undefined;
  if (odataType === CLOUD_CERTIFICATION_AUTHORITY_TYPE) {
    if (caType === ROOT_CA_TYPE) return "RootCA";
    if (caType === ISSUING_CA_TYPE) return "IssuingCA";
    return undefined;
  }
  if (/^#microsoft\.graph\..*TrustedRootCertificate$/i.test(odataType)) {
    return "TrustedRoot";
  }
  if (/^#microsoft\.graph\..*ScepCertificateProfile$/i.test(odataType)) {
    return "Scep";
  }
  return undefined;
}

/** True for root and issuing CA template kinds. */
export function isCloudPkiCaKind(kind: CloudPkiTemplateKind | undefined): boolean {
  return kind === "RootCA" || kind === "IssuingCA";
}

/** Folder name immediately below Certificates/ (for example "CloudPKI", "Windows", "macOS", "iOS", "Android"). */
export function getCloudPkiFolder(filePath: string): string {
  const parts = filePath.replace(/\\/g, "/").split("/");
  return parts.length >= 2 ? (parts[parts.length - 2] ?? "") : "";
}

/** Base file name without extension (for example "Cloud-PKI-Root-CA"). */
export function getFileBaseName(filePathOrName: string): string {
  const fileName = filePathOrName.replace(/\\/g, "/").split("/").pop() ?? "";
  return fileName.replace(/\.[^.]+$/, "");
}

const CREATE_KIND_ORDER: Record<CloudPkiTemplateKind, number> = {
  RootCA: 0,
  IssuingCA: 1,
  TrustedRoot: 2,
  Scep: 3,
};

const DELETE_KIND_ORDER: Record<CloudPkiTemplateKind, number> = {
  Scep: 0,
  TrustedRoot: 1,
  IssuingCA: 2,
  RootCA: 3,
};

/**
 * Dependency rank of a Cloud PKI template kind for create or delete runs.
 * Create order: Root CA -> Issuing CA -> Trusted certificate profiles -> SCEP profiles.
 * Delete order: SCEP profiles -> Trusted certificate profiles -> Issuing CA -> Root CA.
 */
export function getCloudPkiKindOrder(
  kind: CloudPkiTemplateKind,
  operationMode: "create" | "delete"
): number {
  return operationMode === "delete" ? DELETE_KIND_ORDER[kind] : CREATE_KIND_ORDER[kind];
}

/** Sort Cloud PKI templates in deterministic dependency order. */
export function sortCloudPkiTemplates<T extends Pick<CloudPkiTemplate, "_cloudPkiKind" | "_cloudPkiFolder" | "displayName">>(
  templates: readonly T[],
  operationMode: "create" | "delete"
): T[] {
  return templates.toSorted((left, right) => {
    const kindDiff =
      getCloudPkiKindOrder(left._cloudPkiKind, operationMode) -
      getCloudPkiKindOrder(right._cloudPkiKind, operationMode);
    if (kindDiff !== 0) return kindDiff;
    const folderDiff = left._cloudPkiFolder.localeCompare(right._cloudPkiFolder, "en");
    if (folderDiff !== 0) return folderDiff;
    return left.displayName.localeCompare(right.displayName, "en");
  });
}
