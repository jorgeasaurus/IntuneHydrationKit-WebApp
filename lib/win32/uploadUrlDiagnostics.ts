/** Fields of a signed Azure upload URL that are safe to log. The signature, path, and query are never in it. */
export interface UploadUrlDiagnostics {
  host: string;
  sv: string;
  st: string;
  se: string;
  sp: string;
  /** Seconds from `now` to the SAS expiry. Negative when the SAS expired, null when `se` does not parse. */
  sasExpiresInSeconds: number | null;
}

/** Reads the allowed fields from a signed Azure Blob URL, so a log can tell SAS expiry from a signature fault. */
export function describeUploadUrl(uploadUrl: string, now: Date = new Date()): UploadUrlDiagnostics {
  let url: URL;
  try {
    url = new URL(uploadUrl);
  } catch {
    return { host: "", sv: "", st: "", se: "", sp: "", sasExpiresInSeconds: null };
  }
  const query = (name: string) => url.searchParams.get(name) ?? "";
  const se = query("se");
  const expiry = se ? Date.parse(se) : Number.NaN;
  return {
    host: url.host,
    sv: query("sv"),
    st: query("st"),
    se,
    sp: query("sp"),
    sasExpiresInSeconds: Number.isNaN(expiry) ? null : Math.floor((expiry - now.getTime()) / 1000),
  };
}
