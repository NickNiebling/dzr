const assert = require("node:assert/strict");
const test = require("node:test");
const { startReleaseChecks } = require("./startupReleases");

const minute = 60_000;
const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(t, overrides = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const receipts = new Map();
  const send = t.mock.fn(async () => ({ id: "summary" }));
  const channel = { isSendable: () => true, guildId: "guild", send };
  const versions = { api: "revision", website: "deployment" };
  const fetchImpl = t.mock.fn(async (service) => versions[service]
    ? Response.json({ service, version: versions[service] })
    : new Response(null, { status: 503 }));
  const options = {
    client: { channels: { fetch: async () => channel } },
    db: {
      collection: () => ({ doc: (key) => ({ key, get: async () => ({ data: () => receipts.get(key) }) }) }),
      batch: () => {
        const writes = new Map();
        return {
          set: ({ key }, value) => writes.set(key, value),
          commit: async () => writes.forEach((value, key) => receipts.set(key, value)),
        };
      },
    },
    channelId: "it", guildId: "guild", botVersion: "commit",
    websiteUrl: "website", apiUrl: "api", fetchImpl, ...overrides,
  };
  const start = () => startReleaseChecks(() => options);
  return { start, channel, versions, receipts, send, fetchImpl };
}

test("one summary waits for registration and staggered deployments, then stops", async (t) => {
  const registration = Promise.withResolvers();
  const { start, versions, receipts, send, fetchImpl } = setup(t, { botVersion: registration.promise });
  receipts.set("it_website_old", { messageId: "previous" });
  versions.website = "old";
  versions.api = null;
  start();
  await flush();
  registration.resolve("commit");
  await flush();
  versions.api = "revision";
  t.mock.timers.tick(minute);
  await flush();
  assert.equal(send.mock.callCount(), 0);
  versions.website = "deployment";
  t.mock.timers.tick(minute);
  await flush();
  assert.equal(send.mock.callCount(), 1);
  const [message] = send.mock.calls[0].arguments;
  assert.match(message.content, /Slash-kommandoerne.*commit.*API’et.*revision.*Hjemmesiden.*deployment/s);
  assert.deepEqual(message.allowedMentions, { parse: [] });
  assert.equal(message.enforceNonce, true);
  for (const key of ["it_bot_commit", "it_api_revision", "it_website_deployment"]) {
    assert.equal(receipts.get(key).messageId, "summary");
  }
  t.mock.timers.tick(20 * minute);
  await flush();
  assert.equal(fetchImpl.mock.callCount(), 5);
  assert.equal(send.mock.callCount(), 1);
});

test("at 15 minutes only confirmed new releases are included, even with registration pending", async (t) => {
  const registration = Promise.withResolvers();
  const { start, receipts, send } = setup(t, { botVersion: registration.promise });
  receipts.set("it_api_revision", { messageId: "previous" });
  start();
  await flush();
  t.mock.timers.tick(15 * minute - 1);
  await flush();
  assert.equal(send.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(send.mock.callCount(), 1);
  assert.equal(send.mock.calls[0].arguments[0].content, "✅ Hjemmesiden er live i produktion.\nVersion `deployment`");
  registration.resolve("late");
  await flush();
  assert.equal(send.mock.callCount(), 1);
});

test("no summary when another instance already announced the only new version", async (t) => {
  const { start, receipts, versions, send, fetchImpl } = setup(t);
  receipts.set("it_bot_commit", { messageId: "previous" });
  versions.api = null;
  start();
  await flush();
  receipts.set("it_website_deployment", { messageId: "other" });
  for (let i = 0; i < 17; i++) {
    t.mock.timers.tick(minute);
    await flush();
  }
  assert.equal(send.mock.callCount(), 0);
  assert.equal(fetchImpl.mock.callCount(), 16);
});

test("shutdown cancels the partial summary and pending checks", async (t) => {
  const pending = Promise.withResolvers();
  const fetchImpl = t.mock.fn(() => pending.promise);
  const { start, send } = setup(t, { fetchImpl, apiUrl: null });
  const stop = start();
  await flush();
  t.mock.timers.tick(2 * minute);
  assert.equal(fetchImpl.mock.callCount(), 1);
  stop();
  pending.resolve(Response.json({ service: "website", version: "late" }));
  t.mock.timers.tick(15 * minute);
  await flush();
  assert.equal(send.mock.callCount(), 0);
});

test("wrong guild and failed sends leave no receipts and allow a retry", async (t) => {
  t.mock.method(console, "error", () => {});
  const { start, channel, receipts, send } = setup(t);
  channel.guildId = "other";
  start();
  await flush();
  assert.equal(send.mock.callCount(), 0);
  channel.guildId = "guild";
  send.mock.mockImplementationOnce(async () => { throw new Error("failed"); });
  t.mock.timers.tick(minute);
  await flush();
  assert.equal(receipts.size, 0);
  t.mock.timers.tick(minute);
  await flush();
  assert.equal(send.mock.callCount(), 2);
  assert.equal(receipts.size, 3);
});
