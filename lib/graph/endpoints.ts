const GLOBAL_GRAPH_ENDPOINT = "https://graph.microsoft.com";

/**
 * A scope tag ID identifies a tag in one tenant only. An ID from the tenant where a template was
 * exported shows as "Scope tag deleted" in a different tenant. The built-in Default scope tag
 * ("0") exists in every tenant, so policy cleaners and app protection create replace template
 * scope tag values with it.
 */
export const DEFAULT_SCOPE_TAG_IDS: readonly string[] = ["0"];

/**
 * Get the Microsoft Graph endpoint for the supported global cloud.
 */
export function getGraphEndpoint(): string {
  return GLOBAL_GRAPH_ENDPOINT;
}
