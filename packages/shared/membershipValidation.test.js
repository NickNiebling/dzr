const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCommonJs } = require('../../apps/bot/services/test-support/verification');
const { offer: options, compile } = require('./test-support/membership');
const settingsReader = compile('api/membership/membershipSettings');
const validator = compile('api/membership/validateMembershipPayment');
const { manualPaymentBlocker } = loadCommonJs(compile('lib/membershipSubscription'), {
  '@/app/api/membership/coverage': {},
  '@/app/api/membership/syncPaidMembership': {},
  '@/packages/shared/recurringError': {},
  '@/app/utils/firebaseAdminConfig': {},
  '@/app/api/membership/vippsClient': {},
});
const routes = {
  join: compile('api/onboarding/payment/create/route'),
  renewal: compile('api/membership/vipps-checkout/route'),
  subscription: compile('api/membership/subscription/route'),
};
const year = 2026;
const both = [year, year + 1];
const next = [year + 1];
const coverage = compile('api/membership/coverage');
const adminSettings = compile('api/admin/membership/settings/route');
const publicSettings = compile('api/membership/settings/route');
const amount = loadCommonJs(compile('lib/membershipAmount'), {});

function fixture(route, now = '2026-12-01') {
  const membership = {
    minAmountDkk: 20, maxAmountDkk: 200,
    defaultAmountDkk: 90,
    // Legacy values must never override the calendar.
    paymentOptions: [{ id: 'legacy', coversYears: [2024] }],
  };
  const writes = [];
  const charges = [];
  const payments = [];
  const sub = {};
  const userId = 'member';
  const seeds = [];
  const adminDb = {
    runTransaction: async run => run({
      get: ref => ref.get(),
      set: (ref, data, options) => {
        assert.deepEqual(options, { merge: true });
        seeds.push(data);
        Object.assign(membership, data.membership);
      },
    }),
    collection(name) {
      const filters = [];
      return {
        doc(id) {
          return {
            get: async () => ({ exists: true, data: () => name === 'system_settings' ? { membership } : sub }),
            update: async patch => writes.push(patch),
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
    'next/server': { NextResponse: { json: (body, { status = 200 } = {}) => ({ body, status }) } },
    'next-auth/jwt': { getToken: async () => ({ discordId: userId }) },
    '@/app/api/onboarding/_lib/session': {
      getOnboardingSessionFromRequest: async () => ({
        sessionId: 'session', session: { discordId: userId, steps: { discordLinked: true } },
      }),
    },
    '@/app/utils/firebaseAdminConfig': { adminDb },
    '@/app/lib/sharedSecret': { vippsCallbackToken: () => 'test' },
    '@/packages/shared/recurringError': { reportRecurringError: () => {} },
    '@/app/lib/membershipOffer': { ...options, membershipDate: () => options.membershipDate(new Date(now)) },
    '@/app/lib/membershipAmount': amount,
    '@/app/lib/sharedConstants': { COLLECTIONS: { systemSettings: 'system_settings' } },
    '@/app/api/admin/_lib/auth': { requireAdmin: async () => ({}) },
    '@/app/lib/membershipSubscription': {
      SUBSCRIPTIONS: 'membership_subscriptions',
      manualPaymentBlocker,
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
  deps['@/app/api/membership/membershipSettings'] = loadCommonJs(settingsReader, deps);
  deps['./coverage'] = loadCommonJs(coverage, deps);
  deps['@/app/api/membership/validateMembershipPayment'] = loadCommonJs(validator, deps);
  deps['@/app/api/membership/subscriptionActions'] = loadCommonJs(compile('api/membership/subscriptionActions'), deps);
  const { POST } = loadCommonJs(routes[route], deps, { console: { log() {} }, process: { env: {} } });
  const start = (expectedYears, overrides = {}) => POST({
    url: 'https://test.invalid',
    json: async () => ({ fullName: 'Test Member', amountDkk: 20, expectedYears, ...overrides }),
  });
  return { start, charges, writes, membership, payments, sub, deps, seeds };
}

for (const route of Object.keys(routes)) {
  test(route + ' rejects invalid requests before opening a payment', async () => {
    const { start, writes, charges, membership, payments } = fixture(route);
    for (const amountDkk of [undefined, null, 0, -1, 19.99, 20.001, 201, NaN, Infinity, '20', [20]]) {
      assert.equal((await start(both, { amountDkk })).status, 400);
    }
    assert.equal((await start(undefined)).status, 409);
    assert.equal((await start(both, { fullName: '  ' })).status, 400);
    assert.equal((await start([])).status, 409);
    payments.push({ userId: 'other', status: 'succeeded', coversYears: [year] },
      { userId: 'member', status: 'failed', coversYears: [year] });
    assert.equal((await start(next, { coveredYears: [year], userId: 'other' })).status, 409);
    payments.push({ userId: 'member', status: 'succeeded', coveredThroughYear: year, paymentProvider: 'manual' });
    assert.equal((await start(both)).status, 409);
    delete membership.minAmountDkk;
    assert.equal((await start(next)).status, 503);
    assert.deepEqual(charges, []);
    assert.deepEqual(writes, []);
  });

  test(route + ' rejects stale coverage at the UTC cutoff and New Year before contacting Vipps', async () => {
    for (const [now, stale, current] of [
      ['2026-10-01T00:00:00Z', [year], both],
      ['2027-01-01T00:00:00Z', both, next],
    ]) {
      const { start, charges, writes } = fixture(route, now);
      const preview = { expectedRenewalYear: 2028 };
      assert.equal((await start(stale, preview)).status, 409);
      assert.deepEqual(charges, []);
      assert.deepEqual(writes, []);
      assert.equal((await start(current, preview)).status, 200);
      assert.equal(charges.length, 1);
    }
  });

  test(route + ' uses calendar years and amount limits for signup and renewal', async () => {
    for (const id of route === 'subscription' ? ['both'] : ['both', 'next']) {
      const { start, payments, charges, writes } = fixture(route);
      if (id === 'next') payments.push({ userId: 'member', status: 'succeeded', coversYears: [year] });
      const expected = id === 'next' ? [year + 1] : [year, year + 1];
      const result = await start(expected, { coversYears: [1999], expectedRenewalYear: 2028, amountDkk: id === 'next' ? 200 : 20 });
      assert.equal(result.status, 200);
      assert.equal(charges.length, 1);
      assert.deepEqual(route === 'subscription' ? charges[0].initialYears : writes[0].coversYears, expected);
    }
  });
}

test('only a currently covered subscriber may skip the initial payment', async () => {
  const { payments, start, charges } = fixture('subscription');
  payments.push({ userId: 'member', status: 'succeeded', coversYears: [year + 1] });
  assert.equal((await start([])).status, 409);
  payments.push({ userId: 'member', status: 'succeeded', coversYears: [year] });
  assert.equal((await start([], { expectedRenewalYear: 2027 })).status, 409);
  assert.equal((await start([], { expectedRenewalYear: 2028 })).status, 200);
  assert.deepEqual(charges[0].initialYears, []);
  assert.equal(charges[0].coveredThroughYear, year + 1);
});

test('both checkout routes respect an existing or pending subscription', async () => {
  for (const route of ['join', 'renewal']) {
    const { start, sub, charges } = fixture(route);
    for (const status of ['active', 'pending', 'stopped']) {
      Object.assign(sub, { status, stopRequested: status === 'stopped' });
      assert.equal((await start(both)).status, 409);
    }
    assert.deepEqual(charges, []);
  }
});

test('checkout rejects a stale quote after a cutoff change, with no writes or Vipps requests', async () => {
  const { start, membership, charges, writes } = fixture('join', '2026-09-15');
  assert.equal((await start(both)).status, 409);
  membership.renewalDate = '09-15';
  assert.equal((await start([year])).status, 409);
  assert.deepEqual(charges, []);
  assert.deepEqual(writes, []);
  assert.equal((await start(both)).status, 200);
  assert.deepEqual(writes[0].coversYears, both);
  assert.equal(writes[0].coveredThroughYear, year + 1);
  assert.equal(charges[0].transaction.amount.value, 2000);
});

test('before the cutoff a covered member can subscribe without paying but cannot buy next year', async () => {
  for (const route of Object.keys(routes)) {
    const { payments, start, charges } = fixture(route, '2026-09-30');
    payments.push({ userId: 'member', status: 'succeeded', coversYears: [year] });
    assert.equal((await start(next)).status, 409);
    assert.equal((await start([], { expectedRenewalYear: 2027 })).status, route === 'subscription' ? 200 : 409);
    assert.equal(charges.length, route === 'subscription' ? 1 : 0);
  }
});

test('admin validates and persists only a recurring date, public settings derive bot coverage', async () => {
  const { deps, membership, writes, seeds } = fixture('join', '2026-09-15');
  const admin = loadCommonJs(adminSettings, deps);
  const settings = loadCommonJs(publicSettings, deps);
  assert.equal((await admin.GET({})).body.renewalDate, '10-01');
  assert.deepEqual((await settings.GET()).body.paymentOptions[0].coversYears, [year]);
  assert.deepEqual(seeds, [{ membership: { renewalDate: '10-01' } }]);
  const save = renewalDate => admin.POST({ json: async () => ({ ...membership, renewalDate }) });
  assert.equal((await save('02-29')).status, 400);
  assert.equal(writes.length, 0);
  assert.equal((await save('09-15')).status, 200);
  assert.equal(writes[0]['membership.renewalDate'], '09-15');
  assert.equal('membership.paymentOptions' in writes[0], false);
  membership.renewalDate = writes[0]['membership.renewalDate'];
  assert.deepEqual((await settings.GET()).body.paymentOptions[0].coversYears, both);
});

test('initialization respects a concurrent admin change and never resets an existing date', async () => {
  const { membership, deps, seeds } = fixture('join');
  const db = deps['@/app/utils/firebaseAdminConfig'].adminDb;
  const original = db.runTransaction;
  db.runTransaction = run => {
    membership.renewalDate = '12-01';
    return original(run);
  };
  const read = deps['@/app/api/membership/membershipSettings'].readMembershipSettings;
  assert.equal((await read()).renewalDate, '12-01');
  assert.equal((await read()).renewalDate, '12-01');
  assert.deepEqual(seeds, []);
});

test('early renewal is optional for covered members starting automatic payment after the cutoff', async () => {
  const { payments, start, charges, writes } = fixture('subscription', '2026-10-01');
  payments.push({ userId: 'member', status: 'succeeded', coversYears: [2026] });
  assert.equal((await start(next, { expectedRenewalYear: 2028 })).status, 409);
  assert.equal((await start([], { amountDkk: 0, expectedRenewalYear: 2027 })).status, 400);
  assert.equal((await start([], { amountDkk: 85, expectedRenewalYear: 2027 })).status, 200);
  assert.deepEqual(charges[0].initialYears, []);
  assert.equal(charges[0].amountDkk, 85);
  assert.deepEqual(writes, []);
});

test('admin reconciliation grants roles only for this year and skips concurrent membership changes', async () => {
  const year = new Date().getUTCFullYear();
  const updates = {};
  const roles = [];
  const doc = (id, fields) => ({ id, data: () => fields, updateTime: 'original' });
  const members = {
    select: () => ({ get: async () => ({ docs: [doc('future', {}), doc('changed', {})] }) }),
    doc: id => ({
      create: async data => { updates[id] = data; },
      update: async (data, guard) => {
        assert.equal(guard.lastUpdateTime, 'original');
        if (id === 'changed') throw new Error('Membership changed');
        updates[id] = data;
      },
    }),
  };
  const collections = {
    memberships: members,
    systemSettings: { doc: () => ({ get: async () => doc('global', { membership: { clubMemberRoleId: 'club' } }) }) },
    payments: { where: () => ({ select: () => ({ get: async () => ({ docs: [
      doc('1', { userId: 'future', coversYears: [year + 1] }),
      doc('2', { userId: 'paid', coveredThroughYear: year + 1 }),
      doc('3', { userId: 'paid', coversYears: [year] }),
    ] }) }) }) },
  };
  const { POST } = loadCommonJs(compile('api/admin/membership/reconcile/route'), {
    'next/server': { NextResponse: Response },
    '@/app/api/admin/_lib/auth': { requireAdmin: async () => ({}) },
    '@/app/api/admin/_lib/discord': { botHeaders: () => ({}), guildId: () => 'guild' },
    '@/app/lib/sharedConstants': { COLLECTIONS: { memberships: 'memberships', payments: 'payments', systemSettings: 'systemSettings' } },
    '@/app/lib/membershipOffer': options,
    '@/app/utils/firebaseAdminConfig': { adminDb: { collection: name => collections[name] } },
  }, { fetch: async (url, init) => { roles.push([url.split('/').at(-3), init.method]); return { ok: true, status: 204 }; } });
  assert.equal((await (await POST({})).json()).errors, 1);
  assert.deepEqual(roles, [['future', 'DELETE'], ['paid', 'PUT']]);
  assert.equal(updates.future.currentStatus, 'community');
  assert.deepEqual(updates.paid.coveredYears, [year, year + 1]);
  assert.equal(updates.paid.coveredThroughYear, year + 1);
});

test('join requires explicit consent and the displayed renewal year for a subscription', async () => {
  const { start, charges, writes } = fixture('join');
  assert.equal((await start(both, { autoRenew: true, expectedRenewalYear: 2027 })).status, 409);
  assert.equal(charges.length, 0);
  assert.equal((await start(both, { autoRenew: true, expectedRenewalYear: 2028, userId: 'other' })).status, 200);
  assert.deepEqual(charges[0].initialYears, both);
  assert.equal(charges[0].userId, 'member');
  assert.equal(charges[0].onboarding.sessionId, 'session');
  assert.equal(writes.length, 0);
  assert.equal((await start(both, { autoRenew: false })).status, 200);
  assert.equal(charges[1].type, 'PAYMENT');
});
