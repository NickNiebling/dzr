const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCommonJs } = require('../../apps/bot/services/test-support/verification');
const { compile } = require('./test-support/membership');

function setup(readRoles, paid = false) {
  return loadCommonJs(compile('api/auth/[...nextauth]/route'), {
    '@/app/utils/firebaseAdminConfig': { adminDb: {} },
    '@/packages/shared/coach/membership': { isPaidClubMember: async () => paid },
    'next-auth': { default: options => options },
    'next-auth/providers/discord': { default: options => options },
    '@sentry/nextjs': { captureMessage() {} },
    '@/app/lib/sharedConstants': { COLLECTIONS: {}, ADMIN_ROLE_ID: 'admin', VERIFIED_MEMBER_ROLE_ID: 'member' },
    '@/app/lib/discordMemberRoles': { fetchMemberRolesViaBot: readRoles },
  }, {
    process: { env: {} },
    fetch: async () => Response.json({ roles: [] }),
  }).GET.callbacks;
}

const login = id => ({ account: { access_token: 'test' }, profile: { id } });

test('overlapping logins consume their own decision once and fresh accounts recheck roles', async () => {
  const calls = [];
  const auth = setup(async id => {
    calls.push(id);
    return id === '1' ? ['member', 'admin'] : ['member'];
  });
  const a = login('1'), b = login('2');
  assert.deepEqual(await Promise.all([auth.signIn(a), auth.signIn(b)]), [true, true]);
  assert.equal((await auth.jwt({ ...b, token: {} })).isAdmin, false);
  assert.equal((await auth.jwt({ ...a, token: {} })).isAdmin, true);
  assert.deepEqual(calls, ['1', '2']);
  await auth.jwt({ ...a, token: {} });
  await auth.signIn(login('1'));
  assert.deepEqual(calls, ['1', '2', '1', '1']);
});

test('an unavailable bot lookup offers retry only when paid access cannot confirm membership', async () => {
  const unavailable = async () => null;
  assert.equal(await setup(unavailable).signIn(login('1')), '/login?error=DiscordUnavailable');
  const paid = setup(unavailable, true);
  const input = login('2');
  assert.equal(await paid.signIn(input), true);
  const token = await paid.jwt({ ...input, token: {} });
  assert.equal(token.membershipActive, true);
  assert.equal(token.isAdmin, false);
});

test('confirmed non-members and members without a qualifying role still get AccessDenied', async () => {
  for (const roles of [[], ['other']]) {
    assert.equal(await setup(async () => roles).signIn(login('1')), false);
  }
});
