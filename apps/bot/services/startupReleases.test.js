const assert = require("node:assert/strict");
const test = require("node:test");
const { announceStartupReleases } = require("./startupReleases");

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
    client: { channels: { fetch: async () => ({ isSendable: () => true, guildId: "guild", send }) } },
    db: { collection: () => ({ doc: (key) => ({
      get: async () => ({ data: () => receipts.get(key) }),
      set: async (value) => receipts.set(key, value),
    }) }) },
    channelId: "it", guildId: "guild", botVersion: registration.promise, fetchImpl,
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
