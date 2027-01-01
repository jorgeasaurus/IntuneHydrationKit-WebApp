/**
 * The Graph collections (paths without the version) in which the web app engine creates objects.
 * The fake tenant serves them, and the runner records a POST to one of them as a created object.
 */
export const GRAPH_COLLECTIONS = [
  "/groups",
  "/deviceManagement/assignmentFilters",
  "/deviceManagement/deviceCompliancePolicies",
  "/deviceManagement/compliancePolicies",
  "/deviceManagement/deviceComplianceScripts",
  "/deviceManagement/configurationPolicies",
  "/deviceManagement/deviceConfigurations",
  "/deviceManagement/cloudCertificationAuthority",
  "/deviceManagement/groupPolicyConfigurations",
  "/deviceManagement/intents",
  "/deviceManagement/windowsDriverUpdateProfiles",
  "/deviceManagement/windowsAutopilotDeploymentProfiles",
  "/deviceManagement/deviceEnrollmentConfigurations",
  "/deviceManagement/depOnboardingSettings",
  "/deviceManagement/notificationMessageTemplates",
  "/deviceManagement/deviceHealthScripts",
  "/deviceManagement/windowsFeatureUpdateProfiles",
  "/deviceManagement/windowsQualityUpdatePolicies",
  "/deviceAppManagement/iosManagedAppProtections",
  "/deviceAppManagement/androidManagedAppProtections",
  "/identity/conditionalAccess/policies",
  "/deviceAppManagement/mobileApps",
] as const;

export type GraphCollection = (typeof GRAPH_COLLECTIONS)[number];
