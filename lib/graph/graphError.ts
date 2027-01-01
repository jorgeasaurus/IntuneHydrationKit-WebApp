export interface ParsedGraphError {
  message?: string;
  code?: string;
  innerMessage?: string;
}

/**
 * Extract message, most-specific error code, and inner message from a Microsoft Graph or
 * Intune error payload. Shared by direct HTTP responses and $batch sub-responses.
 */
export function parseGraphErrorBody(payload: unknown): ParsedGraphError {
  if (!payload || typeof payload !== "object") {
    return {};
  }

  const data = payload as Record<string, unknown>;
  const error = data.error as Record<string, unknown> | undefined;

  let message: string | undefined;
  let code: string | undefined;
  let innerMessage: string | undefined;

  if (error && typeof error === "object") {
    if (typeof error.message === "string" && error.message) {
      message = error.message;
    } else if (typeof error.code === "string" && error.code) {
      const details = Array.isArray(error.details) ? error.details : undefined;
      const firstDetail = details?.[0] as Record<string, unknown> | undefined;
      const detailMessage = typeof firstDetail?.message === "string" ? firstDetail.message : undefined;
      message = `${error.code}: ${detailMessage || "Unknown error"}`;
    }

    if (typeof error.code === "string" && error.code) {
      code = error.code;
      let inner = (error.innererror ?? error.innerError) as Record<string, unknown> | undefined;
      while (inner && typeof inner === "object") {
        if (typeof inner.code === "string" && inner.code) {
          code = inner.code;
        }
        if (innerMessage === undefined && typeof inner.message === "string" && inner.message) {
          innerMessage = inner.message;
        }
        inner = (inner.innererror ?? inner.innerError) as Record<string, unknown> | undefined;
      }
    } else {
      const inner = (error.innererror ?? error.innerError) as Record<string, unknown> | undefined;
      if (inner && typeof inner === "object" && typeof inner.message === "string" && inner.message) {
        innerMessage = inner.message;
      }
    }
  } else if (typeof data.Message === "string" && data.Message) {
    message = data.Message;
  }

  return {
    ...(message !== undefined ? { message } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(innerMessage !== undefined ? { innerMessage } : {}),
  };
}
