const test = require("node:test");
const assert = require("node:assert/strict");
const { recordFetchFailure, fetchFailureTags } = require("./fetchFailure");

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
