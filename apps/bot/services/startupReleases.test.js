const assert = require("node:assert/strict");
const test = require("node:test");
const { announceStartupReleases, startReleaseChecks } = require("./startupReleases");

function fixtures(send, receipts) {
  return {
    client: { channels: { fetch: async () => ({ isSendable: () => true, guildId: "guild", send }) } },
    db: { collection: () => ({ doc: (key) => ({
      get: async () => ({ data: () => receipts.get(key) }),
      set: async (value) => receipts.set(key, value),
    }) }) },
    channelId: "it", guildId: "guild",
  };
}

test("startup checks the two public versions once and waits for Discord before reporting the bot", async (t) => {
  const registration = Promise.withResolvers();
  const websiteSent = Promise.withResolvers();
  const receipts = new Map();
  const send = t.mock.fn(async ({ content }) => {
    if (content.includes("Hjemmesiden")) websiteSent.resolve();
    return { id: content };
  });
  const fetchImpl = t.mock.fn(async (url) => url === "https://website.test/release"
    ? Response.json({ service: "website", version: "dpl_123" })
    : new Response(null, { status: 503 }));
  const options = {
    ...fixtures(send, receipts), botVersion: registration.promise, fetchImpl,
    websiteUrl: "https://website.test/release", apiUrl: "https://api.test/release",
  };

  const startup = announceStartupReleases(options);
  await websiteSent.promise;
  assert.equal(send.mock.callCount(), 1);
  assert.equal(fetchImpl.mock.callCount(), 2);
  registration.resolve("a".repeat(40));
  await startup;
  const [botMessage] = send.mock.calls[1].arguments;
  assert.match(botMessage.content, /Slash-kommandoerne er registreret/);
  assert.deepEqual(botMessage.allowedMentions, { parse: [] });
  assert.equal(botMessage.enforceNonce, true);

  await announceStartupReleases(options);
  assert.equal(send.mock.callCount(), 2);
  assert.equal(fetchImpl.mock.callCount(), 4);
});

test("failed sends are retried while successful services keep their receipts", async (t) => {
  let failApi = true;
  const receipts = new Map();
  const send = t.mock.fn(async ({ content }) => {
    if (content.includes("API’et") && failApi) {
      failApi = false;
      throw new Error("send failed");
    }
    return { id: content };
  });
  const options = {
    ...fixtures(send, receipts), botVersion: Promise.resolve(false),
    websiteUrl: "website", apiUrl: "api",
    fetchImpl: async (service) => Response.json({ service, version: "v1" }),
  };

  await assert.rejects(announceStartupReleases(options), /send failed/);
  assert.deepEqual([...receipts.keys()], ["it_website_v1"]);
  await announceStartupReleases(options);
  assert.equal(send.mock.callCount(), 3);
  assert.equal(receipts.size, 2);
});

test("rejects a channel belonging to another guild before sending", async (t) => {
  const send = t.mock.fn();
  await assert.rejects(announceStartupReleases({
    client: { channels: { fetch: async () => ({ isSendable: () => true, guildId: "other", send }) } },
    guildId: "guild", channelId: "it", botVersion: "v1",
  }), /Invalid release notification channel/);
  assert.equal(send.mock.callCount(), 0);
});

test("later checks catch staggered releases and temporary failures without duplicates", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const receipts = new Map([["it_website_old", { messageId: "previous" }]]);
  const send = t.mock.fn(async ({ content }) => ({ id: content }));
  let ready = false;
  const fetchImpl = t.mock.fn(async (service) => {
    if (!ready && service === "api") return new Response(null, { status: 503 });
    return Response.json({ service, version: ready ? "new" : "old" });
  });
  const stop = startReleaseChecks(() => ({
    ...fixtures(send, receipts), fetchImpl, botVersion: ready && "commit",
    websiteUrl: "website", apiUrl: "api",
  }));
  await flush();
  assert.equal(send.mock.callCount(), 0);
  ready = true;
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(send.mock.callCount(), 3);
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(send.mock.callCount(), 3);
  stop();
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(fetchImpl.mock.callCount(), 4);
});

test("a pending version check cannot overlap another check or send after shutdown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Promise.withResolvers();
  const send = t.mock.fn();
  const fetchImpl = t.mock.fn(() => pending.promise);
  const stop = startReleaseChecks(() => ({
    ...fixtures(send, new Map()), websiteUrl: "website", fetchImpl,
  }));
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(120_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetchImpl.mock.callCount(), 1);
  stop();
  pending.resolve(Response.json({ service: "website", version: "new" }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(send.mock.callCount(), 0);
});

test("startup polling expires after 15 minutes even when an endpoint keeps serving an old version", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const receipts = new Map([["it_api_old", { messageId: "previous" }]]);
  const fetchImpl = t.mock.fn(async (service) => Response.json({ service, version: "old" }));
  const send = t.mock.fn(async () => ({ id: "sent" }));
  startReleaseChecks(() => ({
    ...fixtures(send, receipts), fetchImpl, botVersion: "commit", websiteUrl: "website", apiUrl: "api",
  }));
  for (let minute = 0; minute <= 16; minute++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(60_000);
  }
  assert.equal(send.mock.callCount(), 2);
  const calls = fetchImpl.mock.calls.map((call) => call.arguments[0]);
  assert.equal(calls.filter((url) => url === "website").length, 1);
  assert.equal(calls.filter((url) => url === "api").length, 15);
});
