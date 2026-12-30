const test = require("node:test");
const assert = require("node:assert/strict");
const { ChannelType, MessageFlags, PermissionsBitField } = require("discord.js");
const { discord: { roles } } = require("../../constants.json");
const { discord: { guildId } } = require("../../config/config");
const ladderTeams = require("./ladderTeams");
const { createLadderPoll, parseSlot, buildPoll } = require("./ladderPoll");
const pollWatcher = require("../pollWatcher");

// The interaction router also imports image rendering and Firebase at startup.
const db = {};
require.cache[require.resolve("canvas")] = { loaded: true, exports: { registerFont() {} } };
require.cache[require.resolve("../firebase")] = { loaded: true, exports: { db } };
const { handleInteractions } = require("../../handlers/interactionHandler");
const { handleLadderPoll } = require("../../handlers/ladderHandlers");

const url = `https://discord.com/channels/${guildId}/20/30`;

function setup(t, overrides = {}) {
  const docs = new Map();
  let queue = Promise.resolve();
  const tx = {
    get: async ref => ({ data: () => docs.get(ref.id) }),
    set: (ref, data) => docs.set(ref.id, data),
    update: (ref, data) => Object.assign(docs.get(ref.id), data),
  };
  db.runTransaction = fn => (queue = queue.then(() => fn(tx)));
  db.collection = name => ({
    doc: id => ({
      id: `${name}/${id}`, firestore: db,
      async update(data) { Object.assign(docs.get(this.id), data); },
    }),
  });
  const team = { name: "DZR", channelId: "10", roleId: "123" };
  t.mock.method(ladderTeams, "getTeam", async name => name.trim().toLowerCase() === "dzr" ? team : null);
  const watch = t.mock.method(pollWatcher, "addPollWatch", async () => "✅ Aktiv");
  const thread = { id: "20", parentId: team.channelId, messages: { fetch: async () => [] }, send: t.mock.fn(async ({ poll }) => ({ url, poll })) };
  const bot = { id: "99" };
  const channel = {
    id: team.channelId, type: ChannelType.GuildText, guild: { id: guildId, members: { me: bot }, roles: { fetch: async id => ({ id }) } },
    permissionsFor: member => member.permissions,
    threads: { create: t.mock.fn(async () => thread) },
  };
  bot.permissions = new PermissionsBitField(["ViewChannel", "ReadMessageHistory", "SendMessages", "CreatePublicThreads", "SendMessagesInThreads", "SendPolls"]);
  const interaction = {
    commandName: "ladder_poll", guildId, channelId: "other", user: { id: "7" },
    member: { roles: { cache: new Set([roles.holdkaptajn]) }, permissions: new PermissionsBitField(["ViewChannel", "ReadMessageHistory", "SendMessages"]) },
    client: { channels: { fetch: t.mock.fn(async id => id === channel.id ? channel : id === thread.id ? thread : null) } },
    options: { getString: key => key === "team" ? "DZR" : overrides[key] ?? null, getInteger: key => overrides[key] ?? null, getBoolean: key => overrides[key] ?? null },
    isButton: () => false, isAutocomplete: () => false, isCommand: () => true, isStringSelectMenu: () => false,
    deferReply: t.mock.fn(), editReply: t.mock.fn(),
  };
  const reply = () => interaction.editReply.mock.calls.at(-1).arguments[0].content;
  return { interaction, reply, channel, team, thread, bot, watch, docs };
}

test("only DZR captains and admins can autocomplete teams with a channel or use the command", async t => {
  const { interaction, channel, reply } = setup(t);
  const command = require("../../commands/slashCommands").find(cmd => cmd.name === "ladder_poll");
  const [team, week, count, ...slots] = command.options;
  assert.deepEqual(slots.map(o => [o.name, Boolean(o.required)]), [["tid1", false], ["tid2", false], ["erstat", false]]);
  assert.ok(team.required && team.autocomplete);
  assert.deepEqual([week.name, week.min_value, week.max_value, count.name, count.min_value], ["uge", 1, 53, "antal", 1]);
  t.mock.method(ladderTeams, "list", async () => [{ name: "DZR", channelId: "10" }, { name: "DZR 2" }]);
  const respond = t.mock.fn();
  const autocomplete = () => handleInteractions({
    ...interaction, createdTimestamp: Date.now(), isAutocomplete: () => true,
    options: { getFocused: () => ({ name: "team", value: "dz" }) }, respond,
  });
  await autocomplete();
  assert.deepEqual(respond.mock.calls[0].arguments[0], [{ name: "DZR", value: "DZR" }]);
  for (const [server, role] of [[guildId, roles.verifiedMember], ["other", roles.admin]]) {
    interaction.guildId = server;
    interaction.member.roles = [role];
    await autocomplete();
    assert.deepEqual(respond.mock.calls.at(-1).arguments[0], []);
    await handleLadderPoll(interaction);
    assert.match(reply(), /holdkaptajner/);
  }
  assert.equal(channel.threads.create.mock.callCount(), 0);
});

test("a missing link, wrong guild or denied destination never falls back to another channel", async t => {
  const { interaction, team, bot, channel, docs } = setup(t);
  const run = () => handleLadderPoll(interaction);
  team.channelId = null;
  await run();
  assert.equal(interaction.client.channels.fetch.mock.callCount(), 0);
  team.channelId = "deleted";
  await run();
  team.channelId = "10";
  channel.guild.id = "other";
  await run();
  channel.guild.id = guildId;
  bot.permissions.remove("SendPolls");
  await run();
  bot.permissions.add("SendPolls");
  interaction.member.permissions.remove("ViewChannel");
  await run();
  assert.deepEqual(interaction.client.channels.fetch.mock.calls.map(c => c.arguments[0]), ["deleted", "10", "10", "10"]);
  assert.equal(channel.threads.create.mock.callCount(), 0);
  assert.equal(docs.size, 0);
});

test("Copenhagen Monday in ISO week 53 defaults to week 01, a native poll and a private watch at five", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-27T23:15:00Z") });
  const { interaction, reply, channel, thread, watch, docs } = setup(t);
  await handleInteractions(interaction);
  assert.deepEqual(interaction.deferReply.mock.calls[0].arguments[0], { flags: MessageFlags.Ephemeral });
  assert.deepEqual(channel.threads.create.mock.calls[0].arguments[0], { name: "🪜Uge 01", type: ChannelType.PublicThread, autoArchiveDuration: 10080 });
  assert.ok(docs.has("ladder_bot/poll-2027-W01-dzr"));
  const { poll } = thread.send.mock.calls[0].arguments[0];
  assert.deepEqual(poll.answers.map(a => a.text), ["4/1 Mandag", "5/1 Tirsdag", "6/1 Onsdag", "7/1 Torsdag", "8/1 Fredag", "9/1 Lørdag", "10/1 Søndag", "Kan ikke"]);
  assert.equal(poll.duration, 336);
  assert.equal(poll.allowMultiselect, true);
  assert.deepEqual(watch.mock.calls[0].arguments, [interaction.client, interaction.user, guildId, url, 5, "Kan ikke"]);
  assert.ok(reply().includes(url) && reply().includes("Aktiv"));
});

test("admin overrides are honored and a failed watch leaves the poll and link intact", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2025-12-22T10:00:00Z") });
  const { interaction, channel, watch, reply, docs } = setup(t, { uge: 3, antal: 7 });
  interaction.member.roles = [roles.admin];
  watch.mock.mockImplementationOnce(async () => { throw new Error("offline"); });
  t.mock.method(console, "error", () => {});
  await handleLadderPoll(interaction);
  assert.equal(channel.threads.create.mock.calls[0].arguments[0].name, "🪜Uge 03");
  assert.equal(docs.get("ladder_bot/poll-2026-W03-dzr").status, "posted");
  assert.equal(watch.mock.calls[0].arguments[4], 7);
  assert.ok(reply().includes(url) && reply().includes("Kunne ikke starte"));
  await handleLadderPoll(interaction);
  assert.match(reply(), /allerede/);
  assert.ok(reply().includes(url) && reply().includes("Aktiv"));
  assert.deepEqual(watch.mock.calls[1].arguments.slice(3), [url, 7, "Kan ikke"]);
  assert.equal(channel.threads.create.mock.callCount(), 1);
});

test("concurrent calls reserve one poll per team and ISO week, including across years", async t => {
  const { interaction: { client }, channel, watch } = setup(t);
  const now = new Date("2026-12-27T22:45:00Z");
  const results = await Promise.all([createLadderPoll(client, "DZR", { now }), createLadderPoll(client, " dzr ", { now, week: 53 })]);
  assert.equal(results.filter(r => r.duplicate).length, 1);
  assert.equal(channel.threads.create.mock.callCount(), 1);
  assert.equal((await createLadderPoll(client, "DZR", { now, week: 1 })).url, url);
  const previous = new Date("2025-12-26T12:00:00Z");
  assert.equal((await createLadderPoll(client, "DZR", { now: previous })).url, url);
  assert.match((await createLadderPoll(client, "DZR", { now: previous, week: 53 })).error, /ISO-år/);
  ladderTeams.getTeam.mock.mockImplementationOnce(async () => ({ name: "DZR B", channelId: channel.id, roleId: "456" }));
  assert.equal((await createLadderPoll(client, "DZR B", { now })).url, url);
  assert.equal(channel.threads.create.mock.callCount(), 4);
  assert.equal(watch.mock.callCount(), 0);
});

test("a failed reservation stops the post, a failed link write preserves the poll and its watch", async t => {
  const { interaction, reply, channel, thread, docs, watch } = setup(t);
  t.mock.method(console, "error", () => {});
  const offline = async () => { throw new Error("offline"); };
  t.mock.method(db, "runTransaction", offline, { times: 1 });
  await handleLadderPoll(interaction);
  assert.equal(channel.threads.create.mock.callCount(), 0);

  const ref = db.collection("ladder_bot").doc("test");
  t.mock.method(ref, "update").mock.mockImplementationOnce(offline, 1);
  watch.mock.mockImplementationOnce(offline);
  db.collection = () => ({ doc: () => ref });
  await handleLadderPoll(interaction);
  assert.ok(reply().includes(url) && reply().includes("kunne ikke gemmes"));
  assert.equal(docs.get(ref.id).threadId, thread.id);
  const poll = thread.send.mock.calls[0].arguments[0].poll;
  interaction.client.user = { id: "99" };
  thread.messages = { fetch: async () => [
    { author: interaction.user, poll, url: "wrong" },
    { author: interaction.client.user, poll, url },
  ] };
  await handleLadderPoll(interaction);
  assert.ok(reply().includes(url) && reply().includes("Aktiv"));
  assert.equal(docs.get(ref.id).url, url);
  assert.deepEqual(watch.mock.calls[1].arguments.slice(3), [url, 5, "Kan ikke"]);

  interaction.user = { id: "8" };
  delete thread.messages;
  await handleLadderPoll(interaction);
  assert.equal(watch.mock.calls[2].arguments[1].id, "8");
  assert.equal(channel.threads.create.mock.callCount(), 1);
  assert.equal(thread.send.mock.callCount(), 1);
});

test("another caller cannot send while the first Discord request is pending", async t => {
  const { interaction, thread, reply, watch } = setup(t);
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  thread.send.mock.mockImplementationOnce(({ poll }) => { started.resolve(); return pending.promise.then(() => ({ url, poll })); });
  const first = handleLadderPoll(interaction);
  await started.promise;
  await handleLadderPoll(interaction);
  assert.match(reply(), /ved at blive oprettet/);
  assert.equal(watch.mock.callCount(), 0);
  pending.resolve();
  await first;
  assert.equal(thread.send.mock.callCount(), 1);
});

test("a timeout with no stored poll allows another send in the same thread", async t => {
  const { interaction, docs, thread, watch, channel } = setup(t);
  t.mock.method(console, "error", () => {});
  thread.send.mock.mockImplementationOnce(async () => { throw new Error("timeout"); });
  await handleLadderPoll(interaction);
  assert.equal([...docs.values()][0].status, "retry");
  assert.equal(watch.mock.callCount(), 0);
  await handleLadderPoll(interaction);
  assert.equal(thread.send.mock.callCount(), 2);
  assert.equal(channel.threads.create.mock.callCount(), 1);
  assert.equal(watch.mock.callCount(), 1);
});

test("a timeout after Discord accepted the poll recovers it immediately", async t => {
  const { interaction, channel, thread, watch, docs, bot } = setup(t);
  t.mock.method(console, "error", () => {});
  thread.send.mock.mockImplementationOnce(async ({ poll }) => {
    thread.messages.fetch = async () => [{ author: bot, poll, url }];
    throw new Error("timeout");
  });
  await handleLadderPoll(interaction);
  assert.equal([...docs.values()][0].url, url);
  assert.equal(watch.mock.callCount(), 1);
  await handleLadderPoll(interaction);
  assert.equal(channel.threads.create.mock.callCount(), 1);
  assert.equal(thread.send.mock.callCount(), 1);
});

test("failed Discord reads keep the reservation until the poll can be checked", async t => {
  const { interaction, thread, docs, watch } = setup(t);
  t.mock.method(console, "error", () => {});
  thread.send.mock.mockImplementationOnce(async () => { throw new Error("timeout"); });
  thread.messages.fetch = async () => { throw new Error("offline"); };
  await handleLadderPoll(interaction);
  await handleLadderPoll(interaction);
  assert.equal([...docs.values()][0].status, "creating");
  assert.equal(thread.send.mock.callCount(), 1);
  assert.equal(watch.mock.callCount(), 0);
  thread.messages.fetch = async () => [];
  await handleLadderPoll(interaction);
  assert.equal(watch.mock.callCount(), 1);
});

for (const source of ["id", "active", "archived", "missing"]) {
  test(`stale reservation recovers a thread from ${source}`, async t => {
    const { interaction, channel, thread, bot, docs } = setup(t);
    const now = new Date("2026-03-10T12:00:00Z");
    const key = "ladder_bot/poll-2026-W11-dzr";
    Object.assign(thread, { name: "🪜Uge 11", ownerId: bot.id, type: ChannelType.PublicThread, createdTimestamp: now.getTime() - 600000 });
    docs.set(key, { channelId: channel.id, status: "creating", createdAt: new Date(thread.createdTimestamp),
      threadId: source === "id" ? thread.id : null });
    channel.threads.fetchActive = async () => ({ threads: source === "active" ? [thread] : [] });
    channel.threads.fetchArchived = async () => ({ threads: source === "archived" ? [thread] : [] });
    const result = await createLadderPoll(interaction.client, "DZR", { now, week: 11 });
    assert.equal(result.url, url);
    assert.equal(docs.get(key).status, "posted");
    assert.equal(channel.threads.create.mock.callCount(), source === "missing" ? 1 : 0);
    assert.equal(thread.send.mock.callCount(), 1);
  });
}

test("a deleted retry thread is replaced, but a permission error never creates another thread", async t => {
  const { interaction, channel, thread, docs, watch } = setup(t);
  t.mock.method(console, "error", () => {});
  thread.send.mock.mockImplementationOnce(async () => { throw Object.assign(new Error(), { status: 403 }); });
  await handleLadderPoll(interaction);
  let code = 50001;
  interaction.client.channels.fetch.mock.mockImplementation(async id => {
    if (id === channel.id) return channel;
    throw Object.assign(new Error(), { code });
  });
  await handleLadderPoll(interaction);
  assert.equal(channel.threads.create.mock.callCount(), 1);
  code = 10003; // Unknown Channel
  const replacement = { id: "21", send: async ({ poll }) => ({ url: url.replace("/20/", "/21/"), poll }) };
  channel.threads.create.mock.mockImplementationOnce(async () => replacement);
  await handleLadderPoll(interaction);
  assert.equal(channel.threads.create.mock.callCount(), 2);
  assert.equal([...docs.values()][0].threadId, replacement.id);
  assert.equal(watch.mock.callCount(), 1);
});

test("time slots accept common spellings and reject invalid ranges", () => {
  for (const [input, expected] of [
    ["19:00-20:00", "19:00-20:00"], [" 19 – 20.30 ", "19:00-20:30"], ["9-10", "09:00-10:00"],
    ["20:00-19:00", null], ["19-19", null], ["24:00-25:00", null], ["19:60-20:00", null], ["aften", null],
  ]) assert.equal(parseSlot(input), expected, input);
});

test("invalid or identical slots post nothing", async t => {
  for (const slots of [{ tid1: "aften" }, { tid1: "19-20", tid2: "19:00-20:00" }]) {
    const { interaction, reply, channel, docs } = setup(t, slots);
    await handleLadderPoll(interaction);
    assert.match(reply(), /tidsslots/);
    assert.equal(channel.threads.create.mock.callCount(), 0);
    assert.equal(docs.size, 0);
    t.mock.restoreAll();
  }
});

// Each sent poll gets its own link and can be found again in the thread.
function storePolls(thread, bot) {
  const messages = [];
  const store = async ({ poll }) => {
    const message = { author: bot, poll, url: url.replace(/30$/, 30 + messages.length) };
    messages.push(message);
    return message;
  };
  thread.messages.fetch = async () => messages;
  thread.send.mock.mockImplementation(store);
  return messages;
}

test("one slot gives one dated poll", async t => {
  const { interaction: { client }, thread } = setup(t);
  await createLadderPoll(client, "DZR", { week: 53, slots: ["19-20"], now: new Date("2026-12-22T12:00:00Z") });
  assert.equal(thread.send.mock.callCount(), 1);
  assert.deepEqual(thread.send.mock.calls[0].arguments[0].poll.answers.map(a => a.text), [
    "28/12 Mandag 19:00-20:00", "29/12 Tirsdag 19:00-20:00", "30/12 Onsdag 19:00-20:00", "31/12 Torsdag 19:00-20:00",
    "1/1 Fredag 19:00-20:00", "2/1 Lørdag 19:00-20:00", "3/1 Søndag 19:00-20:00", "Kan ikke",
  ]);
});

test("missing, deleted or unavailable roles never start a poll", async t => {
  const { interaction, team, thread, channel, docs } = setup(t);
  const run = () => createLadderPoll(interaction.client, team.name);
  delete team.roleId;
  assert.match((await run()).error, /ladder_link/);
  team.roleId = "123";
  channel.guild.roles.fetch = async () => null;
  assert.match((await run()).error, /ladder_link/);
  t.mock.method(console, "error", () => {});
  channel.guild.roles.fetch = async () => { throw new Error("offline"); };
  assert.match((await run()).error, /Prøv igen/);
  assert.equal(docs.size, 0);
  assert.equal(channel.threads.create.mock.callCount(), 0);
  assert.equal(thread.send.mock.callCount(), 0);
});

test("only ten actual times require a reaction to decline", () => {
  const times = Array.from({ length: 10 }, (_, i) => `Tid ${i + 1}`);
  const nine = buildPoll("Hvornår?", times.slice(0, 9));
  assert.deepEqual(nine.answers, [...times.slice(0, 9), "Kan ikke"]);
  assert.equal(nine.content, undefined);
  const ten = buildPoll("Hvornår?", times);
  assert.deepEqual(ten.answers, times);
  assert.match(ten.content, /👎/);
});

test("two slots split the week into two watched polls within Discord's limits", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-22T12:00:00Z") });
  const { interaction, reply, thread, bot, watch, channel } = setup(t, { tid1: "19:00-20:00", tid2: "20:00-20:30" });
  const messages = storePolls(thread, bot);
  await handleLadderPoll(interaction);
  const [first, second] = messages.map(m => m.poll.answers.map(a => a.text));
  assert.equal(messages.length, 2);
  const [start, followup] = thread.send.mock.calls.map(call => call.arguments[0]);
  assert.match(start.content, /^<@&123>\nReagér med 👎 .*hvis du ikke kan/);
  assert.deepEqual(start.allowedMentions, { parse: [], roles: ["123"] });
  assert.equal(followup.content, undefined);
  assert.deepEqual(first.slice(0, 3), ["28/12 Mandag 19:00-20:00", "28/12 Mandag 20:00-20:30", "29/12 Tirsdag 19:00-20:00"]);
  assert.deepEqual([first.length, first.at(-1)], [10, "1/1 Fredag 20:00-20:30"]);
  assert.deepEqual(second, [
    "2/1 Lørdag 19:00-20:00", "2/1 Lørdag 20:00-20:30",
    "3/1 Søndag 19:00-20:00", "3/1 Søndag 20:00-20:30", "Kan ikke",
  ]);
  assert.ok([...first, ...second].every(text => text.length <= 55));
  const nonces = thread.send.mock.calls.map(c => c.arguments[0].nonce);
  assert.equal(new Set(nonces).size, 2);
  assert.deepEqual(watch.mock.calls.map(c => [c.arguments[3], c.arguments[5]]), [[messages[0].url, null], [messages[1].url, "Kan ikke"]]);
  assert.ok(messages.every(m => reply().includes(m.url)));

  // Repeating the command finds both polls and says so when the times differ.
  await handleLadderPoll(interaction);
  assert.match(reply(), /allerede/);
  assert.doesNotMatch(reply(), /ikke brugt/);
  interaction.options.getString = key => ({ team: "DZR", tid1: "18-19" })[key] ?? null;
  await handleLadderPoll(interaction);
  assert.match(reply(), /19:00-20:00 og 20:00-20:30, så dine nye tidsslots er ikke brugt/);
  assert.equal(thread.send.mock.callCount(), 2);
  assert.equal(channel.threads.create.mock.callCount(), 1);
});

test("a retry after the second poll failed sends only that one, with the first times", async t => {
  const { interaction: { client }, thread, bot, docs } = setup(t);
  t.mock.method(console, "error", () => {});
  const messages = storePolls(thread, bot);
  const now = new Date();
  thread.send.mock.mockImplementationOnce(async () => { throw Object.assign(new Error(), { status: 429 }); }, 1);
  const failed = await createLadderPoll(client, "DZR", { now, slots: ["19-20", "20-21"] });
  assert.match(failed.error, /Kun en del/);
  const result = await createLadderPoll(client, "DZR", { now, slots: ["17-18", "18-19"] });
  assert.deepEqual(result.urls, messages.map(m => m.url));
  assert.equal(messages.length, 2);
  assert.match(messages[1].poll.answers[0].text, /19:00-20:00$/);
  assert.equal([...docs.values()][0].status, "posted");
});

test("new times are used when nothing was posted the first time", async t => {
  const { interaction: { client }, thread, bot } = setup(t);
  t.mock.method(console, "error", () => {});
  const messages = storePolls(thread, bot);
  const now = new Date();
  thread.send.mock.mockImplementationOnce(async () => { throw Object.assign(new Error(), { status: 400 }); });
  assert.match((await createLadderPoll(client, "DZR", { now, slots: ["19-20"] })).error, /blev ikke sendt/);
  await createLadderPoll(client, "DZR", { now, slots: ["17-18"] });
  assert.match(messages[0].poll.answers[0].text, /17:00-18:00$/);
});

for (const [name, retry, warned] of [["other times", { tid1: "17-18" }, true], ["no times", {}, false]]) {
  test(`a rejected send whose poll is already in the thread keeps it when repeated with ${name}`, async t => {
    const { interaction, reply, thread, bot, docs } = setup(t, { tid1: "19-20" });
    t.mock.method(console, "error", () => {});
    const messages = storePolls(thread, bot);
    const readThread = thread.messages.fetch;
    // Discord stores the poll, rejects the client's internal retry, and the check afterwards fails.
    thread.send.mock.mockImplementationOnce(async payload => {
      messages.push({ author: bot, poll: payload.poll, url });
      throw Object.assign(new Error(), { status: 400 });
    });
    thread.messages.fetch = async () => { throw new Error("offline"); };
    await handleLadderPoll(interaction);
    const saved = [...docs.values()][0];
    assert.deepEqual([saved.status, saved.slots], ["creating", ["19:00-20:00"]]);

    thread.messages.fetch = readThread;
    interaction.options.getString = key => ({ team: "DZR", ...retry })[key] ?? null;
    await handleLadderPoll(interaction);
    assert.ok(reply().includes(url));
    assert.equal(/ikke brugt/.test(reply()), warned);
    assert.equal(messages.length, 1);
    assert.deepEqual([...docs.values()][0].slots, ["19:00-20:00"]);
  });
}

test("a rejected send whose poll can be read is adopted at once", async t => {
  const { interaction: { client }, thread, bot } = setup(t);
  const messages = storePolls(thread, bot);
  thread.send.mock.mockImplementationOnce(async ({ poll }) => {
    messages.push({ author: bot, poll, url });
    throw Object.assign(new Error(), { status: 400 });
  });
  const result = await createLadderPoll(client, "DZR", { slots: ["19-20"] });
  assert.equal(result.url, url);
  assert.equal(thread.send.mock.callCount(), 1);
});

for (const retry of [["17-18"], []]) {
  test(`a poll the first check missed decides the times of a retry with ${retry.length} slots`, async t => {
    const { interaction: { client }, thread, bot, docs } = setup(t);
    t.mock.method(console, "error", () => {});
    const messages = storePolls(thread, bot);
    const now = new Date();
    let late;
    thread.send.mock.mockImplementationOnce(async ({ poll }) => {
      late = { author: bot, poll, url };
      throw new Error("timeout");
    });
    assert.match((await createLadderPoll(client, "DZR", { now, slots: ["19-20"] })).error, /blev ikke sendt/);
    messages.push(late);
    const result = await createLadderPoll(client, "DZR", { now, slots: retry });
    assert.deepEqual([result.url, result.slots], [url, ["19:00-20:00"]]);
    assert.equal(thread.send.mock.callCount(), 1);
    assert.deepEqual([...docs.values()][0].slots, ["19:00-20:00"]);
  });
}

test("a nonce replay of a poll with other times is not reported as the new one", async t => {
  const { interaction: { client }, thread, bot, docs } = setup(t);
  t.mock.method(console, "error", () => {});
  const messages = storePolls(thread, bot);
  const now = new Date();
  let first;
  thread.send.mock.mockImplementationOnce(async ({ poll }) => {
    first = { author: bot, poll, url };
    throw new Error("timeout");
  });
  await createLadderPoll(client, "DZR", { now, slots: ["19-20"] });
  thread.send.mock.mockImplementationOnce(async () => first);
  assert.match((await createLadderPoll(client, "DZR", { now, slots: ["17-18"] })).error, /Kunne ikke bekræfte/);
  assert.deepEqual([...docs.values()][0].slots, ["19:00-20:00"]);
  messages.push(first);
  const result = await createLadderPoll(client, "DZR", { now, slots: ["17-18"] });
  assert.deepEqual([result.url, result.slots], [url, ["19:00-20:00"]]);
  assert.equal(thread.send.mock.callCount(), 2);
});

for (const separator of ["-", " – ", " til "]) {
  test(`recovery reads or safely rejects slot answers using "${separator}"`, async t => {
    const { interaction: { client }, thread, bot, docs } = setup(t);
    t.mock.method(console, "error", () => {});
    const messages = storePolls(thread, bot);
    const now = new Date("2026-12-22T12:00:00Z");
    await createLadderPoll(client, "DZR", { now, slots: ["19-20", "20-21"] });
    // Simulate a crash before the links were saved, then a different display format.
    const saved = [...docs.values()][0];
    Object.assign(saved, { status: "creating", leaseUntil: 0, url: null, urls: null, slots: null });
    for (const { poll } of messages) {
      for (const answer of poll.answers) answer.text = answer.text.replace("-", separator);
    }
    const result = await createLadderPoll(client, "DZR", { now });
    assert.equal(thread.send.mock.callCount(), 2);
    if (separator === " til ") {
      assert.match(result.error, /Kunne ikke bekræfte/);
      assert.equal([...docs.values()][0].url, undefined);
    } else {
      assert.deepEqual(result.slots, ["19:00-20:00", "20:00-21:00"]);
      assert.deepEqual(result.urls, messages.map(m => m.url));
    }
  });
}

// A thread that pages like Discord, so replaced polls are left out only when `after` is used.
function setupReplacement(t, overrides) {
  const context = setup(t, overrides);
  const { interaction, thread, bot } = context;
  const messages = [];
  const nonces = new Map();
  thread.messages.fetch = async ({ after }) => messages.filter(m => BigInt(m.id) > BigInt(after));
  thread.send.mock.mockImplementation(async ({ poll, nonce }) => {
    if (nonces.has(nonce)) return nonces.get(nonce);
    const id = String(30 + messages.length);
    const message = { id, author: bot, poll, url: url.replace(/30$/, id) };
    messages.push(message);
    nonces.set(nonce, message);
    return message;
  });
  const order = [];
  const stop = t.mock.method(pollWatcher, "stopReplacedPollWatches", async (_client, links) => { order.push(["stop", ...links]); });
  interaction.client.rest = { post: t.mock.fn(async route => { order.push(["close", route]); }) };
  const run = options => {
    interaction.options.getString = key => ({ team: "DZR", ...options })[key] ?? null;
    interaction.options.getBoolean = key => options[key] ?? null;
    return handleLadderPoll(interaction);
  };
  return { ...context, messages, order, stop, run, doc: () => [...context.docs.values()][0] };
}
const closed = id => ["close", `/channels/20/polls/${id}/expire`];

test("erstat posts new polls in the same thread, then stops the old watches and closes the old polls", async t => {
  const { run, reply, messages, order, stop, watch, channel, doc, interaction, thread } = setupReplacement(t);
  await run({ tid1: "19-20", tid2: "20-21" });
  assert.equal(order.length, 0);
  const old = messages.map(m => m.url);
  await run({ tid1: "18-19", erstat: true });
  assert.equal(channel.threads.create.mock.callCount(), 1);
  assert.equal(messages.length, 3);
  assert.match(messages[2].poll.answers[0].text, /18:00-19:00$/);
  assert.deepEqual(order, [["stop", ...old], closed(30), closed(31)]);
  assert.deepEqual(stop.mock.calls[0].arguments, [interaction.client, old, [messages[2].url], "7"]);
  assert.equal(watch.mock.calls.at(-1).arguments[3], messages[2].url);
  assert.match(reply(), /Afstemning oprettet/);
  assert.match(reply(), /gamle afstemning er lukket/);
  assert.deepEqual([doc().status, doc().urls, doc().slots, doc().replaced], ["posted", [messages[2].url], ["18:00-19:00"], []]);

  // Repeating without erstat keeps the new poll, and the same times can be replaced again.
  await run({ tid1: "18-19" });
  assert.match(reply(), /findes allerede/);
  assert.equal(messages.length, 3);
  await run({ tid1: "18-19", erstat: true });
  assert.equal(messages.length, 4);
  const sent = thread.send.mock.calls.map(call => call.arguments[0]);
  assert.match(sent[0].content, /^<@&123>\nReagér med 👎/);
  assert.deepEqual(sent.slice(1).map(m => m.content), [undefined, "<@&123>", "<@&123>"]);
  assert.deepEqual(sent[0].allowedMentions, { parse: [], roles: ["123"] });
  assert.deepEqual(order.slice(3), [["stop", messages[2].url], closed(32)]);
});

test("erstat without an existing poll only creates one", async t => {
  const { run, messages, order, reply } = setupReplacement(t);
  await run({ erstat: true });
  assert.equal(messages.length, 1);
  assert.equal(order.length, 0);
  assert.doesNotMatch(reply(), /gamle/);
});

test("a failed replacement leaves the old poll and its watches until a retry has posted the new one", async t => {
  const { run, reply, thread, messages, order } = setupReplacement(t);
  t.mock.method(console, "error", () => {});
  await run({ tid1: "19-20" });
  thread.send.mock.mockImplementationOnce(async () => { throw Object.assign(new Error(), { status: 400 }); });
  await run({ tid1: "18-19", erstat: true });
  assert.match(reply(), /blev ikke sendt/);
  assert.equal(order.length, 0);
  await run({ tid1: "18-19", erstat: true });
  assert.equal(messages.length, 2);
  assert.match(messages[1].poll.answers[0].text, /18:00-19:00$/);
  assert.deepEqual(order, [["stop", messages[0].url], closed(30)]);
});

test("a replacement that Discord stored before the bot lost the answer is adopted, not sent twice", async t => {
  const { run, thread, messages, order, bot } = setupReplacement(t);
  t.mock.method(console, "error", () => {});
  await run({ tid1: "19-20" });
  const readThread = thread.messages.fetch;
  thread.send.mock.mockImplementationOnce(async ({ poll }) => {
    messages.push({ id: "31", author: bot, poll, url: url.replace(/30$/, "31") });
    thread.messages.fetch = async () => { throw new Error("offline"); };
    throw new Error("timeout");
  });
  await run({ tid1: "18-19", erstat: true });
  assert.equal(order.length, 0);
  thread.messages.fetch = readThread;
  await run({ tid1: "18-19", erstat: true });
  assert.equal(messages.length, 2);
  assert.deepEqual(order, [["stop", messages[0].url], closed(30)]);
});

test("cleanup that fails is finished by repeating the command, and a closed or deleted poll counts as done", async t => {
  const { run, reply, interaction, messages, doc, team, channel } = setupReplacement(t);
  t.mock.method(console, "error", () => {});
  await run({});
  const { post } = interaction.client.rest;
  post.mock.mockImplementationOnce(async () => { throw new Error("offline"); });
  await run({ erstat: true });
  assert.match(reply(), /måske ikke stoppet/);
  assert.deepEqual(doc().replaced, [messages[0].url]);
  // Cleanup needs no new mention, even if a role lookup would fail.
  team.roleId = "123";
  channel.guild.roles = { fetch: async () => { throw new Error("offline"); } };
  post.mock.mockImplementationOnce(async () => { throw Object.assign(new Error(), { code: 520001 }); });
  await run({});
  assert.match(reply(), /gamle afstemning er lukket/);
  assert.deepEqual(doc().replaced, []);
  assert.equal(messages.length, 2);
});

test("overlapping erstat during cleanup finishes the cleanup without posting or losing links", async t => {
  const { run, reply, interaction, messages, order, doc } = setupReplacement(t);
  await run({ tid1: "19-20", tid2: "20-21" });
  const old = messages.map(m => m.url);
  const { post } = interaction.client.rest;
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  post.mock.mockImplementationOnce(async () => { started.resolve(); await pending.promise; });
  const first = run({ tid1: "18-19", erstat: true });
  await started.promise;
  assert.deepEqual(doc().replaced, old);

  await run({ tid1: "17-18", erstat: true });
  assert.match(reply(), /ikke oprettet en ny afstemning/);
  assert.equal(messages.length, 3);
  assert.deepEqual(doc().replaced, []);

  // The next replacement is posted while the first cleanup is still waiting, and its own cleanup fails.
  t.mock.method(console, "error", () => {});
  post.mock.mockImplementationOnce(async () => { throw new Error("offline"); }, post.mock.callCount());
  await run({ tid1: "17-18", erstat: true });
  assert.equal(messages.length, 4);
  pending.resolve();
  await first;
  assert.deepEqual(doc().replaced, [messages[2].url]);

  await run({ tid1: "17-18" });
  assert.deepEqual(order.at(-1), closed(32));
  assert.deepEqual(doc().replaced, []);
});

test("cleanup that stops halfway keeps only the poll that is still open", async t => {
  const { run, interaction, messages, doc } = setupReplacement(t);
  t.mock.method(console, "error", () => {});
  await run({ tid1: "19-20", tid2: "20-21" });
  interaction.client.rest.post.mock.mockImplementationOnce(async () => { throw new Error("offline"); }, 1);
  await run({ erstat: true });
  assert.deepEqual(doc().replaced, [messages[1].url]);
});
