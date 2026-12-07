/**
 * Microsoft Graph API operations for Compliance Policies
 */

import { GraphClient } from "./client";
import { CompliancePolicy } from "@/types/graph";
import {
  HYDRATION_MARKER,
  addHydrationMarker,
  addImportPrefix,
  hasHydrationMarker,
  isRunVisibleName,
  isStrictPrefix,
} from "@/lib/utils/hydrationMarker";

export const COMPLIANCE_SCRIPTS_ENDPOINT = "/deviceManagement/deviceComplianceScripts";

/**
 * Interface for device compliance script definition (stored in template)
 */
interface DeviceComplianceScriptDefinition {
  displayName?: string;
  description?: string;
  publisher?: string;
  runAs32Bit?: boolean;
  runAsAccount?: string;
  enforceSignatureCheck?: boolean;
  detectionScriptContentBase64?: string;
  rules?: unknown;
}

/**
 * Interface for device compliance script (API response)
 */
interface DeviceComplianceScript {
  id: string;
  displayName: string;
  description?: string;
}

/**
 * Display name of the compliance script that a Custom Compliance template creates, or
 * undefined for a template without a script definition. In strict prefix mode the name
 * has the run prefix.
 */
export function getComplianceScriptDisplayName(policy: {
  displayName?: string;
  deviceCompliancePolicyScriptDefinition?: { displayName?: string };
}): string | undefined {
  const definition = policy.deviceCompliancePolicyScriptDefinition;
  if (!definition) return undefined;
  const displayName = definition.displayName || `${policy.displayName} Script`;
  return isStrictPrefix() ? addImportPrefix(displayName) : displayName;
}

/**
 * True when a create can use the script as its own: any script outside strict prefix mode,
 * in strict mode only a script with the run prefix and the hydration marker.
 */
function isOwnComplianceScript(displayName: unknown, description: unknown): boolean {
  return (
    !isStrictPrefix() ||
    (typeof displayName === "string" &&
      isRunVisibleName(displayName) &&
      typeof description === "string" &&
      hasHydrationMarker(description))
  );
}

/**
 * Get a device compliance script by display name that a create can use as its own.
 */
async function getDeviceComplianceScriptByName(
  client: GraphClient,
  displayName: string
): Promise<DeviceComplianceScript | null> {
  const scripts = await client.getCollection<DeviceComplianceScript>(COMPLIANCE_SCRIPTS_ENDPOINT);
  return scripts.find(
    (s) => s.displayName.toLowerCase() === displayName.toLowerCase() && isOwnComplianceScript(s.displayName, s.description)
  ) || null;
}

/**
 * Find the compliance script that a strict prefix run deletes: the script with this
 * name and the run prefix, preferring one with the hydration marker. The caller checks the marker.
 */
export async function findComplianceScriptForDelete(
  client: GraphClient,
  displayName: string
): Promise<DeviceComplianceScript | null> {
  const scripts = await client.getCollection<DeviceComplianceScript>(COMPLIANCE_SCRIPTS_ENDPOINT);
  const named = scripts.filter(
    (s) => isRunVisibleName(s.displayName) && s.displayName.toLowerCase() === displayName.toLowerCase()
  );
  return named.find((s) => hasHydrationMarker(s.description)) ?? named[0] ?? null;
}

/**
 * Create a device compliance script for Custom Compliance
 */
async function createDeviceComplianceScript(
  client: GraphClient,
  definition: DeviceComplianceScriptDefinition,
  displayName: string
): Promise<DeviceComplianceScript> {
  const scriptBody = {
    displayName,
    description: isStrictPrefix() ? addHydrationMarker(definition.description) : definition.description || "",
    publisher: definition.publisher || "Publisher",
    runAs32Bit: Boolean(definition.runAs32Bit),
    runAsAccount: definition.runAsAccount || "system",
    enforceSignatureCheck: Boolean(definition.enforceSignatureCheck),
    detectionScriptContent: definition.detectionScriptContentBase64,
  };

  // After a lost response, the lookup takes only a script that the create can use as its own.
  return client.post<DeviceComplianceScript>(COMPLIANCE_SCRIPTS_ENDPOINT, scriptBody, "beta", (found) =>
    isOwnComplianceScript(found.displayName, found.description)
  );
}

/**
 * Get all compliance policies in the tenant
 */
async function getAllCompliancePolicies(
  client: GraphClient
): Promise<CompliancePolicy[]> {
  return client.getCollection<CompliancePolicy>("/deviceManagement/deviceCompliancePolicies");
}

/**
 * Get a compliance policy by display name
 */
async function getCompliancePolicyByName(
  client: GraphClient,
  displayName: string
): Promise<CompliancePolicy | null> {
  const policies = await getAllCompliancePolicies(client);
  const found = policies.find(
    (policy) => isRunVisibleName(policy.displayName) && policy.displayName.toLowerCase() === displayName.toLowerCase()
  );
  return found || null;
}

/**
 * Check if a compliance policy exists by display name (case-insensitive)
 */
export async function compliancePolicyExists(
  client: GraphClient,
  displayName: string
): Promise<boolean> {
  const policy = await getCompliancePolicyByName(client, displayName);
  return policy !== null;
}

/**
 * Create a new compliance policy
 * Handles Custom Compliance policies by first creating the compliance script
 */
export async function createCompliancePolicy(
  client: GraphClient,
  policy: CompliancePolicy
): Promise<CompliancePolicy> {
  // Deep clone to avoid mutating original
  const policyBody = structuredClone(policy) as CompliancePolicy & {
    deviceCompliancePolicyScript?: {
      displayName?: string;
      deviceComplianceScriptId?: string;
      rulesContent?: string;
    };
    deviceCompliancePolicyScriptDefinition?: DeviceComplianceScriptDefinition;
  };

  // Ensure the hydration marker is in the description
  if (!hasHydrationMarker(policyBody.description)) {
    policyBody.description = `${policyBody.description || ""} ${HYDRATION_MARKER}`.trim();
  }

  // Handle Custom Compliance policies with deviceCompliancePolicyScript
  // Case 1: Both script reference and definition exist - create script and set IDs
  // Case 2: Only script reference exists without definition - clean invalid properties
  if (policyBody.deviceCompliancePolicyScript) {
    if (policyBody.deviceCompliancePolicyScriptDefinition) {
      // Case 1: We have the full definition - create the script
      const scriptDefinition = policyBody.deviceCompliancePolicyScriptDefinition;
      const scriptDisplayName = getComplianceScriptDisplayName(policyBody) as string;

      // Step 1: Check if compliance script already exists or create it
      let scriptId: string;
      const existingScript = await getDeviceComplianceScriptByName(client, scriptDisplayName);

      if (existingScript) {
        scriptId = existingScript.id;
      } else if (scriptDefinition.detectionScriptContentBase64) {
        // Create the compliance script
        const newScript = await createDeviceComplianceScript(client, scriptDefinition, scriptDisplayName);
        scriptId = newScript.id;
      } else {
        throw new Error(
          `Custom Compliance policy "${policyBody.displayName}" missing detectionScriptContentBase64 in deviceCompliancePolicyScriptDefinition`
        );
      }

      // Step 2: Convert rules to base64
      if (!scriptDefinition.rules) {
        throw new Error(
          `Custom Compliance policy "${policyBody.displayName}" missing rules in deviceCompliancePolicyScriptDefinition`
        );
      }

      const rulesJson = JSON.stringify(scriptDefinition.rules);
      const rulesBase64 = btoa(unescape(encodeURIComponent(rulesJson)));

      // Step 3: Update the policy body with resolved values
      policyBody.deviceCompliancePolicyScript = {
        deviceComplianceScriptId: scriptId,
        rulesContent: rulesBase64,
      };

      // Remove the script definition (internal helper, not part of API)
      delete policyBody.deviceCompliancePolicyScriptDefinition;
    } else {
      // Case 2: Script reference exists but no definition - clean invalid properties
      // Only keep valid properties: deviceComplianceScriptId, rulesContent
      const scriptRef = policyBody.deviceCompliancePolicyScript;
      if (scriptRef && typeof scriptRef === "object") {
        policyBody.deviceCompliancePolicyScript = {
          deviceComplianceScriptId: scriptRef.deviceComplianceScriptId,
          rulesContent: scriptRef.rulesContent,
        };
      }
    }
  }

  // Use postNoRetry to avoid duplicate creation on 504 timeout
  // Compliance policy creation often returns 504 but the policy IS created
  return client.postNoRetry<CompliancePolicy>(
    "/deviceManagement/deviceCompliancePolicies",
    policyBody
  );
}

