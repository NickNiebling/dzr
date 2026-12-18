const test = require("node:test");
const assert = require("node:assert/strict");
const { prepareSentryEvent } = require("./sentryEvent");

test("minified browser frames cannot replace the console message in the title", () => {
  const message = "Lookup failed";
  const frames = [{ function: "H" }];
  const error = { value: message, mechanism: { synthetic: true, handled: true }, stacktrace: { frames } };
  prepareSentryEvent({ logger: "console", message, exception: { values: [error] } });
  assert.equal(error.type, "ConsoleError");
  assert.equal(error.value, message);
  assert.deepEqual(error.mechanism, { synthetic: false, handled: true });
  assert.equal(error.stacktrace.frames, frames);
});

test("real exceptions and chains retain their types and values", () => {
  const cause = { type: "TypeError", value: "invalid input" };
  for (const values of [[cause], [cause, { value: "wrapper", mechanism: { synthetic: true } }]]) {
    const event = { message: "wrapper", exception: { values } };
    const original = structuredClone(event);
    assert.deepEqual(prepareSentryEvent(event), original);
  }
});

test("console messages without a stack keep the complete joined message", () => {
  const message = "Lookup failed 503 Service unavailable";
  const event = { logger: "console", message, extra: { arguments: ["Lookup failed", 503, "Service unavailable"] } };
  assert.deepEqual(prepareSentryEvent(event), { logger: "console", message, extra: {} });
});
