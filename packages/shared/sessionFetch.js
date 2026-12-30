const { classifyFetchFailure } = require("./fetchFailure");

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
      if (classifyFetchFailure(error?.name, error?.message) !== "transport" ||
          init?.signal?.aborted || globalThis.navigator?.onLine === false) {
        throw error;
      }
      return retryOnce({ result: "transport" });
    });

    async function retryOnce(first) {
      let retry;
      try {
        retry = await fetchImpl(input, { ...init, cache: "no-store" });
      } catch (error) {
        record({ ...first, retry: init?.signal?.aborted ? "aborted" : "fetch_error" });
        throw error;
      }
      const details = responseDetails(retry);
      record({
        ...first,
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
