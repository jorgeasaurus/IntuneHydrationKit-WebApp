/** Fields of a signed Azure upload URL that are safe to log. The signature, the path, and the query values are never in it. */
export interface UploadUrlDiagnostics {
  host: string;
  sv: string;
  st: string;
  se: string;
  sp: string;
  /** Seconds from `now` to the SAS expiry. Negative when the SAS expired, null when `se` does not parse. */
  sasExpiresInSeconds: number | null;
  /** Query parameter names, sorted and joined with ",". Only short lower-case names, and never a value. */
  sasParams: string;
}

/** A SAS parameter name. A longer or other name can be a valueless token, so it is not logged. */
const SAS_PARAM_NAME = /^[a-z]{1,16}$/;

/** Reads the allowed fields from a signed Azure Blob URL, so a log can tell SAS expiry from a signature fault. */
export function describeUploadUrl(uploadUrl: string, now: Date = new Date()): UploadUrlDiagnostics {
  let url: URL;
  try {
    url = new URL(uploadUrl);
  } catch {
    return { host: "", sv: "", st: "", se: "", sp: "", sasExpiresInSeconds: null, sasParams: "" };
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
    sasParams: [...new Set(url.searchParams.keys())].filter((name) => SAS_PARAM_NAME.test(name)).sort().join(","),
  };
}
