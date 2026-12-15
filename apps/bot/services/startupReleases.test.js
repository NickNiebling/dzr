const assert = require("node:assert/strict");
const test = require("node:test");
const { startReleaseChecks } = require("./startupReleases");

const minute = 60_000;

function setup(t, getBotVersion = () => "commit") {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const receipts = new Map();
  const versions = { api: "revision", website: "deployment" };
  const send = t.mock.fn(async () => ({ id: "summary" }));
  const channel = { isSendable: () => true, guildId: "guild", send };
  const options = {
    client: { channels: { fetch: async () => channel } },
    db: {
      collection: () => ({ doc: (key) => ({ key, get: async () => ({ data: () => receipts.get(key) }) }) }),
      batch: () => ({ set: ({ key }, value) => receipts.set(key, value), commit: async () => {} }),
    },
    channelId: "it", guildId: "guild", getBotVersion, websiteUrl: "website", apiUrl: "api",
    fetchImpl: async (service) => ({
      ok: !!versions[service], json: async () => ({ service, version: versions[service] }),
    }),
  };
  async function advance(ms = 0) {
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { start: () => startReleaseChecks(options), advance, channel, versions, receipts, send };
}

test("staggered deployments produce one summary and shared receipts", async (t) => {
  const { start, advance, versions, receipts, send } = setup(t);
  receipts.set("it_website_old", { messageId: "previous" });
  versions.website = "old";
  start();
  await advance();
  assert.equal(send.mock.callCount(), 0);
  versions.website = "deployment";
  await advance(minute);
  const [message] = send.mock.calls[0].arguments;
  assert.match(message.content, /Slash-kommandoerne.*commit.*API’et.*revision.*Hjemmesiden.*deployment/s);
  assert.deepEqual(message.allowedMentions, { parse: [] });
  assert.equal(message.enforceNonce, true);
  for (const key of ["it_bot_commit", "it_api_revision", "it_website_deployment"]) {
    assert.equal(receipts.get(key).messageId, "summary");
  }
  await advance(15 * minute);
  assert.equal(send.mock.callCount(), 1);
});

test("pending registration does not block retries or the partial summary at 15 minutes", async (t) => {
  const registration = Promise.withResolvers();
  const { start, advance, versions, receipts, send } = setup(t, () => registration.promise);
  receipts.set("it_api_revision", { messageId: "previous" });
  versions.website = null;
  start();
  await advance();
  versions.website = "deployment";
  await advance(15 * minute - 1);
  assert.equal(send.mock.callCount(), 0);
  await advance(1);
  assert.equal(send.mock.calls[0].arguments[0].content, "✅ Hjemmesiden er live i produktion.\nVersion `deployment`");
  registration.resolve("late");
  await advance(minute);
  assert.equal(send.mock.callCount(), 1);
});

test("skip versions announced elsewhere during the wait", async (t) => {
  const { start, advance, receipts, versions, send } = setup(t);
  receipts.set("it_bot_commit", { messageId: "previous" });
  versions.api = null;
  start();
  await advance();
  receipts.set("it_website_deployment", { messageId: "other" });
  await advance(15 * minute);
  assert.equal(send.mock.callCount(), 0);
});

test("wrong guild and failed sends leave no receipts and allow a retry", async (t) => {
  t.mock.method(console, "error", () => {});
  const { start, advance, channel, receipts, send } = setup(t);
  channel.guildId = "other";
  start();
  await advance();
  assert.equal(send.mock.callCount(), 0);
  channel.guildId = "guild";
  send.mock.mockImplementationOnce(async () => { throw new Error("failed"); });
  await advance(minute);
  assert.equal(receipts.size, 0);
  await advance(minute);
  assert.equal(send.mock.callCount(), 2);
  assert.equal(receipts.size, 3);
});
