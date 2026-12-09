/**
 * Win32 Autopilot Branding customization contracts.
 * Kept in types/ so hydration types stay independent of lib/ implementations.
 */

export const AUTOPILOT_BRANDING_APP_PACKAGE_NAMES = [
  "Clipchamp.Clipchamp",
  "Microsoft.BingNews",
  "Microsoft.BingWeather",
  "Microsoft.GamingApp",
  "Microsoft.GetHelp",
  "Microsoft.GetStarted",
  "Microsoft.Messaging",
  "Microsoft.Microsoft3DViewer",
  "Microsoft.MicrosoftOfficeHub",
  "Microsoft.MicrosoftSolitaireCollection",
  "Microsoft.MixedReality.Portal",
  "Microsoft.MSPaint",
  "Microsoft.News",
  "Microsoft.OneConnect",
  "Microsoft.OutlookForWindows",
  "Microsoft.People",
  "Microsoft.PowerAutomateDesktop",
  "Microsoft.Print3D",
  "Microsoft.SkypeApp",
  "microsoft.windowscommunicationsapps",
  "Microsoft.WindowsFeedbackHub",
  "Microsoft.WindowsMaps",
  "Microsoft.XboxApp",
  "Microsoft.YourPhone",
  "Microsoft.ZuneMusic",
  "Microsoft.ZuneVideo",
  "Microsoft.Xbox.TCUI",
  "Microsoft.XboxGameOverlay",
  "Microsoft.XboxGamingOverlay",
  "Microsoft.XboxIdentityProvider",
  "Microsoft.XboxSpeechToTextOverlay",
  "MicrosoftCorporationII.MicrosoftFamily",
  "MicrosoftTeams",
  "MSTeams",
  "Microsoft.M365Companions",
  "9NHT9RB2F4HD",
] as const;

export type AutopilotBrandingAppName = (typeof AUTOPILOT_BRANDING_APP_PACKAGE_NAMES)[number];

export const AUTOPILOT_BRANDING_TASK_NAMES = [
  "Disable-ABStartOnFirstLogon",
  "Hide-ABWidgets",
  "Disable-ABCopilotPWA",
  "Disable-ABEdgeDesktopShortcut",
  "Update-ABEdge",
  "Remove-ABEdgeBookmarks",
  "Disable-ABNetworkLocationFlyout",
  "Disable-ABAutoInstalledApps",
  "Update-ABApps",
] as const;

export type AutopilotBrandingTaskName = (typeof AUTOPILOT_BRANDING_TASK_NAMES)[number];

/** The user choices. Absent (undefined) means the kit configuration without change. */
export interface AutopilotBrandingCustomization {
  /** Apps that Remove-ABProvisionedApps removes. Empty disables the task. */
  removedApps: AutopilotBrandingAppName[];
  /** Tasks of AUTOPILOT_BRANDING_TASKS that run. */
  enabledTasks: AutopilotBrandingTaskName[];
}
