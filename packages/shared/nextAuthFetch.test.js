const test = require("node:test");
const assert = require("node:assert/strict");
const { addFetchInstrumentationHandler, getClient, setCurrentClient } = require("@sentry/core");
const { getSession } = require("next-auth/react");
const { sentryFetchOptions, prepareNextAuthFetchEvent } = require("./fetchFailure");

test("DZR-1W: Sentry preserves transport errors through NextAuth session logging", async (t) => {
  const origin = "https://example.org";
  const previousClient = getClient();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError("Load failed"); };
  globalThis.location = new URL("/about", origin);
  globalThis.window = globalThis;
  const removeHandler = addFetchInstrumentationHandler(() => {});
  t.after(() => {
    removeHandler();
    setCurrentClient(previousClient);
    globalThis.fetch = originalFetch;
    delete globalThis.window;
    delete globalThis.location;
  });

  const log = t.mock.method(console, "error", () => {});
  setCurrentClient({ getOptions: () => sentryFetchOptions });
  await getSession({ broadcast: false });
  const args = log.mock.calls[0].arguments;
  assert.equal(args[2], "Load failed");
  const event = { level: "error", extra: { arguments: args } };
  prepareNextAuthFetchEvent(event, origin, true, "visible");
  assert.equal(event.message, "[next-auth][error][CLIENT_FETCH_ERROR] auth-session (transport)");
  assert.equal(event.level, "error");
  assert.equal(event.tags["fetch.transport"], "load_failed");
});

const { withSessionRetry } = require("./sessionFetch");

test("DZR-1Y: getSession recovers from malformed JSON and reports a persistent failure once", async t => {
  globalThis.window = globalThis;
  t.after(() => { delete globalThis.window; });
  const session = { user: { name: "Test" }, expires: "2030-01-01" };
  const responses = [new Response("<html>"), Response.json(session)];
  const request = t.mock.fn(async () => responses.shift() ?? new Response("broken", { status: 502 }));
  t.mock.method(globalThis, "fetch", withSessionRetry(request));
  const log = t.mock.method(console, "error", () => {});
  assert.deepEqual(await getSession({ broadcast: false }), session);
  assert.equal(request.mock.callCount(), 2);
  assert.equal(request.mock.calls[1].arguments[1].cache, "no-store");
  assert.equal(log.mock.callCount(), 0);
  assert.equal(await getSession({ broadcast: false }), null);
  assert.equal(request.mock.callCount(), 4);
  assert.equal(log.mock.callCount(), 1);
});

test("session retry leaves successful reads, updates and unrelated requests alone", async t => {
  const session = "/api/auth/session";
  for (const [url, init, body, status] of [
    [session, {}, "{}", 200],
    [session, { method: "POST" }, "broken", 502],
    ["/api/auth/csrf", {}, "broken", 200],
    [session, {}, "broken", 401],
    [session, {}, "{}", 503],
  ]) {
    const response = new Response(body, { status });
    const request = t.mock.fn(async () => response);
    assert.equal(await withSessionRetry(request)(url, init), response);
    assert.equal(await response.text(), body);
    assert.equal(request.mock.callCount(), 1);
  }
});

test("session diagnostics pair both responses without exposing headers or bodies", async t => {
  const report = t.mock.fn();
  const responses = [
    new Response("private", { status: 503, headers: { "content-type": "Text/HTML; token=secret" } }),
    Response.json({ user: "private" }),
    Response.json({}),
  ];
  const fetchSession = withSessionRetry(async () => responses.shift(), report);
  assert.deepEqual(await (await fetchSession("/api/auth/session")).json(), { user: "private" });
  await fetchSession("/api/auth/session");
  assert.equal(report.mock.callCount(), 1);
  assert.deepEqual(report.mock.calls[0].arguments, [{
    status: 503, content_type: "text/html", redirected: false, result: "invalid_json",
    retry: "valid_json", retry_status: 200, retry_content_type: "application/json", retry_redirected: false,
  }]);
});

test("session diagnostics distinguish redirects, bad retries and transport errors", async t => {
  const report = t.mock.fn();
  const redirect = new Response("bad", { headers: { "content-type": "private/value" } });
  Object.defineProperty(redirect, "redirected", { value: true });
  const responses = [redirect, new Response("bad"), new Response("bad"), new Response("bad")];
  const failure = new TypeError("private");
  const fetchSession = withSessionRetry(async () => {
    if (!responses.length) throw failure;
    return responses.shift();
  }, report);
  const url = "/api/auth/session";
  assert.equal(await fetchSession(url), redirect);
  await fetchSession(url);
  await assert.rejects(fetchSession(url), error => error === failure);
  const records = report.mock.calls.map(call => call.arguments[0]);
  assert.deepEqual(records[0], {
    status: 200, content_type: "other", redirected: true, result: "invalid_json", retry: "not_attempted",
  });
  assert.deepEqual(records.map(record => record.retry), ["not_attempted", "invalid_json", "fetch_error"]);
  assert.ok(!JSON.stringify(records).includes("private"));
});

test("DZR-1Z: a transient transport failure recovers before NextAuth logs an error", async t => {
  globalThis.window = globalThis;
  t.after(() => { delete globalThis.window; });
  const session = { user: { name: "Test" } };
  const report = t.mock.fn();
  const log = t.mock.method(console, "error", () => {});
  let attempts = 0;
  const request = async (url, init) => {
    if (++attempts === 1) throw new TypeError("Load failed");
    assert.equal(init.cache, "no-store");
    return Response.json(session);
  };
  t.mock.method(globalThis, "fetch", withSessionRetry(request, report));
  assert.deepEqual(await getSession({ broadcast: false }), session);
  assert.equal(attempts, 2);
  assert.equal(log.mock.callCount(), 0);
  assert.equal(report.mock.calls[0].arguments[0].result, "transport");
  assert.equal(report.mock.calls[0].arguments[0].retry, "valid_json");
});

test("transport retry is bounded and skips offline, cancelled and unrelated errors", async t => {
  const original = Object.getOwnPropertyDescriptor(navigator, "onLine");
  t.after(() => {
    if (original) Object.defineProperty(navigator, "onLine", original);
    else delete navigator.onLine;
  });
  for (const [online, init, message, attempts] of [
    [true, {}, "Failed to fetch", 2],
    [false, {}, "Load failed", 1],
    [true, { signal: AbortSignal.abort() }, "Load failed", 1],
    [true, { method: "POST" }, "Load failed", 1],
    [true, {}, "Invalid URL", 1],
  ]) {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
    const error = new TypeError(message);
    const request = t.mock.fn(async () => { throw error; });
    await assert.rejects(withSessionRetry(request)("/api/auth/session", init), e => e === error);
    assert.equal(request.mock.callCount(), attempts);
  }
});

test("transport diagnostics distinguish a dropped connection from a skipped retry", async t => {
  const report = t.mock.fn();
  const controller = new AbortController();
  const request = t.mock.fn(async () => { throw new TypeError("Failed to fetch"); });
  const read = withSessionRetry(request, report);
  await assert.rejects(read("/api/auth/session"), TypeError);
  controller.abort();
  await assert.rejects(read("/api/auth/session", { signal: controller.signal }), TypeError);
  const [failed, skipped] = report.mock.calls.map(call => call.arguments[0]);
  assert.equal(failed.transport, "failed_to_fetch");
  assert.equal(failed.retry, "fetch_error");
  assert.equal(failed.retry_failure, "failed_to_fetch");
  assert.ok(failed.elapsed && failed.retry_elapsed);
  assert.equal(skipped.retry, "not_attempted");
  assert.equal(skipped.skip_reason, "aborted");
  assert.equal(report.mock.callCount(), 2);
});
