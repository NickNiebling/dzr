const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCommonJs } = require('../../apps/bot/services/test-support/verification');
const { compile } = require('./test-support/membership');

test('subscription reads distinguish a stored result from a failed fallback without leaking details', async () => {
  const logs = [];
  let offline = false;
  const get = async () => {
    if (offline) throw Object.assign(new Error('private storage path'), { code: 14 });
    return { data: () => ({ status: 'ACTIVE' }) };
  };
  const deps = {
    'next/server': { NextResponse: Response },
    'next-auth/jwt': { getToken: async () => ({ discordId: 'private-id' }) },
    '@/app/utils/firebaseAdminConfig': { adminDb: { collection: () => ({ doc: () => ({ get }) }) } },
    '@/app/api/membership/validateMembershipPayment': {},
    '@/packages/shared/recurringError': { reportRecurringError: (...args) => logs.push(args) },
    '@/app/lib/membershipSubscription': {
      syncSubscription: async () => { throw Object.assign(new Error('private payment'), { status: 502 }); },
      describeSubscription: sub => sub,
    },
  };
  deps['@/app/api/membership/subscriptionActions'] = loadCommonJs(compile('api/membership/subscriptionActions'), deps);
  const { GET } = loadCommonJs(compile('api/membership/subscription/route'), deps);
  const result = await GET({});
  assert.equal((await result.json()).subscription.status, 'ACTIVE');
  assert.match(result.headers.get('Cache-Control'), /no-store/);
  offline = true;
  const failed = await GET({});
  assert.equal(failed.status, 503);
  assert.match(logs[0][1], /sync failed type=Error status=502/);
  assert.match(logs.at(-1)[1], /storage failed .*grpc=14/);
  assert.doesNotMatch(JSON.stringify(logs) + await failed.text(), /private/);
});
