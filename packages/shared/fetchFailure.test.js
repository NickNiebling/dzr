const test = require("node:test");
const assert = require("node:assert/strict");
const { recordFetchFailure, fetchFailureTags, prepareNextAuthFetchEvent } = require("./fetchFailure");
const { prepareSentryEvent } = require("./sentryEvent");

test("fetch context follows the exact exception and never includes raw URLs", () => {
  const origin = "https://example.org";
  const first = new TypeError("Load failed");
  recordFetchFailure(first, "/api/auth/session?token=secret", origin, false, "hidden");
  for (const [url, endpoint] of [
    [origin + "/api/membership/settings", "membership-settings"],
    ["/private/123", "other"],
    ["https://other.example/api/auth/session", "external"],
  ]) {
    const error = new TypeError("Load failed");
    recordFetchFailure(error, url, origin, true, "visible");
    assert.equal(fetchFailureTags(error)["fetch.endpoint"], endpoint);
  }
  assert.deepEqual(fetchFailureTags(first), {
    "fetch.endpoint": "auth-session",
    "fetch.online": "false",
    "fetch.visibility": "hidden",
  });
  assert.equal(fetchFailureTags(new TypeError("Load failed")), undefined);
  assert.equal(fetchFailureTags(undefined), undefined);
});

test("NextAuth reports actionable failures with safe context but drops offline session transport failures", () => {
  const origin = "https://example.org";
  const event = (path, message) => ({
    logger: "console",
    message,
    extra: { arguments: ["[next-auth][error][CLIENT_FETCH_ERROR]", "docs", message, { url: path }] },
  });
  for (const message of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."]) {
    assert.equal(prepareNextAuthFetchEvent(event("/api/auth/session", message), origin, false, "hidden"), null);
  }
  for (const [path, message, online, endpoint] of [
    ["/api/auth/session?private=secret", "Failed to fetch", true, "auth-session"],
    ["/api/auth/session", "Unexpected token '<'", false, "auth-session"],
    ["/api/auth/csrf", "Failed to fetch", false, "auth-csrf"],
    ["/api/auth/providers", "Service unavailable", true, "auth-providers"],
  ]) {
    const prepared = prepareSentryEvent(prepareNextAuthFetchEvent(event(path, message), origin, online, "visible"));
    assert.deepEqual(prepared.tags, {
      "fetch.endpoint": endpoint,
      "fetch.online": String(online),
      "fetch.visibility": "visible",
    });
    assert.deepEqual(prepared.extra, {});
  }
});
