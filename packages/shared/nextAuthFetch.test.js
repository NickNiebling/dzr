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
