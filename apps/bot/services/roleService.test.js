const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { loadCommonJs } = require("./test-support/verification");

test("missing prerequisites stay quiet while Discord lookup failures report once", async () => {
  const errors = [];
  const service = loadCommonJs(readFileSync(require.resolve("./roleService"), "utf8"), {
    "discord.js": {}, "./firebase": {}, "./approvalService": {},
  }, { console: { error: (...args) => errors.push(args) } });
  service.getPanelConfig = async () => ({ roles: [{ roleId: "team", requiredRoles: ["club"] }] });
  const guild = {
    id: "guild", client: { user: { id: "bot" } },
    members: { fetch: async () => ({ roles: { cache: new Map(), highest: { position: 2 } } }) },
    roles: { fetch: async () => ({ position: 1, name: "Club Member" }) },
  };
  const join = () => service.toggleUserRole(guild, "member", "team", "panel");
  assert.deepEqual(await join(), { action: "denied", message: "You need the following roles first: Club Member" });
  assert.equal(errors.length, 0);
  guild.roles.fetch = async id => {
    if (id === "club") throw new Error("Discord unavailable");
    return { position: 1 };
  };
  assert.equal((await join()).action, "denied");
  assert.equal(errors.length, 1);
});
