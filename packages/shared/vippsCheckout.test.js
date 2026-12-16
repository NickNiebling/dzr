const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require('typescript');
const { loadCommonJs, createVerificationFixture } = require('../../apps/bot/services/test-support/verification');

// Run production handlers and the real Vipps client against isolated Firestore and HTTP fixtures.
const compiled = new Map();
function compile(file) {
  if (!compiled.has(file)) {
    const source = readFileSync(resolve(__dirname, '../../app/api', file + '.ts'), 'utf8');
    compiled.set(file, ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    }).outputText);
  }
  return compiled.get(file);
}

const reference = 'dzr-test-12345';
const path = 'payments/checkout_' + reference;
const amount = { value: 10000, currency: 'DKK' };
const authorized = { reference, sessionState: 'PaymentSuccessful', paymentDetails: { amount, state: 'AUTHORIZED' } };
const captured = { ...authorized, paymentDetails: { ...authorized.paymentDetails, aggregate: { capturedAmount: amount } } };

function fixture({ onboarding = false } = {}) {
  const { db, state, quietConsole } = createVerificationFixture();
  const { docs, userId } = state;
  const env = {
    VIPPS_CALLBACK_TOKEN: 'test-secret', VIPPS_CLIENT_ID: 'test', VIPPS_CLIENT_SECRET: 'test',
    VIPPS_SUBSCRIPTION_KEY: 'test', VIPPS_MERCHANT_SERIAL_NUMBER: 'test',
  };
  docs.set(path, {
    paymentProvider: 'vipps-checkout', userId, checkout: { reference }, status: 'initiated',
    amountDkk: 100, currency: 'DKK', coversYears: [2026], coveredThroughYear: 2026,
    ...(onboarding && { onboardingSessionId: 'session' }),
  });
  docs.set('onboarding_sessions/session', { discordId: userId, steps: { discordLinked: true } });
  const calls = [];
  const replies = [];
  const globals = {
    process: { env }, console: quietConsole,
    fetch: async (url, init) => {
      if (url.endsWith('/accessToken/get')) return Response.json({ access_token: 'test', expires_in: 600 });
      calls.push({ url, ...init });
      const reply = replies.shift();
      if (!reply) throw new Error('Unexpected Vipps request');
      if (reply instanceof Error) throw reply;
      return Response.json(reply);
    },
  };
  const load = (file, deps) => loadCommonJs(compile(file), deps, globals);
  const crypto = require('node:crypto');
  const client = load('membership/vippsClient', { 'node:crypto': crypto });
  const verify = load('membership/verifyCheckout', { './vippsClient': client });
  const callback = load('membership/checkoutCallback', { 'node:crypto': crypto });
  const deps = {
    '@/app/api/membership/vippsClient': client,
    '@/app/lib/membershipPaymentOptions': load('../lib/membershipPaymentOptions', {}),
    'next/server': { NextResponse: Response },
    'next-auth/jwt': { getToken: async () => ({ discordId: userId }) },
    '@/app/utils/firebaseAdminConfig': { adminDb: db },
    '@/app/lib/ensureCoachProfile': { ensureDefaultCoachProfile: async () => {} },
    '@/app/utils/discordRoleSync': {
      syncClubMemberRole: async () => state.roleCalls.push('club'),
      syncMemberRoleOnLogin: async () => state.roleCalls.push('member'),
    },
    '@/app/api/onboarding/_lib/session': {
      getOnboardingSessionFromRequest: async () => ({ sessionId: 'session', session: docs.get('onboarding_sessions/session') }),
      updateOnboardingSession: (id, patch) => db.collection('onboarding_sessions').doc(id).set(patch, { merge: true }),
    },
    '../verifyCheckout': verify, '@/app/api/membership/verifyCheckout': verify,
    '../../checkoutCallback': callback, '@/app/api/membership/checkoutCallback': callback,
  };
  deps['../processRenewal'] = load('membership/vipps-checkout/processRenewal', deps);
  deps['@/app/api/onboarding/_lib/payment'] = load('onboarding/_lib/payment', deps);
  const create = load(onboarding ? 'onboarding/payment/create/route' : 'membership/vipps-checkout/route', deps).POST;
  const post = load(onboarding ? 'onboarding/payment/callback/route' : 'membership/vipps-checkout/callback/route', deps).POST;
  const get = load('membership/vipps-checkout/confirm/route', deps).GET;
  const notify = (authorization = 'Bearer test-secret') => post(new Request('https://example.org', {
    method: 'POST', headers: { authorization }, body: JSON.stringify({ reference, sessionState: 'PaymentSuccessful' }),
  }));
  const confirm = () => get(new Request('https://example.org/?reference=' + reference));
  function unchanged() {
    assert.equal(docs.get(path)?.status, 'initiated');
    assert.equal(docs.has('memberships/' + userId), false);
    assert.deepEqual(state.roleCalls, []);
    assert.equal(docs.get('onboarding_sessions/session').steps.paymentSucceeded, undefined);
  }
  return { create, env, docs, userId, calls, replies, notify, confirm, unchanged, state };
}

for (const onboarding of [false, true]) {
  const flow = onboarding ? 'onboarding' : 'renewal';
  test(flow + ' requires a configured secret and trusted HTTPS destination before creating an order', async () => {
    const f = fixture({ onboarding });
    const create = () => f.create(new Request('https://example.org', {
      method: 'POST', body: JSON.stringify({ amountDkk: 100, fullName: 'Test', selectedOptionId: 'current' }),
    }));
    const count = f.docs.size;
    assert.equal((await create()).status, 503);
    f.env.NEXTAUTH_URL = 'https://club.example';
    f.env.VIPPS_CALLBACK_TOKEN = '';
    assert.equal((await create()).status, 503);
    assert.equal(f.calls.length, 0);
    assert.equal(f.docs.size, count);
    f.env.VIPPS_CALLBACK_TOKEN = 'configured-secret';
    f.replies.push({ token: 'test', checkoutFrontendUrl: 'https://checkout.example' });
    assert.equal((await create()).status, 200);
    const { merchantInfo } = JSON.parse(f.calls[0].body);
    assert.equal(merchantInfo.callbackAuthorizationToken, 'configured-secret');
    assert.equal(new URL(merchantInfo.callbackUrl).origin, 'https://club.example');
  });

  test(flow + ' ignores invalid or unconfigured callback credentials before any I/O', async () => {
    const f = fixture({ onboarding });
    f.state.beforeRead = () => assert.fail('Unexpected Firestore read');
    for (const [secret, header] of [['test-secret', 'wrong-token'], ['', ''], ['dzr-callback-token', 'dzr-callback-token']]) {
      f.env.VIPPS_CALLBACK_TOKEN = secret;
      assert.equal((await f.notify(header)).status, 200);
    }
    assert.equal(f.calls.length, 0);
    f.unchanged();
  });

  test(flow + ' cannot use callback success when Vipps is unavailable', async () => {
    const f = fixture({ onboarding });
    f.replies.push(new Error('timeout'));
    assert.equal((await f.notify()).status, 503);
    f.unchanged();
  });

  test(flow + ' accepts full payment verified by Vipps', async () => {
    const f = fixture({ onboarding });
    f.replies.push(captured);
    assert.equal((await f.notify('test-secret')).status, 200);
    assert.equal(f.docs.get(path).status, 'succeeded');
    assert.equal(f.docs.get('memberships/' + f.userId).currentStatus, 'club');
    assert.equal(f.calls.length, 1);
    assert.ok(f.state.roleCalls.includes('club'));
  });
}

test('renewal requires an existing order and checks ownership before Vipps or writes', async () => {
  const f = fixture();
  f.docs.get(path).userId = 'different';
  assert.equal((await f.confirm()).status, 403);
  f.unchanged();
  f.docs.delete(path);
  assert.equal((await f.confirm()).status, 404);
  await f.notify();
  assert.equal(f.docs.has(path), false);
  assert.equal(f.calls.length, 0);
});

test('callback success never overrides uncertain, partial, mismatched or refunded payments', async () => {
  for (const session of [
    {}, authorized, { ...captured, reference: 'other' }, { ...captured, reference: undefined },
    { ...captured, sessionState: 'SessionExpired' }, { ...authorized, paymentDetails: { amount, state: 'CAPTURED' } },
    { ...captured, paymentDetails: { ...captured.paymentDetails, state: 'TERMINATED' } },
    ...[{ amount: { ...amount, currency: 'EUR' } }, { amount: { ...amount, value: 5000 } },
      { aggregate: { capturedAmount: { ...amount, value: 1 } } },
      { aggregate: { capturedAmount: { ...amount, currency: 'EUR' } } },
      { aggregate: { capturedAmount: amount, refundedAmount: amount } },
    ].map(fields => ({ ...captured, paymentDetails: { ...captured.paymentDetails, ...fields } })),
  ]) {
    const f = fixture();
    f.replies.push(session);
    assert.equal((await f.notify()).status, 200);
    assert.equal(f.calls.length, 1);
    f.unchanged();
  }
});

test('confirmation rechecks attempted capture and reuses the same idempotency key after timeout', async () => {
  const f = fixture();
  f.replies.push(authorized, new Error('timeout'));
  assert.equal((await f.confirm()).status, 500);
  f.unchanged();
  f.replies.push(authorized, {}, authorized);
  assert.equal((await (await f.confirm()).json()).status, 'pending');
  f.unchanged();
  f.replies.push(authorized, {}, captured);
  assert.equal((await (await f.confirm()).json()).status, 'succeeded');
  const posts = f.calls.filter(call => call.method === 'POST');
  assert.equal(posts.length, 3);
  assert.ok(posts[0].headers['Idempotency-Key']);
  assert.equal(new Set(posts.map(call => call.headers['Idempotency-Key'])).size, 1);
  assert.deepEqual(JSON.parse(posts[0].body).modificationAmount, amount);
});

test('onboarding cannot award membership after capture failure or a change of Discord identity', async () => {
  const f = fixture({ onboarding: true });
  f.replies.push(authorized, new Error('timeout'));
  assert.equal((await f.notify()).status, 503);
  f.unchanged();
  f.docs.get('onboarding_sessions/session').discordId = 'different';
  assert.equal((await f.notify()).status, 200);
  assert.equal(f.calls.length, 2);
  f.unchanged();
});

test('expired or inconsistent orders cannot trigger a capture on confirmation', async () => {
  for (const session of [
    { ...authorized, sessionState: 'SessionExpired' },
    { ...authorized, reference: 'other' },
    { ...authorized, paymentDetails: { state: 'AUTHORIZED', amount: { value: 1, currency: 'DKK' } } },
    { ...authorized, paymentDetails: { ...authorized.paymentDetails, aggregate: { capturedAmount: { ...amount, value: 1 } } } },
  ]) {
    const f = fixture();
    f.replies.push(session);
    await f.confirm();
    assert.deepEqual(f.calls.map(call => call.method), ['GET']);
    f.unchanged();
  }
});
