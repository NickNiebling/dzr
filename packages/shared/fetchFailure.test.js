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
    "fetch.failure": "transport",
    "fetch.online": "false",
    "fetch.visibility": "hidden",
  });
  assert.equal(fetchFailureTags(new TypeError("Load failed")), undefined);
  assert.equal(fetchFailureTags(undefined), undefined);
});

test("NextAuth reports actionable failures with safe context and warns on offline session transport failures", () => {
  const origin = "https://example.org";
  const event = (path, message) => ({
    level: "error", logger: "console",
    message,
    extra: { arguments: ["[next-auth][error][CLIENT_FETCH_ERROR]", "docs", message, { url: path, error: { name: "TypeError" } }] },
  });
  for (const message of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."]) {
    assert.equal(prepareNextAuthFetchEvent(event("/api/auth/session", message), origin, false, "hidden").level, "warning");
  }
  for (const [path, message, online, endpoint, kind] of [
    ["/api/auth/session?private=secret", "Failed to fetch", true, "auth-session", "transport"],
    ["/api/auth/session", "Unexpected token '<'", false, "auth-session", "other"],
    ["/api/auth/csrf", "Failed to fetch", false, "auth-csrf", "transport"],
    ["/api/auth/providers", "Service unavailable", true, "auth-providers", "other"],
  ]) {
    const prepared = prepareSentryEvent(prepareNextAuthFetchEvent(event(path, message), origin, online, "visible"));
    assert.equal(prepared.level, "error");
    assert.deepEqual(prepared.tags, {
      "fetch.endpoint": endpoint,
      "fetch.failure": kind,
      ...(endpoint === "auth-session" && kind === "transport" ? { "fetch.transport": "failed_to_fetch" } : {}),
      "fetch.online": String(online),
      "fetch.visibility": "visible",
    });
    assert.deepEqual(prepared.extra, {});
  }
});

test("DZR-1T and other JSON failures remain visible without leaking response snippets", () => {
  for (const [message, kind] of [
    ["Unexpected end of JSON input", "incomplete-json"],
    ["Unexpected token '<', '<private>' is not valid JSON", "invalid-json"],
  ]) {
    const args = ["[next-auth][error][CLIENT_FETCH_ERROR]", "docs", message,
      { url: "/api/auth/session", error: { name: "SyntaxError", message } }];
    const value = args.join(" ");
    const exception = { value, mechanism: { synthetic: true } };
    const event = {
      message: value, extra: { arguments: args },
      exception: { values: [exception] }, tags: { service: "website-browser" },
    };
    const classified = prepareNextAuthFetchEvent(event, "https://example.org", false, "hidden");
    classified.logger = "console";
    const result = prepareSentryEvent(classified);
    assert.notEqual(result.level, "warning");
    assert.equal(result.tags["fetch.failure"], kind);
    assert.equal(result.tags.service, "website-browser");
    assert.equal(exception.type, "ConsoleError");
    assert.equal(exception.value, result.message);
    assert.ok(result.message.includes(kind));
    assert.ok(!JSON.stringify(result).includes("private"));
  }
});

test("unknown endpoints and ambiguous failures are redacted without lowering severity", () => {
  for (const [url, name] of [
    ["https://external.example/api/auth/session", "TypeError"],
    [undefined, "TypeError"],
    ["/api/auth/session", "AbortError"],
    ["/api/auth/session", undefined],
  ]) {
    const event = {
      level: "error", logger: "console", message: "private",
      extra: { arguments: ["[next-auth][error][CLIENT_FETCH_ERROR]", "docs", "Failed to fetch", { url, error: { name } }] },
    };
    const result = prepareSentryEvent(prepareNextAuthFetchEvent(event, "https://example.org", false, "hidden"));
    assert.equal(result.level, "error");
    assert.ok(!JSON.stringify(result).includes("private"));
  }
});
