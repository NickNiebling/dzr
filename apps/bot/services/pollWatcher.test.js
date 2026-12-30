const test = require("node:test");
const assert = require("node:assert/strict");
const { ChannelType } = require("discord.js");
const { createPollWatcher, parseMessageLink } = require("./pollWatcher");

const link = (id) => `https://discord.com/channels/1/2/${id}`;
const LINK = link(3);
const apiError = (code) => Object.assign(new Error(`Discord ${code}`), { code });

function setup({ votes = {} } = {}) {
  const docs = new Map();
  const state = { now: Date.parse("2026-12-19T12:00:00Z"), votes, canView: true, finalized: false, dms: [], reads: 0, requests: [] };
  const guild = { id: "1", members: { cache: new Map([["100", { displayName: "Anna_B" }]]), fetch: async ({ user }) => ({ id: user }) } };
  const channel = { guild, isThread: () => !!channel.parentId, permissionsFor: () => ({ has: () => state.canView }) };
  const client = {
    channels: { fetch: async () => channel },
    users: {
      async send(id, { content, allowedMentions }) {
        if (state.dmError) throw state.dmError;
        assert.deepEqual(allowedMentions, { parse: [] });
        state.dms.push({ to: id, content });
      },
    },
    rest: {
      async get(route, { query } = {}) {
        state.requests.push(route);
        if (state.pollError) throw state.pollError;
        const voters = /answers\/(\d+)$/.exec(route);
        if (voters) {
          const all = state.votes[voters[1]] || [];
          const start = query.get("after") ? all.indexOf(query.get("after")) + 1 : 0;
          return { users: all.slice(start, start + 100).map((id) => ({ id, username: `rytter${id}`, global_name: null })) };
        }
        if (state.noPoll) return { content: "hej" };
        return {
          poll: {
            question: { text: "Hvem kører tirsdag?" },
            answers: [
              { answer_id: 1, poll_media: { text: "Ja" } },
              { answer_id: 2, poll_media: { text: "Nej" } },
            ],
            expiry: "2030-01-01T00:00:00Z",
            results: state.missingResults ? undefined : {
              is_finalized: state.finalized,
              // Like Discord: answers without votes are left out.
              answer_counts: Object.entries(state.votes).filter(([, ids]) => ids.length).map(([id, ids]) => ({ id: Number(id), count: ids.length })),
            },
          },
        };
      },
    },
  };
  const backend = {
    load: async () => { state.reads++; return [...docs.values()].map((doc) => structuredClone(doc)); },
    save: async (id, watch) => { docs.set(id, structuredClone(watch)); },
    remove: async (id) => { docs.delete(id); },
  };
  const restart = () => createPollWatcher({ backend, now: () => state.now });
  return { state, docs, client, channel, backend, user: { id: "9" }, watcher: restart(), restart };
}

test("message links are accepted from every Discord client and nothing else", () => {
  const expected = { guildId: "1", channelId: "2", messageId: "3" };
  assert.deepEqual(parseMessageLink(LINK), expected);
  assert.deepEqual(parseMessageLink(" <https://ptb.discord.com/channels/1/2/3> "), expected);
  for (const bad of ["", "hej", "https://discord.com/channels/1/2", "https://evil.example/channels/1/2/3", "https://discord.com/channels/@me/2/3"]) {
    assert.equal(parseMessageLink(bad), null, bad);
  }
});

test("the member is told once when an answer reaches the threshold, once when it drops, and again when it returns", async () => {
  const { state, client, user, watcher } = setup({ votes: { 1: ["100"] } });
  assert.match(await watcher.add(client, user, "1", LINK, 2), /^✅/);
  assert.equal(state.dms.length, 1); // Confirmation.

  await watcher.check(client);
  assert.equal(state.dms.length, 1);

  state.votes = { 1: ["100", "101"] };
  await watcher.check(client);
  await watcher.check(client);
  assert.equal(state.dms.length, 2);
  assert.match(state.dms[1].content, /\*\*Ja\*\* har nu 2 stemmer/);
  assert.match(state.dms[1].content, /• Anna\\_B\n• rytter101/);

  // Zero votes: Discord omits the answer entirely.
  state.votes = { 1: [] };
  await watcher.check(client);
  await watcher.check(client);
  assert.equal(state.dms.length, 3);
  assert.match(state.dms[2].content, /faldet til 0 stemmer/);

  state.votes = { 1: ["100", "101", "102"] };
  await watcher.check(client);
  assert.equal(state.dms.length, 4);
});

test("an excluded answer stays silent after restart and threshold changes, only for that watch", async () => {
  const { state, client, user, watcher, restart } = setup({ votes: { 1: ["100"], 2: ["101"] } });
  await watcher.add(client, user, "1", LINK, 5, "Nej");
  const resumed = restart();
  await resumed.add(client, user, "1", LINK, 1);
  await resumed.add(client, { id: "8" }, "1", LINK, 1);
  state.dms = [];
  await resumed.check(client);
  state.votes = {};
  await resumed.check(client);
  const alerts = id => state.dms.filter(dm => dm.to === id).map(dm => dm.content);
  assert.equal(alerts(user.id).length, 2);
  assert.ok(alerts(user.id).every(text => text.includes("**Ja**")));
  assert.equal(alerts("8").length, 4);
});

test("a restart does not repeat a message, and Firestore is read once", async () => {
  const { state, client, user, watcher, restart } = setup({ votes: { 1: ["100"] } });
  await watcher.add(client, user, "1", LINK, 1);
  await watcher.check(client);
  assert.equal(state.dms.length, 2);
  const restarted = restart();
  state.reads = 0;
  await restarted.check(client);
  await restarted.check(client);
  assert.equal(state.dms.length, 2);
  assert.equal(state.reads, 1);
});

test("missing results are not zero votes, even if the poll has just expired", async () => {
  const { state, docs, client, user, watcher } = setup({ votes: { 1: ["100"] } });
  await watcher.add(client, user, "1", LINK, 1);
  await watcher.check(client);
  state.missingResults = true;
  await watcher.check(client);
  state.missingResults = false;
  state.now = Date.parse("2030-01-01T00:00:01Z");
  state.votes = {};
  await watcher.check(client);
  assert.equal(state.dms.length, 2);
  assert.deepEqual(docs.get("3_9").reached, [1]);
  state.votes = { 1: ["100"] };
  state.finalized = true;
  await watcher.check(client);
  assert.equal(state.dms.length, 2);
  assert.equal(docs.size, 0);
});

test("the watch ends with the poll, after the final votes are counted", async () => {
  const { state, docs, client, user, watcher } = setup();
  await watcher.add(client, user, "1", LINK, 1);
  state.votes = { 2: ["100"] };
  state.finalized = true;
  await watcher.check(client);
  assert.match(state.dms[1].content, /\*\*Nej\*\*/);
  assert.equal(docs.size, 0);
  state.requests = [];
  await watcher.check(client);
  assert.deepEqual(state.requests, []);
});

test("a failed message is retried, and closed DMs end the watch", async () => {
  const { state, docs, client, user, watcher } = setup({ votes: { 1: ["100"] } });
  await watcher.add(client, user, "1", LINK, 1);
  state.dmError = new Error("network");
  await watcher.check(client);
  state.dmError = null;
  await watcher.check(client);
  assert.equal(state.dms.length, 2);

  state.votes = {};
  state.dmError = apiError(50007);
  await watcher.check(client);
  assert.equal(docs.size, 0);
});

test("a failed save after delivery is retried without repeating the DM", async (t) => {
  const { state, client, user, watcher, backend, restart } = setup({ votes: { 1: ["100"] } });
  await watcher.add(client, user, "1", LINK, 1);
  t.mock.method(backend, "save", async () => { throw new Error("offline"); }, { times: 1 });
  await watcher.check(client);
  await watcher.check(client);
  await restart().check(client);
  assert.equal(state.dms.length, 2);
});

test("a deleted poll or lost access ends the watch without sending names", async () => {
  for (const change of [{ pollError: apiError(10008) }, { canView: false }, { canView: false, votes: { 1: ["100"] } }]) {
    const { state, docs, client, user, watcher } = setup();
    await watcher.add(client, user, "1", LINK, 1);
    Object.assign(state, change);
    await watcher.check(client);
    assert.equal(docs.size, 0);
    assert.match(state.dms[1].content, /holdt op med at overvåge/);
    assert.doesNotMatch(state.dms[1].content, /Anna/);
  }
});

test("private threads require fresh parent permissions and thread membership", async () => {
  for (const revoked of ["parent", "thread"]) {
    const { state, docs, client, channel, user, watcher } = setup();
    channel.type = ChannelType.PrivateThread;
    channel.parentId = "42";
    let canReadParent = true;
    client.channels.fetch = async (id, { force } = {}) => {
      if (id === channel.parentId && force && revoked === "parent") canReadParent = state.canView;
      return channel;
    };
    channel.permissionsFor = () => ({ has: permission => canReadParent && permission !== "ManageThreads" });
    channel.members = {
      async fetch({ force }) {
        if (force && revoked === "thread" && !state.canView) throw apiError(10007);
        return user;
      },
    };
    assert.match(await watcher.add(client, user, "1", LINK, 1), /^✅/);
    state.canView = false;
    state.votes = { 1: ["100"] };
    await watcher.check(client);
    assert.equal(docs.size, 0);
    assert.doesNotMatch(state.dms[1].content, /Anna|tirsdag/);
    assert.match(await watcher.add(client, user, "1", LINK, 1), /ikke adgang/);
  }
});

test("a temporary Discord error keeps the watch", async () => {
  const { state, docs, client, user, watcher } = setup();
  await watcher.add(client, user, "1", LINK, 1);
  state.pollError = new Error("503");
  await watcher.check(client);
  assert.equal(docs.size, 1);
  assert.equal(state.dms.length, 1);
});

test("an old poll lookup cannot cancel or notify a replacement watch", async () => {
  const { state, docs, client, user, watcher } = setup();
  await watcher.add(client, user, "1", LINK, 1);
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const rest = { get() { started.resolve(); return pending.promise; } };
  const checking = watcher.check({ ...client, rest });
  await started.promise;
  await watcher.add(client, user, "1", LINK, 2);
  pending.reject(apiError(10008));
  await checking;
  assert.equal(docs.get("3_9").threshold, 2);
  assert.equal(state.dms.length, 2);
});

test("invalid requests are refused and store nothing", async () => {
  const cases = [
    ["hej", {}, /ligner ikke et link/],
    ["https://discord.com/channels/7/2/3", {}, /her på serveren/],
    [LINK, { canView: false }, /ikke adgang/],
    [LINK, { pollError: apiError(10008) }, /kan ikke finde/],
    [LINK, { noPoll: true }, /ikke en af Discords/],
    [LINK, { finalized: true }, /er slut/],
    [LINK, { dmError: apiError(50007) }, /private beskeder/],
  ];
  for (const [link, change, expected] of cases) {
    const { state, docs, client, user, watcher } = setup();
    Object.assign(state, change);
    assert.match(await watcher.add(client, user, "1", link, 2), expected);
    assert.equal(docs.size, 0);
  }
});

test("a member can watch ten polls, change a threshold and stop again", async () => {
  const { docs, client, user, watcher } = setup();
  for (let id = 1; id <= 10; id++) await watcher.add(client, user, "1", link(id), 2);
  assert.match(await watcher.add(client, user, "1", link(11), 2), /allerede 10/);
  assert.match(await watcher.add(client, user, "1", link(5), 8), /^✅/);
  assert.equal(docs.get("5_9").threshold, 8);

  assert.match(await watcher.stop("other", link(1)), /ikke den afstemning/);
  assert.equal(docs.size, 10);
  assert.match(await watcher.stop("9", link(1)), /stoppet/);
  assert.match(await watcher.stop("9", null), /9 overvågninger/);
  assert.equal(docs.size, 0);
});

test("concurrent commands can only claim the last slot once", async () => {
  const { state, docs, client, user, watcher } = setup();
  const add = (id) => watcher.add(client, user, "1", link(id), 1);
  for (let id = 1; id <= 9; id++) await add(id);
  const replies = await Promise.all([add(10), add(11)]);
  assert.equal(docs.size, 10);
  assert.equal(state.dms.length, 10);
  assert.equal(replies.filter(reply => reply.includes("allerede 10")).length, 1);
});

test("members share one voter lookup per page and receive DMs within Discord's limit", async () => {
  const voters = Array.from({ length: 250 }, (_, i) => String(1000 + i));
  const { state, client, user, watcher } = setup({ votes: { 1: voters } });
  await watcher.add(client, user, "1", LINK, 250);
  await watcher.add(client, { id: "8" }, "1", LINK, 200);
  state.requests = [];
  state.dms = [];
  await Promise.all([watcher.check(client), watcher.check(client)]);
  assert.deepEqual(state.dms.map(dm => dm.to).sort(), ["8", "9"]);
  assert.equal(state.requests.filter(route => route.includes("/answers/")).length, 3);
  const { content } = state.dms[0];
  assert.ok(content.length <= 2000);
  const listed = content.match(/^• /gm).length;
  assert.equal(listed + Number(/og (\d+) flere/.exec(content)[1]), 250);
});

test("minute ticks check polls at once after a start and then every five minutes, despite timer drift", async () => {
  const { state, client, user, watcher } = setup();
  await watcher.add(client, user, "1", LINK, 1);
  state.requests = [];
  const checkedAt = [];
  for (let minute = 0; minute <= 10; minute++) {
    const before = state.requests.length;
    await watcher.maybeCheck(client);
    if (state.requests.length > before) checkedAt.push(minute);
    state.now += 59_990;
  }
  assert.deepEqual(checkedAt, [0, 5, 10]);
});

test("adding an exclusion to a manual watch preserves the threshold and delivered alerts", async () => {
  const { state, docs, client, user, watcher } = setup({ votes: { 1: ["100"] } });
  await watcher.add(client, user, "1", LINK, 1);
  await watcher.check(client);
  await watcher.add(client, user, "1", LINK, 5, "Nej");
  state.votes[2] = ["101"];
  await watcher.check(client);
  assert.equal(docs.get("3_9").excludedAnswer, "Nej");
  assert.equal(docs.get("3_9").threshold, 1);
  assert.deepEqual(docs.get("3_9").reached, [1]);
  assert.equal(state.dms.length, 2);
});

test("retrying a full Ladder poll keeps delivered alerts without an excluded answer", async () => {
  const { state, client, user, watcher } = setup({ votes: { 1: ["100"] } });
  await watcher.add(client, user, "1", LINK, 1, null);
  await watcher.check(client);
  assert.equal(state.dms.length, 2);
  await watcher.add(client, user, "1", LINK, 1, null);
  await watcher.check(client);
  assert.equal(state.dms.length, 2);
});

test("replacing polls stops every watch on them, spares others and tells only the other members", async () => {
  const { state, docs, client, user, watcher, restart } = setup();
  const other = { id: "8" };
  for (const id of [3, 4, 5]) await watcher.add(client, user, "1", link(id), 2);
  for (const id of [3, 4]) await watcher.add(client, other, "1", link(id), 2);
  state.dms.length = 0;
  await restart().stopReplaced(client, [link(3), link(4)], [link(6)], user.id);
  assert.deepEqual([...docs.keys()], ["5_9"]);
  assert.deepEqual(state.dms.map(dm => dm.to), ["8"]);
  assert.ok(state.dms[0].content.includes(link(6)));
});

test("a failed replacement notice does not undo the stop", async (t) => {
  const { state, docs, client, user, watcher } = setup();
  t.mock.method(console, "error", () => {});
  await watcher.add(client, user, "1", LINK, 2);
  state.dmError = new Error("offline");
  await watcher.stopReplaced(client, [LINK], [link(6)], "8");
  assert.equal(docs.size, 0);
});
