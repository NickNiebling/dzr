const assert = require("node:assert/strict");
const { once } = require("node:events");
const test = require("node:test");
const timers = require("node:timers/promises");
const { checkStartupReleases } = require("./startupReleases");
const { createHttpApp } = require("./server");

const BOT_VERSION = "b".repeat(40);

function fixture() {
  const documents = new Map();
  const messages = [];
  const posts = [];
  const requests = [];
  const responses = new Map([
    ["/bot/release", () => Response.json({ service: "bot", version: BOT_VERSION })],
  ]);
  let time = 1_800_000_000_000;
  let failReceipt = false;
  let queue = Promise.resolve();
  const db = {
    collection: () => ({ doc: (id) => ({
      id,
      async update(receipt) {
        if (failReceipt) throw new Error("simulated receipt write failure");
        documents.set(id, { ...documents.get(id), ...receipt });
      },
    }) }),
    runTransaction(handler) {
      // The real Firestore transaction prevents simultaneous claims on the same document.
      const result = queue.then(() => handler({
        get: async (ref) => ({ data: () => documents.get(ref.id) }),
        set: (ref, document) => documents.set(ref.id, document),
      }));
      queue = result.catch(() => {});
      return result;
    },
  };
  const rest = {
    async get(route) {
      if (route === "/channels/2") return { guild_id: "1", type: 0 };
      assert.equal(route, "/channels/2/messages");
      return messages;
    },
    async post(route, { body }) {
      assert.equal(route, "/channels/2/messages");
      posts.push(body);
      const message = { id: String(messages.length + 1), content: body.content, author: { id: "3" } };
      messages.unshift(message);
      return message;
    },
  };
  return {
    posts, documents, responses, requests,
    advance(ms) { time += ms; },
    failReceipt(value) { failReceipt = value; },
    check: (signal) => checkStartupReleases({
      db, rest, botUserId: "3", guildId: "1", channelId: "2",
      urls: { website: "/website/api/release", api: "/api/release", bot: "/bot/release" },
      botVersion: BOT_VERSION, signal,
      now: () => time,
      fetchImpl: async (url, options) => {
        assert.equal(options.cache, "no-store");
        assert.equal(options.redirect, "error");
        requests.push(url);
        return responses.get(url)?.() ?? new Response(null, { status: 404 });
      },
    }),
  };
}

test("observed production releases are independent and each version is announced once across restarts", async () => {
  const { check, posts, responses } = fixture();
  responses.set("/website/api/release", () => Response.json({ service: "website", version: "dpl_1", commit: "a".repeat(40) }));
  responses.set("/api/release", () => Response.json({ service: "website", version: "wrong-service" }));
  await check();
  assert.equal(posts.length, 2);
  assert.match(posts.find(({ content }) => content.includes("Hjemmesiden")).content,
    /Hjemmesiden.*\nVersion `dpl_1` · commit `aaaaaaa`/);

  responses.set("/api/release", () => Response.json({ service: "api", version: "zwiftpower-123" }));
  await Promise.all([check(), check()]);
  await check();
  assert.equal(posts.length, 3);
  assert.equal(posts.filter(({ content }) => content.includes("API’et")).length, 1);
  assert.equal(posts.filter(({ content }) => content.includes("Slash-kommandoerne er registreret")).length, 1);
  assert.ok(posts.every(({ allowed_mentions, enforce_nonce }) => !allowed_mentions.parse.length && enforce_nonce));
  assert.equal(new Set(posts.map(({ nonce }) => nonce)).size, 3);

  responses.set("/website/api/release", () => Response.json({ service: "website", version: "dpl_2" }));
  await check();
  assert.equal(posts.length, 4);
  assert.match(posts.at(-1).content, /`dpl_2`/);
});

test("only Render is retried at startup and the previous Render version is never announced", async (t) => {
  const pause = t.mock.method(timers, "setTimeout", async () => {});
  const { check, posts, requests, responses } = fixture();
  const renderResponses = [
    () => Response.json({ service: "bot", version: "a".repeat(40) }),
    () => new Response(null, { status: 503 }),
    responses.get("/bot/release"),
  ];
  responses.set("/bot/release", () => renderResponses.shift()());
  await check();
  assert.equal(pause.mock.callCount(), 2);
  assert.deepEqual(requests, ["/website/api/release", "/api/release", "/bot/release", "/bot/release", "/bot/release"]);
  assert.equal(posts.length, 1);
  assert.match(posts[0].content, new RegExp(BOT_VERSION));
});

test("Render probing ends when the startup deadline expires", async (t) => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms) => ms === 120_000 ? deadline.signal : timeout(ms));
  t.mock.method(timers, "setTimeout", async (_ms, _value, { signal }) => {
    deadline.abort();
    signal.throwIfAborted();
  });
  const warn = t.mock.method(console, "warn", () => {});
  const { check, posts, requests, responses } = fixture();
  responses.set("/bot/release", () => new Response(null, { status: 503 }));
  await check();
  assert.equal(requests.filter((url) => url === "/bot/release").length, 1);
  assert.equal(posts.length, 0);
  assert.equal(warn.mock.callCount(), 1);
});

test("Discord history recovers an accepted post when writing the receipt fails", async (t) => {
  t.mock.method(console, "error", () => {});
  const { advance, check, documents, failReceipt, posts } = fixture();
  failReceipt(true);
  await check();
  assert.equal(posts.length, 1);
  assert.equal([...documents.values()][0].messageId, undefined);

  failReceipt(false);
  await check();
  assert.equal([...documents.values()][0].messageId, undefined);
  advance(180_000);
  await check();
  assert.equal(posts.length, 1);
  assert.equal([...documents.values()][0].messageId, "1");
});

test("the bot's public release endpoint follows command readiness", async (t) => {
  let ready = false;
  const listener = createHttpApp({ botRelease: { version: BOT_VERSION, isReady: () => ready } }).listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  const url = `http://127.0.0.1:${listener.address().port}`;
  assert.equal((await fetch(url)).status, 200);
  const pending = await fetch(`${url}/release`);
  assert.equal(pending.status, 503);
  assert.equal(pending.headers.get("cache-control"), "no-store");
  ready = true;
  const live = await fetch(`${url}/release`);
  assert.equal(live.headers.get("cache-control"), "no-store");
  assert.deepEqual(await live.json(), { service: "bot", version: BOT_VERSION });
});
