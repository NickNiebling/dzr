const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { loadCommonJs } = require('../../apps/bot/services/test-support/verification');

function compile(file) {
  return ts.transpileModule(readFileSync(path.resolve(__dirname, '../../app', file + '.ts'), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const options = loadCommonJs(compile('lib/membershipPaymentOptions'), {});
const validator = compile('api/membership/validateMembershipPayment');
const routes = {
  join: compile('api/onboarding/payment/create/route'),
  renewal: compile('api/membership/vipps-checkout/route'),
  subscription: compile('api/membership/subscription/route'),
};
const year = options.membershipYear();

function fixture(route) {
  const membership = {
    minAmountDkk: 20, maxAmountDkk: 200,
    paymentOptions: [
      { id: 'next', coversYears: [year + 1] },
      { id: 'both', coversYears: [year, year + 1] },
    ],
  };
  const writes = [];
  const charges = [];
  const payments = [];
  const sub = {};
  const userId = 'member';
  const adminDb = {
    collection(name) {
      const filters = [];
      return {
        doc(id) {
          return {
            get: async () => ({ data: () => name === 'system_settings' ? { membership } : sub }),
            set: async data => writes.push({ name, id, ...data }),
          };
        },
        where(key, op, value) {
          assert.equal(op, '==');
          filters.push(p => p[key] === value);
          return this;
        },
        select() { return this; },
        get: async () => ({ docs: payments.filter(p => filters.every(f => f(p))).map(p => ({ data: () => p })) }),
      };
    },
  };
  const deps = {
    'next/server': { NextResponse: { json: (body, { status }) => ({ body, status }) } },
    'next-auth/jwt': { getToken: async () => ({ discordId: userId }) },
    '@/app/api/onboarding/_lib/session': {
      getOnboardingSessionFromRequest: async () => ({
        sessionId: 'session', session: { discordId: userId, steps: { discordLinked: true } },
      }),
    },
    '@/app/utils/firebaseAdminConfig': { adminDb },
    '@/app/lib/sharedSecret': { vippsCallbackToken: () => 'test' },
    '@/packages/shared/recurringError': { reportRecurringError: () => {} },
    '@/app/lib/membershipPaymentOptions': options,
    '@/app/lib/membershipSubscription': {
      SUBSCRIPTIONS: 'membership_subscriptions',
      replaceBlocker: async () => null,
      createSubscription: async input => { charges.push(input); return { url: 'https://test.invalid' }; },
    },
    '@/app/api/membership/vippsClient': {
      vippsCreateCheckoutSession: async input => {
        charges.push(input);
        return { checkoutFrontendUrl: 'https://test.invalid', token: 'test' };
      },
    },
  };
  deps['@/app/api/membership/validateMembershipPayment'] = loadCommonJs(validator, deps);
  const { POST } = loadCommonJs(routes[route], deps, { console: { log() {} }, process: { env: {} } });
  const start = (selectedOptionId, overrides = {}) => POST({
    url: 'https://test.invalid',
    json: async () => ({ fullName: 'Test Member', amountDkk: 20, selectedOptionId, ...overrides }),
  });
  return { start, charges, writes, membership, payments, sub };
}

for (const route of Object.keys(routes)) {
  test(route + ' rejects invalid requests before opening a payment', async () => {
    const { start, writes, charges, membership, payments } = fixture(route);
    for (const amountDkk of [undefined, null, 0, -1, 19.99, 20.001, 201, NaN, Infinity, '20', [20]]) {
      assert.equal((await start('both', { amountDkk })).status, 400);
    }
    assert.equal((await start('unknown')).status, 400);
    assert.equal((await start('both', { fullName: '  ' })).status, 400);
    assert.equal((await start('')).status, 400);
    payments.push({ userId: 'other', status: 'succeeded', coversYears: [year] },
      { userId: 'member', status: 'failed', coversYears: [year] });
    assert.equal((await start('next', { coveredYears: [year], userId: 'other' })).status, 400);
    payments.push({ userId: 'member', status: 'succeeded', coveredThroughYear: year, paymentProvider: 'manual' });
    assert.equal((await start('both')).status, 409);
    delete membership.minAmountDkk;
    assert.equal((await start('next')).status, 503);
    assert.deepEqual(charges, []);
    assert.deepEqual(writes, []);
  });

  test(route + ' uses saved years and amount limits for signup and renewal', async () => {
    for (const id of ['both', 'next']) {
      const { start, payments, charges, writes } = fixture(route);
      if (id === 'next') payments.push({ userId: 'member', status: 'succeeded', coversYears: [year] });
      const expected = id === 'next' ? [year + 1] : [year, year + 1];
      const result = await start(id, { coversYears: [1999], amountDkk: id === 'next' ? 200 : 20 });
      assert.equal(result.status, 200);
      assert.equal(charges.length, 1);
      assert.deepEqual(route === 'subscription' ? charges[0].initialYears : writes[0].coversYears, expected);
    }
  });
}

test('only a currently covered subscriber may skip the initial payment', async () => {
  const { payments, start, charges } = fixture('subscription');
  payments.push({ userId: 'member', status: 'succeeded', coversYears: [year + 1] });
  assert.equal((await start('')).status, 400);
  payments.push({ userId: 'member', status: 'succeeded', coversYears: [year] });
  assert.equal((await start('')).status, 200);
  assert.deepEqual(charges[0].initialYears, []);
  assert.equal(charges[0].coveredThroughYear, year + 1);
});

test('both checkout routes respect an existing or pending subscription', async () => {
  for (const route of ['join', 'renewal']) {
    const { start, sub, charges } = fixture(route);
    for (const status of ['active', 'pending', 'stopped']) {
      Object.assign(sub, { status, stopRequested: status === 'stopped' });
      assert.equal((await start('both')).status, 409);
    }
    assert.deepEqual(charges, []);
  }
});
