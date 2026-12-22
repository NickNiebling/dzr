const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCommonJs } = require('../../apps/bot/services/test-support/verification');
const { compile } = require('./test-support/membership');

function setup(responses) {
  let now = 100;
  const calls = [];
  const events = [];
  const roles = loadCommonJs(compile('lib/discordMemberRoles'), {
    '@sentry/nextjs': { captureMessage: (message, options) => events.push({ message, ...options }) },
    '@/app/lib/sharedConstants': { ADMIN_ROLE_ID: 'admin', DISCORD_GUILD_ID_DEFAULT: 'guild' },
  }, {
    process: { env: { DISCORD_BOT_TOKEN: 'test' } },
    Date: { now: () => now },
    setTimeout: (resolve, ms) => { now += ms; resolve(); },
    fetch: async () => { calls.push(now); return responses.shift(); },
    console: { error: message => events.push({ level: 'error', message }) },
  });
  return { ...roles, calls, events, advance: ms => { now += ms; } };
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

test('honours fractional Discord JSON retry_after when the header is absent', async () => {
  const { fetchMemberRolesViaBot: read, calls, events } = setup([
    Response.json({ retry_after: 1.25, message: 'private-body' }, { status: 429 }),
    Response.json({ roles: ['member'] }),
  ]);
  assert.deepEqual(await read('1'), ['member']);
  assert.deepEqual(calls, [100, 1350]);
  assert.deepEqual(events.map(e => e.level), ['warning', 'info']);
  assert.equal(events[1].tags.outcome, 'answered');
  assert.equal(events[0].tags.lookup, 'login');
  assert.equal(events[0].extra.retryAfterMs, 1250);
  assert.doesNotMatch(JSON.stringify(events), /private-body|Bot test/);
});

test('exhausting a bucket prevents a second request before reset', async () => {
  const { fetchMemberRolesViaBot: read, calls } = setup([
    Response.json({ roles: [] }, { headers: {
      'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset-After': '1.2',
    } }),
    Response.json({ roles: ['member'] }),
  ]);
  assert.deepEqual(await read('1'), []);
  assert.deepEqual(await read('2'), ['member']);
  assert.deepEqual(calls, [100, 1300]);
});

test('rate limiting cannot restore a revoked admin role after the cache expires', async () => {
  const { isAdminNow, advance, events } = setup([Response.json({ roles: [] }), limited(20)]);
  const token = { isAdmin: true, discordId: 'private-id' };
  assert.equal(await isAdminNow(token), false);
  advance(301000);
  assert.equal(await isAdminNow(token), false);
  assert.equal(events[0].level, 'warning');
  assert.equal(events[0].tags.lookup, 'admin');
  assert.equal(events[0].extra.action, 'defer');
  assert.doesNotMatch(JSON.stringify(events), /private-id/);
});

test('bot credential failures remain actionable without logging the response', async () => {
  const { fetchMemberRolesViaBot: read, events } = setup([new Response('private', { status: 401 })]);
  assert.equal(await read('1'), null);
  assert.deepEqual(events, [{ level: 'error', message: '[auth] bot member lookup failed status=401' }]);
});

test('malformed Discord responses report an error without the body', async () => {
  const { fetchMemberRolesViaBot: read, events } = setup([new Response('private')]);
  assert.equal(await read('1'), null);
  assert.deepEqual(events, [{ message: 'Discord member lookup failed', level: 'error', extra: { kind: 'invalid-json' } }]);
});
