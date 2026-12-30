const test = require("node:test");
const assert = require("node:assert/strict");
const { PermissionsBitField } = require("discord.js");
const { discord: { roles } } = require("../../constants.json");
const config = require("../../config/config");
const { handleLadderLink } = require("../../handlers/ladderHandlers");
const ladderTeams = require("./ladderTeams");

const firebasePath = require.resolve("../firebase");
const fakeDb = {
  collection: () => ({ doc: () => ({ get: async () => ({ exists: false }), set: async () => {} }) }),
};
require.cache[firebasePath] = { id: firebasePath, filename: firebasePath, loaded: true, exports: { db: fakeDb } };

async function runLink(teamName, channelId, {
  guildId = config.discord.guildId, parentId, minutes = null, remove = false, admin = false, captain = false, role = { id: "123", mentionable: true },
} = {}) {
  let reply;
  await handleLadderLink({
    guildId,
    member: { roles: captain ? [roles.holdkaptajn] : [] },
    memberPermissions: new PermissionsBitField(admin ? PermissionsBitField.Flags.Administrator : 0n),
    channelId,
    channel: { id: channelId, parentId, isThread: () => Boolean(parentId) },
    options: {
      getString: () => teamName,
      getRole: () => role,
      getBoolean: () => remove,
      getInteger: () => minutes,
    },
    editReply: async (payload) => { reply = payload; },
  });
  return reply.content;
}

test("links require a team role and members cannot assign protected roles", async () => {
  const name = "Role test";
  const channel = "911";
  const role = { id: "912" };
  assert.match(await runLink(name, channel, { role }), /administrator/);
  assert.match(await runLink(name, channel, { admin: true, role: { id: config.discord.guildId } }), /everyone/);
  assert.equal(await ladderTeams.getTeam(name), null);
  assert.match(await runLink(name, channel, { admin: true, role: null }), /holdrolle/);
  await ladderTeams.link(name, channel);
  assert.match(await runLink(name, channel, { admin: true, role }), /<@&912>/);
  assert.match(await runLink(name, channel), /administrator/);
  assert.equal((await ladderTeams.getTeam(name)).roleId, role.id);
  await ladderTeams.unlink(name);
});

test("captains can manage the entire link including protected roles", async () => {
  const name = "Captain test";
  const channel = "921";
  const options = { captain: true, role: { id: "922", mentionable: false } };
  assert.match(await runLink(name, channel, options), /<@&922>/);
  options.role.id = "923";
  assert.match(await runLink(name, channel, options), /<@&923>/);
  await runLink(name, "924", { ...options, minutes: 30 });
  assert.equal(await ladderTeams.findByChannel(channel), null);
  assert.deepEqual(await ladderTeams.getTeam(name), { name, channelId: "924", roleId: "923", optaktMin: 30 });
  const link = require("../../commands/slashCommands").find(cmd => cmd.name === "ladder_link");
  assert.equal(link.options.find(option => option.name === "role").required, false);
  assert.match(await runLink(name, "924", { captain: true, remove: true, role: null }), /er fjernet/);
  assert.equal(await ladderTeams.getTeam(name), null);
});

test("a captain can link a new team with an optakt time from a thread", async () => {
  const teamName = "Chonky Chaser";
  const threadId = "100000000000000000";
  const parentId = "200000000000000000";

  const reply = await runLink(teamName, threadId, { captain: true, parentId, minutes: 45 });

  assert.deepEqual(await ladderTeams.findByChannel(parentId), { name: teamName, channelId: parentId, roleId: "123", optaktMin: 45 });
  assert.equal(await ladderTeams.findByChannel(threadId), null);
  assert.match(reply, /Chonky Chaser er tilknyttet <#200000000000000000>\./);
  assert.match(reply, /Optakt: 45 min før start\./);
});

test("ordinary members cannot create, change or remove links", async () => {
  const name = "DZR";
  assert.match(await runLink(name, "111"), /holdkaptajner/);
  assert.equal(await ladderTeams.getTeam(name), null);
  await ladderTeams.link(name, "111");
  assert.match(await runLink(name, "222"), /holdkaptajner/);
  assert.match(await runLink(name, "111", { remove: true }), /holdkaptajner/);
  assert.equal((await ladderTeams.getTeam(name)).channelId, "111");
});

test("an admin can change a link and its optakt time, then remove the team", async () => {
  const teamName = "DZR Racing";
  const previousChannel = "600000000000000000";
  const channelId = "700000000000000000";
  await ladderTeams.link(teamName, previousChannel, 45);
  await ladderTeams.link("DZR Racing 2", channelId);

  const update = await runLink(teamName, channelId, { admin: true, minutes: 90 });
  assert.match(update, /Optakt: 90 min før start\./);
  assert.deepEqual(await ladderTeams.findByChannel(channelId), { name: teamName, channelId, roleId: "123", optaktMin: 90 });
  assert.equal(await ladderTeams.findByChannel(previousChannel), null);
  assert.equal((await ladderTeams.getTeam("DZR Racing 2")).channelId, undefined);

  assert.match(await runLink(teamName, channelId, { admin: true, remove: true }), /er fjernet/);
  assert.equal(await ladderTeams.getTeam(teamName), null);
  assert.equal(await ladderTeams.findByChannel(channelId), null);
});

test("ladder_link is unavailable outside the configured guild", async () => {
  const channelId = "800000000000000000";
  const teamName = "Outside team";

  assert.match(await runLink(teamName, channelId, { guildId: "900000000000000000", admin: true }), /DZR-serveren/i);
  assert.match(await runLink(teamName, channelId, { guildId: null }), /DZR-serveren/i);
  assert.equal(await ladderTeams.getTeam(teamName), null);
});
