/**
 * The /api/win32-upload route handler, called in this process. A run outside the browser
 * (the smoke runner) passes it to configureWin32UploadRelay, so its Win32 uploads go through
 * the relay code that the deployed site runs: the same-origin check, the Graph check of the
 * upload target with the caller's token, and the block upload to Azure with the global fetch.
 * App code must not import this module: it loads the route handler.
 */
import { POST } from "@/app/api/win32-upload/route";
import type { Win32UploadRelay } from "@/lib/graph/win32Apps";

/** The route accepts a request whose Origin is the origin of the request URL. */
const RELAY_URL = new URL("http://localhost/api/win32-upload");

export const inProcessWin32UploadRelay: Win32UploadRelay = (request) => {
  const headers = new Headers(request.headers);
  headers.set("Origin", RELAY_URL.origin);
  // A browser sends the length of the package, and the route compares it with the declared size.
  if (request.body instanceof Blob) headers.set("Content-Length", String(request.body.size));
  return POST(new Request(RELAY_URL, { ...request, headers }));
};
