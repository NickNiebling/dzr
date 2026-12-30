const { transportLabel } = require("./fetchFailure");

// Bound metric cardinality while distinguishing immediate failures from long waits.
function elapsedBand(start) {
  const ms = performance.now() - start;
  if (ms < 100) return "under_100ms";
  if (ms < 1000) return "100ms_to_1s";
  if (ms < 10000) return "1s_to_10s";
  return "10s_or_more";
}

// Keep header parameters and arbitrary server-provided values out of telemetry.
function responseDetails(response) {
  const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const known = ["application/json", "text/html", "text/plain", "application/problem+json"];
  return {
    status: response.status,
    content_type: !mime ? "missing" : known.includes(mime) ? mime : "other",
    redirected: response.redirected,
  };
}

// Read a clone so NextAuth can still consume and report the original response.
async function jsonResult(response) {
  try {
    await response.clone().json();
    return response.ok ? "valid_json" : "http_error";
  } catch (error) {
    return error instanceof SyntaxError ? "invalid_json" : "read_error";
  }
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {(attributes: Record<string, string | number | boolean>) => void} report
 * @returns {typeof fetch}
 */
function withSessionRetry(fetchImpl, report = () => {}) {
  function record(attributes) {
    try {
      report(attributes);
    } catch {
      // Telemetry must not change the result of a session read.
    }
  }

  return function sessionFetch(input, init) {
    if (input !== "/api/auth/session" || (init?.method ?? "GET") !== "GET") {
      return fetchImpl(input, init);
    }

    const started = performance.now();
    return fetchImpl(input, init).then(async response => {
      const result = await jsonResult(response);
      if (result === "valid_json") return response;

      const first = { ...responseDetails(response), result };
      if (result !== "invalid_json" || response.redirected || init?.signal?.aborted ||
          (!response.ok && ![502, 503, 504].includes(response.status))) {
        record({ ...first, retry: "not_attempted" });
        return response;
      }

      return retryOnce(first);
    }, error => {
      const transport = transportLabel(error?.name, error?.message);
      if (!transport) throw error;

      const first = {
        result: "transport", transport, elapsed: elapsedBand(started),
        visibility: globalThis.document?.visibilityState ?? "unknown",
        online: String(globalThis.navigator?.onLine ?? "unknown"),
      };
      if (init?.signal?.aborted || first.online === "false") {
        record({ ...first, retry: "not_attempted", skip_reason: init?.signal?.aborted ? "aborted" : "offline" });
        throw error;
      }
      return retryOnce(first);
    });

    async function retryOnce(first) {
      const retryStarted = performance.now();
      let retry;
      try {
        retry = await fetchImpl(input, { ...init, cache: "no-store" });
      } catch (error) {
        record({
          ...first, retry: init?.signal?.aborted ? "aborted" : "fetch_error",
          retry_failure: transportLabel(error?.name, error?.message) ?? "other",
          retry_elapsed: elapsedBand(retryStarted),
          retry_online: String(globalThis.navigator?.onLine ?? "unknown"),
        });
        throw error;
      }
      const details = responseDetails(retry);
      record({
        ...first,
        ...(first.result === "transport" ? { retry_elapsed: elapsedBand(retryStarted) } : {}),
        retry: await jsonResult(retry),
        retry_status: details.status,
        retry_content_type: details.content_type,
        retry_redirected: details.redirected,
      });
      return retry;
    }
  };
}

module.exports = { withSessionRetry };
