const test = require("node:test");
const assert = require("node:assert/strict");
const { MessageFlags, PermissionsBitField } = require("discord.js");
const { createStreamingHandlers, isStreamingInteraction } = require("../../handlers/streamingHandlers");
const { StreamingError } = require("./model");

const guildId = "1195850595014299669", userId = "111111111111111111";
function interaction(overrides = {}) {
  const calls = [];
  const item = { guildId, user: { id: userId, username: "Rider", bot: false }, memberPermissions: new PermissionsBitField(0n),
    member: { roles: ["club-role"] },
    isButton: () => false, isModalSubmit: () => false, options: { getInteger: () => null },
    async deferReply(value) { calls.push(["defer", value]); item.deferred = true; },
    async reply(value) { calls.push(["reply", value]); }, async editReply(value) { calls.push(["edit", value]); },
    async showModal(value) { calls.push(["modal", value.toJSON()]); }, calls, ...overrides };
  return item;
}
function handler(service = {}) { return createStreamingHandlers({ service, guildId, adminRoleId: "admin-role", channelId: "1196454773558345768", getClubRoleId: async () => "club-role" }); }
const registration = { channels: { youtube: { url: "https://www.youtube.com/@DZR" } }, tokenHash: "never-show-this-hash", registrationId: "keep-registration-id" };
const reply = (i) => JSON.parse(JSON.stringify(i.calls.find(([method]) => method === "edit")[1]));

test("streaming_add acknowledges privately before role and registration lookups", async () => {
  const i = interaction({ commandName: "streaming_add" });
  const h = createStreamingHandlers({ service: { async getRegistration(id) {
    assert.equal(id, userId);
    assert.equal(i.deferred, true);
    return null;
  } }, guildId, getClubRoleId: async () => {
    assert.equal(i.deferred, true);
    return "club-role";
  } });
  assert.equal(isStreamingInteraction(i), true);
  await h.handle(i);
  assert.equal(i.calls[0][1].flags, MessageFlags.Ephemeral);
  assert.equal(reply(i).components[0].components[0].custom_id, `streaming:channels_new:${userId}`);
});

test("enrollment button opens the two-platform modal before acknowledging the interaction", async () => {
  const i = interaction({ customId: `streaming:channels_new:${userId}`, isButton: () => true });
  await handler({ async getRegistration() { return null; } }).handle(i);
  assert.equal(i.calls.length, 1);
  const [[method, modal]] = i.calls;
  assert.equal(method, "modal");
  assert.equal(modal.custom_id, `streaming:save_new:${userId}`);
  assert.deepEqual(modal.components.map((component) => component.components[0].custom_id), ["youtube", "twitch"]);
});

test("components from the retired Discord setup tell members to restart", async () => {
  const h = handler({ getRegistration() { assert.fail(); }, enroll() { assert.fail(); } });
  for (const entry of [{ customId: `streaming:channels:${userId}`, isButton: () => true },
    { customId: `streaming:save:${userId}`, isModalSubmit: () => true }]) {
    const i = interaction(entry);
    await h.handle(i);
    assert.equal(reply(i).content, "Start igen med /streaming_add.");
  }
});

test("new enrollment returns a key privately and a generic configured guide link", async () => {
  const i = interaction({ customId: `streaming:save_new:${userId}`, isModalSubmit: () => true,
    fields: { getTextInputValue: (platform) => platform === "youtube" ? "@DZR" : "" } });
  const setupUrl = "https://preview.example.test/streaming/setup";
  const h = createStreamingHandlers({ service: {
    async getRegistration() { return null; },
    async enroll(id, name, channels, options) {
      assert.equal(id, userId);
      assert.equal(name, "Rider");
      assert.deepEqual(channels, { youtube: "@DZR", twitch: "" });
      assert.deepEqual(options, { createOnly: true });
      return { registration, token: "one-time-personal-key" };
    },
  }, guildId, setupUrl, getClubRoleId: async () => "club-role" });
  await h.handle(i);
  assert.equal(i.calls[0][1].flags, MessageFlags.Ephemeral);
  const result = reply(i);
  assert.match(result.content, /one-time-personal-key/);
  assert.match(result.content, /valgfri/);
  assert.ok(result.content.endsWith(`Din YouTube kanal: ${registration.channels.youtube.url}`));
  assert.equal(result.components[0].components[0].url, setupUrl);
  assert.equal(result.components[0].components[0].custom_id, undefined);
  assert.equal(result.components[0].components[1].custom_id, `streaming:status:${userId}`);
  assert.ok(!JSON.stringify(result.components).includes("one-time-personal-key"));
  assert.ok(!JSON.stringify(result).includes(registration.tokenHash));
  assert.deepEqual(result.allowedMentions, { parse: [] });
});

test("existing registration and stale enrollment components open the guide without rotating the key", async () => {
  const before = structuredClone(registration);
  for (const entry of [{ commandName: "streaming_add" },
    { customId: `streaming:channels_new:${userId}`, isButton: () => true },
    { customId: `streaming:save_new:${userId}`, isModalSubmit: () => true }]) {
    const i = interaction(entry);
    await handler({ async getRegistration() { return registration; }, enroll() { assert.fail("must not rotate an existing key"); } }).handle(i);
    const result = reply(i);
    assert.equal(i.calls[0][1].flags, MessageFlags.Ephemeral);
    assert.match(result.content, /allerede tilmeldt/);
    assert.match(result.content, /nøgle og dine kanaler er uændrede/);
    assert.match(result.content, /erstatter gemning din gamle nøgle/);
    assert.equal(result.components[0].components[2].custom_id, `streaming:edit_channels:${userId}`);
    assert.ok(result.content.endsWith(`Din YouTube kanal: ${registration.channels.youtube.url}`));
    assert.ok(!JSON.stringify(result).includes(registration.tokenHash));
    const url = new URL(result.components[0].components[0].url);
    assert.equal(url.pathname, "/streaming/setup");
    assert.equal(url.search, "");
    assert.equal(url.hash, "");
    assert.ok(!url.href.includes(userId));
  }
  assert.deepEqual(registration, before);
});

test("a concurrent enrollment conflict recovers into guide access without returning a key", async () => {
  let reads = 0;
  const i = interaction({ customId: `streaming:save_new:${userId}`, isModalSubmit: () => true,
    fields: { getTextInputValue: () => "@DZR" } });
  await handler({ async getRegistration() { return ++reads === 1 ? null : registration; },
    async enroll() { throw new StreamingError("registration_exists", "Already enrolled", 409); },
  }).handle(i);
  assert.equal(reads, 2);
  assert.match(reply(i).content, /allerede tilmeldt/);
  assert.ok(!JSON.stringify(i.calls).includes(registration.tokenHash));
});

test("channel validation errors offer the correct retry button", async () => {
  for (const [customId, retryAction] of [[`save_new:${userId}`, "channels_new"],
    [`save_edit:${userId}:${registration.registrationId}`, "edit_channels"]]) {
    const i = interaction({ customId: `streaming:${customId}`, isModalSubmit: () => true,
      fields: { getTextInputValue: () => "" } });
    await handler({ async getRegistration() { return null; }, async enroll() {
      throw new StreamingError("missing_channels", "Angiv mindst én kanal.");
    } }).handle(i);
    const result = reply(i);
    assert.equal(result.content, "Angiv mindst én kanal.");
    assert.equal(result.components[0].components[0].custom_id, `streaming:${retryAction}:${userId}`);
  }
});

test("a guide URL with credentials or query parameters is rejected before enrollment", async () => {
  for (const setupUrl of ["https://preview.example.test/streaming/setup?key=secret", "https://user:secret@preview.example.test/streaming/setup", "http://preview.example.test/streaming/setup"]) {
    const i = interaction({ commandName: "streaming_add" });
    const h = createStreamingHandlers({ service: { getRegistration() { assert.fail(); }, enroll() { assert.fail(); } },
      guildId, setupUrl, getClubRoleId: async () => "club-role" });
    await h.handle(i);
    assert.match(reply(i).content, /midlertidigt utilgængelig/);
    assert.ok(!JSON.stringify(i.calls).includes("secret"));
  }
});

test("onboarding rejects DMs, other guilds, bots and forged owners", async () => {
  const h = handler({ getRegistration() { assert.fail(); }, enroll() { assert.fail(); } });
  for (const overrides of [{ commandName: "streaming_add", guildId: null },
    { commandName: "streaming_add", guildId: "other-guild" },
    { commandName: "streaming_add", user: { id: userId, bot: true } },
    { customId: "streaming:save_new:222222222222222222", isModalSubmit: () => true },
    { customId: "streaming:channels_new:222222222222222222", isButton: () => true },
    { customId: `streaming:save_edit:222222222222222222:${registration.registrationId}`, isModalSubmit: () => true }]) {
    const i = interaction(overrides);
    await h.handle(i);
    assert.equal(i.calls[0][0], "reply");
    assert.equal(i.calls[0][1].flags, MessageFlags.Ephemeral);
  }
});

test("a forged removal button cannot remove another member", async () => {
  const h = handler({ remove() { assert.fail(); } });
  const forged = interaction({ customId: "streaming:remove:222222222222222222", isButton: () => true });
  await h.handle(forged);
  assert.match(forged.calls[0][1].content, /dit eget flow/);
});

test("overview checks admin access at execution and never includes keys", async () => {
  let listed = false;
  const h = handler({ async overview() {
    listed = true;
    return [{ discordId: userId, discordName: "Rider", channels: { twitch: { url: "https://twitch.tv/dzr" } }, tokenHash: "secret-hash", lastLiveAt: Date.now() }];
  }, async issues() { return []; } });
  await h.handle(interaction({ commandName: "streaming_overview" }));
  assert.equal(listed, false);
  const admin = interaction({ commandName: "streaming_overview", memberPermissions: new PermissionsBitField(PermissionsBitField.Flags.Administrator) });
  await h.handle(admin);
  assert.equal(listed, true);
  const serialized = JSON.stringify(admin.calls);
  assert.ok(!serialized.includes("secret-hash"));
  assert.ok(serialized.includes(userId));
  assert.ok(serialized.includes("https://twitch.tv/dzr"));
});

test("Club Member self-removal is confirmed and passes only the invoking user's ID", async () => {
  let removed;
  const h = handler({ async remove(id) { removed = id; return true; } });
  await h.handle(interaction({ commandName: "streaming_remove" }));
  assert.equal(removed, undefined);
  await h.handle(interaction({ customId: `streaming:remove:${userId}`, isButton: () => true }));
  assert.equal(removed, userId);
});

test("Club Member role is required on command, button and modal for ordinary users and administrators", async () => {
  const h = handler({ getRegistration() { assert.fail("must reject before accessing registration"); }, enroll() { assert.fail(); }, remove() { assert.fail(); } });
  for (const permissions of [0n, PermissionsBitField.Flags.Administrator]) {
    for (const entry of [{ commandName: "streaming_add" }, { commandName: "streaming_remove" },
      { customId: `streaming:remove:${userId}`, isButton: () => true },
      { customId: `streaming:channels_new:${userId}`, isButton: () => true },
      { customId: `streaming:save_new:${userId}`, isModalSubmit: () => true },
      { customId: `streaming:edit_channels:${userId}`, isButton: () => true },
      { customId: `streaming:save_edit:${userId}:${registration.registrationId}`, isModalSubmit: () => true }]) {
      const i = interaction({ ...entry, member: { roles: permissions ? ["verified-role", "admin-role"] : ["verified-role"] },
        memberPermissions: new PermissionsBitField(permissions) });
      await h.handle(i);
      assert.equal(i.calls[0][1].flags, MessageFlags.Ephemeral);
      assert.match((i.calls.find(([method]) => method === "edit") || i.calls[0])[1].content, /Club Members/);
    }
  }
});

test("missing Club Member role configuration fails closed", async () => {
  const i = interaction({ commandName: "streaming_add" });
  await createStreamingHandlers({ service: {}, guildId }).handle(i);
  assert.match(reply(i).content, /Club Members/);
});

test("the bot registers one add command and keeps the streaming command permissions", () => {
  const commands = require("../../commands/slashCommands").filter(({ name }) => name.startsWith("streaming_"));
  assert.deepEqual(commands.map(({ name }) => name), ["streaming_add", "streaming_remove", "streaming_overview"]);
  for (const name of ["streaming_add", "streaming_remove"]) {
    const command = commands.find((entry) => entry.name === name);
    assert.equal(command.default_member_permissions, undefined);
    assert.equal(command.dm_permission, false);
  }
  assert.equal(commands.find((entry) => entry.name === "streaming_overview").default_member_permissions,
    String(PermissionsBitField.Flags.Administrator));
});

test("browser onboarding keeps the OBS key until a member explicitly replaces it", async (t) => {
  const { memoryDb } = require("./test-support");
  const { createStore } = require("./store");
  const { createStreamingService } = require("./service");
  const { createHttpApp } = require("../server");
  const { tokenMatches } = require("./model");
  const db = memoryDb();
  const editedChannel = { id: "UCbbbbbbbbbbbbbbbbbbbbbb", url: "https://www.youtube.com/@DZR-edited" };
  let published = 0, verified = 0;
  const service = createStreamingService({
    store: createStore(db), guildId, channelId: "1196454773558345768",
    providers: {
      async resolveChannel(_platform, input) {
        return input === editedChannel.url ? editedChannel : { id: "UCaaaaaaaaaaaaaaaaaaaaaa", ...registration.channels.youtube };
      },
      async verify() { verified++; return { streams: [], state: {} }; },
    },
    publisher: { async send() { published++; return "message-id"; }, async reportError() {} },
  });
  const h = handler(service);
  const command = interaction({ commandName: "streaming_add" });
  await h.handle(command);
  const channels = interaction({ customId: reply(command).components[0].components[0].custom_id, isButton: () => true });
  await h.handle(channels);
  const save = interaction({ customId: channels.calls[0][1].custom_id, isModalSubmit: () => true,
    fields: { getTextInputValue: p => p === "youtube" ? "@DZR" : "" } });
  await h.handle(save);
  const token = reply(save).content.match(/dzrs_\d+\.[A-Za-z0-9_-]{43}/)?.[0];
  assert.ok(token);
  const stored = await service.getRegistration(userId);
  assert.ok(tokenMatches(token, stored.tokenHash));
  assert.ok(!JSON.stringify([...db.documents]).includes(token));
  assert.ok(!JSON.stringify(reply(save).components).includes(token));

  const before = structuredClone([...db.documents]);
  const stale = interaction({ customId: save.customId, isModalSubmit: () => true });
  await h.handle(stale);
  assert.match(reply(stale).content, /allerede tilmeldt/);
  assert.ok(!JSON.stringify(stale.calls).includes(token));
  assert.deepEqual([...db.documents], before);

  const listener = createHttpApp({ streaming: service }).listen(0, "127.0.0.1");
  await new Promise(resolve => listener.once("listening", resolve));
  t.after(() => new Promise(resolve => listener.close(resolve)));
  const url = `http://127.0.0.1:${listener.address().port}/streaming/obs`;
  const now = Date.now();
  const event = { event: "test", platform: "youtube", sessionId: "browser_setup_test_123", sequence: 1, startedAt: now, sentAt: now };
  const post = key => fetch(url, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(event) });
  assert.equal((await post("wrong-key")).status, 401);
  assert.equal((await post(token)).status, 202);
  await service.tick();
  assert.equal(published, 0, "a connection test must not announce publicly");
  assert.equal(verified, 0, "a connection test must not call platform discovery");
  const status = interaction({ customId: `streaming:status:${userId}`, isButton: () => true });
  await h.handle(status);
  assert.match(reply(status).content, /DZR har modtaget et signal fra OBS/);
  assert.ok(!JSON.stringify(status.calls).includes(token));

  const reopened = interaction({ commandName: "streaming_add" });
  await handler(service).handle(reopened);
  assert.match(reply(reopened).content, /allerede tilmeldt/);
  const after = await service.getRegistration(userId);
  assert.equal(after.tokenHash, stored.tokenHash);
  assert.equal(after.registrationId, stored.registrationId);
  assert.deepEqual(after.channels, stored.channels);
  assert.ok(after.lastCallbackAt >= now);

  const edit = interaction({ customId: reply(reopened).components[0].components[2].custom_id, isButton: () => true });
  await h.handle(edit);
  const [[method, modal]] = edit.calls;
  assert.equal(method, "modal");
  assert.equal(modal.components[0].components[0].value, stored.channels.youtube.url);
  assert.equal((await service.getRegistration(userId)).tokenHash, stored.tokenHash);

  const replacement = { customId: modal.custom_id, isModalSubmit: () => true,
    fields: { getTextInputValue: platform => platform === "youtube" ? editedChannel.url : "" } };
  const replace = interaction(replacement);
  await h.handle(replace);
  const newToken = reply(replace).content.match(/dzrs_\d+\.[A-Za-z0-9_-]{43}/)?.[0];
  assert.ok(newToken && newToken !== token);
  assert.equal((await post(token)).status, 401);
  assert.equal((await post(newToken)).status, 202);
  const changed = await service.getRegistration(userId);
  assert.deepEqual(changed.channels.youtube, editedChannel);
  assert.equal(changed.createdAt, stored.createdAt);

  const repeatedEdit = interaction(replacement);
  await h.handle(repeatedEdit);
  assert.match(reply(repeatedEdit).content, /Start igen med \/streaming_add/);
  assert.deepEqual(await service.getRegistration(userId), changed);

  await service.remove(userId);
  await h.handle(interaction(replacement));
  assert.equal(await service.getRegistration(userId), null);
});
