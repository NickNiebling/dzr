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
