const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCommonJs } = require('../../apps/bot/services/test-support/verification');
const { membershipModules, compile, offer } = require('./test-support/membership');
const source = compile('lib/membershipSubscription');

function fakeDb() {
  const docs = new Map();
  let transaction = Promise.resolve();
  const snap = (key) => {
    const data = docs.get(key);
    return { id: key.split('/')[1], exists: !!data, data: () => data, updateTime: data };
  };
  return {
    docs,
    runTransaction(run) {
      transaction = transaction.then(() => run({
        get: ref => ref.get(),
        set: (ref, data) => ref.set(data),
        update: (ref, data) => ref.update(data),
      }));
      return transaction;
    },
    collection: (name) => ({
      doc: (id) => ({
        get: async () => snap(`${name}/${id}`),
        set: async (data, options) => {
          const key = `${name}/${id}`;
          docs.set(key, options?.merge ? { ...docs.get(key), ...data } : data);
        },
        update: async (data, guard) => {
          const key = `${name}/${id}`;
          if (guard && guard.lastUpdateTime !== docs.get(key)) throw Object.assign(new Error('Document changed'), { code: 9 });
          const next = { ...docs.get(key), ...data };
          docs.set(key, next);
          return { writeTime: next };
        },
      }),
      where: (field, op, values) => ({
        get: async () => ({
          docs: [...docs.keys()].filter(key => key.startsWith(`${name}/`) && values.includes(docs.get(key)[field])).map(snap),
        }),
      }),
    }),
  };
}

function setup({ agreement = 'ACTIVE', charges = [], failCapture = false } = {}) {
  const db = fakeDb();
  const vipps = { agreement, charges, captures: [], created: [], failures: [], roleSyncs: [], drafts: 0, old: new Map() };
  const mod = loadCommonJs(source, {
    '@/packages/shared/recurringError': { reportRecurringError: (...args) => vipps.failures.push(args[0]) },
    '@/app/utils/firebaseAdminConfig': { adminDb: db },
    ...membershipModules(db, db.docs, {
      syncClubMemberRole: async args => { vipps.roleSyncs.push(args); return { status: 'ok' }; },
    }),
    '@/app/api/membership/vippsClient': {
      vippsGetAgreement: async id => {
        if (vipps.onLookup) await vipps.onLookup(id);
        return { status: vipps.old.get(id) ?? vipps.agreement, vippsConfirmationUrl: vipps.confirmationUrl };
      },
      vippsListCharges: async () => vipps.charges,
      vippsCaptureCharge: async (agreementId, chargeId, amount) => {
        vipps.captures.push([chargeId, amount]);
        if (failCapture) throw new Error('private');
      },
      vippsCreateCharge: async (agreementId, charge) => {
        // Like Vipps, a repeated idempotency key replays the first answer.
        const key = `${agreementId}-${charge.year}-${charge.attempt || 0}`;
        if (vipps.keys?.has(key)) return { chargeId: vipps.keys.get(key) };
        vipps.created.push(charge);
        // Vipps gives every new charge a new id, also when it charges a failed year again.
        let chargeId = `chr_${charge.year}`;
        for (let n = 1; vipps.charges.some(c => c.id === chargeId) || vipps.issued?.has(chargeId); n++) chargeId = `chr_${charge.year}_${n}`;
        (vipps.issued ||= new Set()).add(chargeId);
        (vipps.keys ||= new Map()).set(key, chargeId);
        return { chargeId };
      },
      vippsCreateAgreement: async input => {
        vipps.request = input;
        const agreementId = 'agr_' + ++vipps.drafts;
        return { agreementId, vippsConfirmationUrl: 'https://vipps.test/confirm/' + agreementId, chargeId: input.initialCharge ? 'chr_initial' : undefined };
      },
      vippsStopAgreement: async id => {
        if (vipps.old.get(id) === 'ACTIVE') return vipps.old.set(id, 'STOPPED');
        if (vipps.agreement !== 'ACTIVE') throw new Error('Cannot modify an agreement which is not active.');
        vipps.agreement = 'STOPPED';
      },
    },
  }, {});
  return { db, vipps, mod };
}

async function subscribe(mod, overrides = {}) {
  return mod.createSubscription({
    userId: 'u1', fullName: 'Rider One', userEmail: '', amountDkk: 50, coveredThroughYear: null,
    initialYears: [2027], initialLabel: '2027', siteUrl: 'https://site.test',
    ...overrides,
  });
}

const at = (iso) => new Date(iso);

test('member API: a prepaid member can resume, stop and immediately sign up again at 200 DKK', async () => {
  const { db, mod, vipps } = setup({ agreement: 'PENDING' });
  db.docs.set('payments/paid', { userId: 'u1', status: 'succeeded', coversYears: [2026, 2027] });
  const deps = {
    '@/app/utils/firebaseAdminConfig': { adminDb: db },
    '@/app/lib/membershipSubscription': mod,
    '@/app/lib/membershipOffer': { ...offer, membershipDate: () => '2026-12-20' },
    '@/app/api/membership/membershipSettings': {
      readMembershipSettings: async () => ({ minAmountDkk: 20, maxAmountDkk: 200, renewalDate: '10-01' }),
    },
    './coverage': membershipModules(db, db.docs, {})['@/app/api/membership/coverage'],
  };
  const routeDeps = {
    ...deps,
    'next/server': { NextResponse: Response },
    'next-auth/jwt': { getToken: async ({ req }) => req.token },
    '@/packages/shared/recurringError': { reportRecurringError: assert.fail },
    '@/app/api/membership/validateMembershipPayment': loadCommonJs(compile('api/membership/validateMembershipPayment'), deps),
  };
  routeDeps['@/app/api/membership/startSubscription'] = loadCommonJs(compile('api/membership/startSubscription'), routeDeps);
  const route = loadCommonJs(compile('api/membership/subscription/route'), routeDeps);
  const req = {
    token: { discordId: 'u1' },
    json: async () => ({ fullName: 'Rider One', amountDkk: 200, expectedYears: [], expectedRenewalYear: 2028 }),
  };
  const { url } = await (await route.POST(req)).json();
  assert.ok(url);
  assert.equal(vipps.request.initialCharge, undefined);
  assert.equal((await route.GET({})).status, 401);
  assert.equal((await (await route.GET({ token: { discordId: 'other' } })).json()).subscription, null);
  const back = await route.GET(req);
  assert.match(back.headers.get('Cache-Control'), /no-store/);
  assert.equal((await back.json()).subscription.confirmationUrl, url);
  assert.equal((await route.POST(req)).status, 409);
  assert.equal(vipps.drafts, 1);
  assert.equal((await route.DELETE(req)).status, 200);
  const retry = await route.POST(req);
  assert.equal(retry.status, 200);
  assert.notEqual((await retry.json()).url, url);
  assert.equal(vipps.drafts, 2);
});

test('Back resumes the same approval, and no link is exposed after activation or in admin rows', async () => {
  const { db, vipps, mod } = setup({ agreement: 'PENDING' });
  const { url } = await subscribe(mod);
  const pending = await mod.syncSubscription('u1');
  assert.equal(mod.describeSubscription(pending).confirmationUrl, url);
  assert.equal(mod.subscriptionAdminRow(pending).confirmationUrl, undefined);
  assert.equal(vipps.drafts, 1);
  assert.match(await mod.replaceBlocker('u1'), /afventer/);

  // An older document may have no saved URL. Recover it from the provider when available.
  delete db.docs.get('membership_subscriptions/u1').confirmationUrl;
  vipps.confirmationUrl = 'javascript:alert(1)';
  assert.equal(mod.describeSubscription(await mod.syncSubscription('u1')).confirmationUrl, null);
  vipps.confirmationUrl = 'https://vipps.test/new-link';
  assert.equal(mod.describeSubscription(await mod.syncSubscription('u1')).confirmationUrl, vipps.confirmationUrl);

  vipps.agreement = 'ACTIVE';
  const active = await mod.syncSubscription('u1', at('2026-12-19'));
  assert.equal(mod.describeSubscription(active).confirmationUrl, null);
  assert.equal(active.confirmationUrl, null);
  assert.match(await mod.replaceBlocker('u1', at('2026-12-19')), /aktivt/);
});

for (const initialYears of [[], [2027]]) {
  test('stop and immediately retry ' + (initialYears.length ? 'with' : 'without') + ' an initial charge', async () => {
    const { db, vipps, mod } = setup({ agreement: 'PENDING' });
    const terms = { initialYears, coveredThroughYear: initialYears.length ? null : 2027, amountDkk: 200 };
    const first = await subscribe(mod, terms);
    await mod.stopSubscription('u1');
    assert.equal(mod.describeSubscription(db.docs.get('membership_subscriptions/u1')).confirmationUrl, null);
    assert.equal(await mod.replaceBlocker('u1'), null);
    const retry = await subscribe(mod, { ...terms, amountDkk: 85 });
    assert.ok(retry.url && retry.url !== first.url);
    assert.equal(vipps.request.amountOre, 8500);

    vipps.old.set('agr_1', 'PENDING');
    const pending = await mod.syncSubscription('u1');
    assert.equal(mod.describeSubscription(pending).confirmationUrl, retry.url);
    assert.deepEqual(pending.supersededAgreementIds, ['agr_1']);

    vipps.old.set('agr_1', 'ACTIVE');
    vipps.charges = [{ id: 'old_reservation', status: 'RESERVED', amount: 20000, type: 'INITIAL' }];
    await mod.syncAllSubscriptions();
    assert.equal(vipps.old.get('agr_1'), 'STOPPED');
    assert.deepEqual(vipps.captures, []);
    assert.deepEqual(vipps.created, []);
    assert.equal(db.docs.has('payments/recurring_old_reservation'), false);
    const saved = db.docs.get('membership_subscriptions/u1');
    assert.equal(saved.agreementId, 'agr_2');
    assert.equal(saved.status, 'pending');
    assert.deepEqual(saved.supersededAgreementIds, []);
    assert.deepEqual(saved.charges, pending.charges);
  });
}

test('old drafts survive repeated retries, a failed lookup and expiry of the newest draft', async () => {
  const { db, vipps, mod } = setup({ agreement: 'PENDING' });
  await subscribe(mod);
  for (const id of ['agr_1', 'agr_2']) {
    await mod.stopSubscription('u1');
    assert.equal(await mod.replaceBlocker('u1'), null);
    vipps.old.set(id, 'PENDING');
    await subscribe(mod);
  }
  vipps.agreement = 'EXPIRED';
  vipps.old.set('agr_1', 'EXPIRED');
  vipps.onLookup = id => { if (id === 'agr_2') throw new Error('Offline'); };
  assert.equal(mod.describeSubscription(await mod.syncSubscription('u1')), null);
  assert.deepEqual(db.docs.get('membership_subscriptions/u1').supersededAgreementIds, ['agr_2']);
  vipps.onLookup = null;
  vipps.old.set('agr_2', 'ACTIVE');
  assert.equal((await mod.syncAllSubscriptions()).synced, 1);
  assert.equal(vipps.old.get('agr_2'), 'STOPPED');
  assert.equal((await mod.syncAllSubscriptions()).synced, 0);
});

test('a late sync cannot save a stopped draft over a new signup or capture its reservation', async () => {
  const { db, vipps, mod } = setup({ agreement: 'PENDING' });
  await subscribe(mod);
  await mod.stopSubscription('u1');
  vipps.onLookup = async () => {
    vipps.onLookup = null;
    await subscribe(mod);
    vipps.old.set('agr_1', 'ACTIVE');
    vipps.charges = [{ id: 'chr_initial', status: 'RESERVED', amount: 5000 }];
  };
  assert.match(await mod.replaceBlocker('u1'), /ændret/);
  assert.equal(db.docs.get('membership_subscriptions/u1').agreementId, 'agr_2');
  assert.deepEqual(vipps.captures, []);
});

test('two tabs starting after stop get one approval link and both unused drafts stay tracked', async () => {
  const { db, mod } = setup({ agreement: 'PENDING' });
  await subscribe(mod);
  await mod.stopSubscription('u1');
  const [first, second] = await Promise.all([subscribe(mod), subscribe(mod)]);
  assert.equal(first.url, 'https://vipps.test/confirm/agr_2');
  assert.match(second.error, /afventer/);
  const saved = db.docs.get('membership_subscriptions/u1');
  assert.equal(saved.confirmationUrl, first.url);
  assert.deepEqual(saved.supersededAgreementIds, ['agr_1', 'agr_3']);
});

test('an actual unsettled charge still blocks a new subscription', async () => {
  const { db, mod } = setup({ agreement: 'PENDING' });
  await subscribe(mod);
  await mod.stopSubscription('u1');
  db.docs.get('membership_subscriptions/u1').charges.another = { status: 'PENDING', years: [2028] };
  assert.match(await mod.replaceBlocker('u1'), /ikke er afsluttet/);
  delete db.docs.get('membership_subscriptions/u1').charges.another;
  db.docs.get('membership_subscriptions/u1').charges.chr_initial.status = 'PROCESSING';
  assert.match(await mod.replaceBlocker('u1'), /ikke er afsluttet/);
});

test('charges are created from early December, due 1 January, and late runs still charge', () => {
  const { mod } = setup();
  assert.equal(mod.chargePlan(2028, at('2027-11-30T12:00:00Z')), null);
  assert.deepEqual(mod.chargePlan(2028, at('2027-12-01T12:00:00Z')), { due: '2028-01-01' });
  assert.deepEqual(mod.chargePlan(2028, at('2028-01-05T12:00:00Z')), { due: '2028-01-06' });
  assert.equal(mod.nextChargeYear({ coveredThroughYear: 2027, charges: {} }), 2028);
  assert.equal(mod.nextChargeYear({ coveredThroughYear: null, charges: { a: { years: [2026, 2027] } } }), 2028);
});

test('an approved subscription captures the reserved first payment and grants membership once', async () => {
  const { db, vipps, mod } = setup({ charges: [{ id: 'chr_initial', status: 'RESERVED', amount: 5000, due: '2026-12-19' }] });
  await subscribe(mod);
  const events = [];
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'), events);

  assert.deepEqual(vipps.captures, [['chr_initial', 5000]]);
  const payment = db.docs.get('payments/recurring_chr_initial');
  assert.equal(payment.status, 'succeeded');
  assert.deepEqual(payment.coversYears, [2027]);
  assert.equal(payment.amountDkk, 50);
  assert.equal(db.docs.get('memberships/u1').coveredThroughYear, 2027);
  assert.deepEqual(events.map(e => e.kind), ['activated', 'paid']);
  // Already in December: the 2028 charge is not due for creation until next December.
  assert.equal(vipps.created.length, 0);

  vipps.charges = [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }];
  const again = [];
  await mod.syncSubscription('u1', at('2026-12-19T12:30:00Z'), again);
  assert.equal(vipps.captures.length, 1);
  assert.equal(vipps.roleSyncs.length, 1);
  assert.deepEqual(again, []);
});

test('the next yearly charge is created once, then granted when Vipps takes it', async () => {
  const { db, vipps, mod } = setup({ charges: [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }] });
  await subscribe(mod);
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'));

  const events = [];
  await mod.syncSubscription('u1', at('2027-12-01T04:00:00Z'), events);
  await mod.syncSubscription('u1', at('2027-12-01T04:30:00Z'), events);
  assert.deepEqual(vipps.created, [{ amountOre: 5000, description: 'DZR Membership 2028', due: '2028-01-01', year: 2028, attempt: 0 }]);
  assert.deepEqual(events.map(e => e.kind), ['chargeCreated']);

  vipps.charges.push({ id: 'chr_2028', status: 'CHARGED', amount: 5000, due: '2028-01-01' });
  await mod.syncSubscription('u1', at('2028-01-01T05:00:00Z'));
  assert.deepEqual(db.docs.get('payments/recurring_chr_2028').coversYears, [2028]);
  assert.equal(db.docs.get('memberships/u1').coveredThroughYear, 2028);
  assert.deepEqual(db.docs.get('memberships/u1').coveredYears, [2027, 2028]);
});

test('a failed capture still grants membership, and a failed charge is reported once', async () => {
  const { db, vipps, mod } = setup({ failCapture: true, charges: [{ id: 'chr_initial', status: 'RESERVED', amount: 5000 }] });
  await subscribe(mod);
  const events = [];
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'), events);
  assert.equal(db.docs.get('payments/recurring_chr_initial').status, 'succeeded');
  assert.deepEqual(events.map(e => e.kind), ['activated', 'captureFailed', 'paid']);
  assert.deepEqual(vipps.failures, ['vipps.recurringCapture']);

  vipps.charges = [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }, { id: 'chr_2028', status: 'FAILED', amount: 5000, due: '2028-01-01' }];
  const failed = [];
  await mod.syncSubscription('u1', at('2028-01-16T12:00:00Z'), failed);
  await mod.syncSubscription('u1', at('2028-01-16T12:30:00Z'), failed);
  // Reported once, and the year is charged again.
  assert.deepEqual(failed.map(e => e.kind), ['chargeFailed', 'chargeCreated']);
  assert.equal(db.docs.has('payments/recurring_chr_2028'), false);
});

test('stopping keeps paid coverage and the job skips settled stopped subscriptions', async () => {
  const { db, vipps, mod } = setup({ charges: [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }] });
  await subscribe(mod);
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'));
  await mod.stopSubscription('u1');
  assert.equal(db.docs.get('membership_subscriptions/u1').status, 'stopped');
  assert.equal(db.docs.get('memberships/u1').coveredThroughYear, 2027);
  assert.deepEqual(await mod.syncAllSubscriptions(at('2027-12-02T00:00:00Z')), { synced: 0, failed: 0, remaining: 0, events: [] });
  assert.equal(vipps.created.length, 0);
  assert.equal(mod.describeSubscription(db.docs.get('membership_subscriptions/u1')).nextChargeDate, null);
});

test('a first payment without a returned charge id still covers the chosen year, not the signup year', async () => {
  const { db, vipps, mod } = setup({ charges: [{ id: 'chr_other', type: 'INITIAL', status: 'CHARGED', amount: 5000, due: '2026-12-19' }] });
  await subscribe(mod);
  const doc = db.docs.get('membership_subscriptions/u1');
  doc.charges = {};
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'));
  assert.deepEqual(db.docs.get('payments/recurring_chr_other').coversYears, [2027]);
});

test('a subscription stopped before approval stays stopped, and is stopped in Vipps if approved later', async () => {
  const { db, vipps, mod } = setup({ agreement: 'PENDING' });
  await subscribe(mod);
  await mod.stopSubscription('u1');
  assert.equal(db.docs.get('membership_subscriptions/u1').status, 'stopped');

  await mod.syncAllSubscriptions(at('2026-12-19T12:30:00Z'));
  assert.equal(db.docs.get('membership_subscriptions/u1').status, 'stopped');

  vipps.agreement = 'ACTIVE';
  vipps.charges = [{ id: 'chr_initial', status: 'RESERVED', amount: 5000 }];
  const events = [];
  await mod.syncAllSubscriptions(at('2026-12-19T13:00:00Z')).then(r => events.push(...r.events));
  assert.equal(vipps.agreement, 'STOPPED');
  const doc = db.docs.get('membership_subscriptions/u1');
  assert.equal(doc.status, 'stopped');
  assert.equal(doc.stopRequested, false);
  // A first payment taken during approval still counts.
  assert.equal(db.docs.get('payments/recurring_chr_initial').status, 'succeeded');
  assert.equal(vipps.created.length, 0);
  assert.deepEqual((await mod.syncAllSubscriptions(at('2026-12-19T13:30:00Z'))).synced, 0);
});

test('a failed yearly charge is created again instead of skipping to the next year', async () => {
  const { vipps, mod } = setup({ charges: [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }] });
  await subscribe(mod);
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'));
  await mod.syncSubscription('u1', at('2027-12-01T04:00:00Z'));
  vipps.charges.push({ id: 'chr_2028', status: 'FAILED', amount: 5000, due: '2028-01-01' });
  await mod.syncSubscription('u1', at('2028-01-16T12:00:00Z'));
  assert.equal(vipps.created.length, 2);
  assert.equal(vipps.created[1].year, 2028);
  assert.equal(vipps.created[1].due, '2028-01-17');
});

test('years paid outside the subscription are not charged again', async () => {
  const { db, vipps, mod } = setup({ charges: [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }] });
  await subscribe(mod);
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'));
  db.docs.set('memberships/u1', { coveredThroughYear: 2028 });
  await mod.syncSubscription('u1', at('2027-12-01T04:00:00Z'));
  assert.equal(vipps.created.length, 0);
  await mod.syncSubscription('u1', at('2028-12-01T04:00:00Z'));
  assert.deepEqual(vipps.created.map(c => c.year), [2029]);
});

test('stopping an agreement already stopped in Vipps just records it', async () => {
  const { db, vipps, mod } = setup({ charges: [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }] });
  await subscribe(mod);
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'));
  vipps.agreement = 'STOPPED';
  await mod.stopSubscription('u1');
  assert.equal(db.docs.get('membership_subscriptions/u1').status, 'stopped');
});

test('a new subscription waits until the old agreement is settled', async () => {
  const { vipps, mod } = setup({ agreement: 'PENDING' });
  await subscribe(mod);
  assert.match(await mod.replaceBlocker('u1', at('2026-12-19T13:00:00Z')), /afventer/);
  vipps.agreement = 'ACTIVE';
  vipps.charges = [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }];
  assert.match(await mod.replaceBlocker('u1', at('2026-12-19T13:30:00Z')), /aktivt/);
  vipps.agreement = 'STOPPED';
  assert.equal(await mod.replaceBlocker('u1', at('2026-12-19T14:00:00Z')), null);
  const fresh = setup({ agreement: 'EXPIRED' });
  await subscribe(fresh.mod);
  assert.equal(await fresh.mod.replaceBlocker('u1', at('2026-12-19T14:00:00Z')), null);
});

test('a charge Vipps drops when the agreement stops is settled as cancelled', async () => {
  const { db, vipps, mod } = setup({ charges: [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }] });
  await subscribe(mod);
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'));
  await mod.syncSubscription('u1', at('2027-12-01T04:00:00Z'));
  await mod.stopSubscription('u1');
  await mod.syncAllSubscriptions(at('2027-12-10T12:00:00Z'));
  assert.equal(db.docs.get('membership_subscriptions/u1').charges.chr_2028.status, 'CANCELLED');
  assert.equal((await mod.syncAllSubscriptions(at('2027-12-10T12:30:00Z'))).synced, 0);
  assert.equal(mod.subscriptionAdminRow(db.docs.get('membership_subscriptions/u1')).chargeCreatedFor, null);
});

test('a run out of time leaves the rest to the next run, least recently synced first', async () => {
  const { mod } = setup({ charges: [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }] });
  await subscribe(mod);
  const result = await mod.syncAllSubscriptions(at('2026-12-19T12:00:00Z'), -1);
  assert.deepEqual({ synced: result.synced, remaining: result.remaining }, { synced: 0, remaining: 1 });
});

test('a failed year is retried with a new charge, reported once, and not looped', async () => {
  const { db, vipps, mod } = setup({ charges: [{ id: 'chr_initial', status: 'CHARGED', amount: 5000 }] });
  await subscribe(mod);
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'));
  await mod.syncSubscription('u1', at('2027-12-01T04:00:00Z'));
  vipps.charges.push({ id: 'chr_2028', status: 'FAILED', amount: 5000, due: '2028-01-01' });
  const events = [];
  for (const time of ['2028-01-16T12:00:00Z', '2028-01-16T12:30:00Z', '2028-01-16T13:00:00Z']) {
    await mod.syncSubscription('u1', at(time), events);
  }
  assert.deepEqual(events.map(e => e.kind), ['chargeFailed', 'chargeCreated']);
  assert.deepEqual(vipps.created.map(c => [c.year, c.attempt]), [[2028, 0], [2028, 1]]);
  const charges = db.docs.get('membership_subscriptions/u1').charges;
  assert.equal(charges.chr_2028.status, 'FAILED');
  assert.equal(charges.chr_2028_1.status, 'PENDING');
});

test('a covered member authorizes the annual amount without an initial or zero payment', async () => {
  const { db, vipps, mod } = setup();
  await mod.createSubscription({
    userId: 'u1', fullName: 'Rider One', userEmail: '', amountDkk: 85, coveredThroughYear: 2027,
    initialYears: [], initialLabel: '', siteUrl: 'https://site.test',
  });
  assert.equal(vipps.request.initialCharge, undefined);
  assert.equal(vipps.request.amountOre, 8500);
  await mod.syncSubscription('u1', at('2026-12-19T12:00:00Z'));
  assert.deepEqual(vipps.created, []);
  const sub = await mod.syncSubscription('u1', at('2027-12-19T12:00:00Z'));
  assert.equal(vipps.created.length, 1);
  assert.equal(vipps.created[0].amountOre, 8500);
  assert.equal(vipps.created[0].year, 2028);
  assert.equal(mod.describeSubscription(sub).nextChargeDate, '2028-01-01');
  assert.equal(mod.describeSubscription(sub).nextChargeYear, 2028);
  assert.equal([...db.docs.keys()].some(key => key.startsWith('payments/')), false);
});

test('join return requires a matching session and a paid first charge', async () => {
  const { db, mod, vipps } = setup();
  const onboarding = { sessionId: 'join', attribution: { utm_source: 'club' } };
  await subscribe(mod, { onboarding });
  assert.equal(vipps.request.merchantRedirectUrl, 'https://site.test/join/payment?checkoutReference=subscription');
  let sessionId = 'other';
  const completed = [];
  const { GET } = loadCommonJs(compile('api/onboarding/payment/confirm/route'), {
    'next/server': { NextResponse: Response },
    '@/packages/shared/recurringError': { reportRecurringError: assert.fail },
    '@/app/lib/membershipSubscription': mod,
    '@/app/api/onboarding/_lib/session': {
      getOnboardingSessionFromRequest: async () => ({ sessionId, session: { discordId: 'u1', steps: { discordLinked: true } } }),
    },
    '@/app/api/onboarding/_lib/payment': {
      completeOnboardingPayment: async (...args) => { completed.push(args); return { status: 'succeeded' }; },
    },
  });
  const confirm = () => GET({ url: 'https://site.test/api/onboarding/payment/confirm?reference=subscription' });
  assert.equal((await confirm()).status, 403);
  sessionId = 'join';
  assert.equal((await (await confirm()).json()).status, 'pending');
  assert.equal(completed.length, 0);
  vipps.charges.push({ id: 'chr_initial', type: 'INITIAL', status: 'CHARGED', amount: 5000 });
  assert.equal((await (await confirm()).json()).status, 'succeeded');
  assert.deepEqual(completed[0].slice(0, 3), ['join', 'recurring_chr_initial', 'u1']);
  assert.deepEqual(db.docs.get('payments/recurring_chr_initial').attribution, onboarding.attribution);
});
