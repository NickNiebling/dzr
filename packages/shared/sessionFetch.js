// NextAuth v4 calls fetch with a relative URL and parses JSON even on HTTP errors.
// Keep the original response readable and leave the final attempt to NextAuth.
/** @param {typeof fetch} fetchImpl @returns {typeof fetch} */
function withSessionRetry(fetchImpl) {
  return function sessionFetch(input, init) {
    if (input !== "/api/auth/session" || (init?.method ?? "GET") !== "GET") {
      return fetchImpl(input, init);
    }

    return fetchImpl(input, init).then(async response => {
      if (response.redirected || (!response.ok && ![502, 503, 504].includes(response.status))) {
        return response;
      }
      try {
        await response.clone().json();
      } catch (error) {
        if (error instanceof SyntaxError && !init?.signal?.aborted) {
          return fetchImpl(input, { ...init, cache: "no-store" });
        }
      }
      return response;
    });
  };
}

module.exports = { withSessionRetry };
