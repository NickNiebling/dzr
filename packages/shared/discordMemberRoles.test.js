const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCommonJs } = require('../../apps/bot/services/test-support/verification');
const { compile } = require('./test-support/membership');

function setup(responses) {
  let now = 100;
  const calls = [];
  const roles = loadCommonJs(compile('lib/discordMemberRoles'), {
    '@/app/lib/sharedConstants': { ADMIN_ROLE_ID: 'admin', DISCORD_GUILD_ID_DEFAULT: 'guild' },
  }, {
    process: { env: { DISCORD_BOT_TOKEN: 'test' } },
    Date: { now: () => now },
    setTimeout: (resolve, ms) => { now += ms; resolve(); },
    fetch: async () => { calls.push(now); return responses.shift(); },
    console: { error() {} },
  });
  return { ...roles, calls };
}

const limited = seconds => new Response(null, { status: 429, headers: { 'Retry-After': String(seconds) } });

test('concurrent member reads share one bounded retry and never cache the result', async () => {
  const { fetchMemberRolesViaBot: read, calls } = setup([
    limited(0.25), Response.json({ roles: ['member'] }), new Response(null, { status: 404 }),
  ]);
  assert.deepEqual(await Promise.all([read('1'), read('1')]), [['member'], ['member']]);
  assert.deepEqual(calls, [100, 350]);
  assert.deepEqual(await read('1'), []);
});

test('long or repeated limits pause the guild and never elevate non-admins', async () => {
  for (const responses of [[limited(12)], [limited(0.1), limited(0.2)]]) {
    const expected = responses.length;
    const { fetchMemberRolesViaBot: read, isAdminNow, calls } = setup(responses);
    assert.equal(await read('1'), null);
    assert.equal(await read('2'), null);
    assert.equal(await isAdminNow({ isAdmin: false, discordId: '2' }), false);
    assert.equal(calls.length, expected);
  }
});
