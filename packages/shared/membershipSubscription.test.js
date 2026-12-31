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
        return { agreementId, vippsConfirmationUrl: vipps.draftUrl ?? 'https://vipps.test/confirm/' + agreementId, chargeId: input.initialCharge ? 'chr_initial' : undefined };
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
  routeDeps['@/app/api/membership/subscriptionActions'] = loadCommonJs(compile('api/membership/subscriptionActions'), routeDeps);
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

async function joinFixture(options) {
  const { db, mod, vipps } = setup(options);
  const year = new Date().getUTCFullYear();
  const onboarding = { sessionId: 'join', attribution: { utm_source: 'club' } };
  const { url } = await subscribe(mod, { onboarding, initialYears: [year, year + 1] });
  assert.equal(vipps.request.merchantRedirectUrl, 'https://site.test/join/payment?subscription=return');
  const rider = { sessionId: 'join', session: { discordId: 'u1', steps: { discordLinked: true } } };
  const deps = {
    'next/server': { NextResponse: Response },
    '@/app/utils/firebaseAdminConfig': { adminDb: db },
    '@/packages/shared/recurringError': { reportRecurringError: assert.fail },
    '@/app/lib/membershipSubscription': mod,
    '@/app/api/membership/validateMembershipPayment': {},
    '@/app/api/onboarding/_lib/session': {
      getOnboardingSessionFromRequest: async req => req.rider,
      updateOnboardingSession: async (id, patch) => {
        assert.equal(id, rider.sessionId);
        Object.assign(rider.session, patch);
      },
    },
    '@/app/api/membership/vippsClient': {},
    '@/app/utils/discordRoleSync': { syncMemberRoleOnLogin: async () => ({ status: 'ok' }) },
    ...membershipModules(db, db.docs, {}),
  };
  db.docs.set('onboarding_sessions/join', rider.session);
  deps['@/app/api/onboarding/_lib/payment'] = loadCommonJs(compile('api/onboarding/_lib/payment'), deps);
  deps['@/app/api/membership/subscriptionActions'] = loadCommonJs(compile('api/membership/subscriptionActions'), deps);
  const route = loadCommonJs(compile('api/onboarding/subscription/route'), deps);
  const read = async () => (await route.GET({ rider })).json();
  return { db, mod, vipps, rider, route, read, url, year, deps };
}

test('join reads and stops only the linked Discord identity, including on Back without a query', async () => {
  const { route, rider, read, url, vipps, mod } = await joinFixture({ agreement: 'PENDING' });
  for (const action of [route.GET, route.DELETE]) {
    assert.equal((await action({})).status, 401);
    assert.equal((await action({ rider: { session: { discordId: 'u1', steps: {} } } })).status, 401);
  }
  const other = { rider: { session: { discordId: 'other', steps: { discordLinked: true } } }, userId: 'u1' };
  assert.equal((await (await route.GET(other)).json()).subscription, null);
  await route.DELETE(other);
  const back = await route.GET({ rider });
  assert.match(back.headers.get('Cache-Control'), /no-store/);
  const view = await back.json();
  assert.equal(view.subscription.confirmationUrl, url);
  assert.doesNotMatch(JSON.stringify(view), /sessionId|userEmail|agreementId|utm_source/);
  assert.equal((await route.DELETE({ rider })).status, 200);
  const stopped = await read();
  assert.equal(stopped.subscription.stopRequested, true);
  assert.equal(stopped.subscription.confirmationUrl, null);
  assert.equal(mod.manualPaymentBlocker(await mod.syncSubscription('u1')), 'settling');
  vipps.agreement = 'EXPIRED';
  assert.equal((await read()).subscription, null);
  assert.equal(mod.manualPaymentBlocker(await mod.syncSubscription('u1')), null);
});

test('join sync without a redirect completes once, only after the matching first charge is paid', async () => {
  const { db, vipps, rider, read, year } = await joinFixture();
  const active = await read();
  assert.equal(active.subscription.initialPayment, 'pending');
  assert.equal(active.completed, false);
  assert.equal(active.subscription.confirmationUrl, null);
  vipps.charges.push({ id: 'chr_initial', type: 'INITIAL', status: 'CHARGED', amount: 5000 });
  rider.sessionId = 'new-session';
  assert.equal((await read()).completed, false);
  assert.equal(rider.session.steps.paymentSucceeded, undefined);
  rider.sessionId = 'join';
  const synced = await read();
  assert.equal(synced.completed, true);
  assert.equal(synced.subscription.nextChargeYear, year + 2);
  assert.equal(rider.session.paymentReference, 'recurring_chr_initial');
  assert.equal(rider.session.steps.paymentSucceeded, true);
  assert.equal((await read()).completed, false);
  const payment = db.docs.get('payments/recurring_chr_initial');
  assert.deepEqual(payment.attribution, { utm_source: 'club' });
  assert.deepEqual(payment.coversYears, [year, year + 1]);
  assert.equal(payment.memberRoleSync.status, 'ok');
});

test('joiners can stop after a failed first payment without an extra scheduled debit', async () => {
  const { vipps, rider, route, read, mod } = await joinFixture({
    charges: [{ id: 'chr_initial', type: 'INITIAL', status: 'FAILED', amount: 5000 }],
  });
  const result = await read();
  assert.equal(result.subscription.initialPayment, 'failed');
  assert.equal(result.completed, false);
  assert.equal(result.subscription.nextChargeDate, null);
  assert.deepEqual(vipps.created, []);
  assert.equal((await route.DELETE({ rider })).status, 200);
  assert.equal((await read()).subscription.status, 'stopped');
  assert.equal(mod.manualPaymentBlocker(await mod.syncSubscription('u1')), null);
  assert.equal(await mod.replaceBlocker('u1'), null);
});

test('missing initial id and delayed charge list never schedule a second payment', async () => {
  const { db, mod, vipps, read } = await joinFixture();
  const sub = db.docs.get('membership_subscriptions/u1');
  sub.initialChargeId = null;
  sub.charges = {};
  assert.equal((await read()).subscription.initialPayment, 'pending');
  assert.deepEqual(vipps.created, []);
  vipps.charges.push({ id: 'late', type: 'INITIAL', status: 'CHARGED', amount: 5000 });
  assert.equal((await read()).completed, true);
  assert.equal(db.docs.get('payments/recurring_late').onboardingFlow, true);
  assert.equal(mod.manualPaymentBlocker(await mod.syncSubscription('u1')), 'subscribed');
});

test('both gift routes reject competing subscriptions inside redemption without consuming the code', async () => {
  const { db, rider, deps } = await joinFixture({ agreement: 'PENDING' });
  const collection = db.collection;
  const gift = { ref: { id: 'gift' }, data: () => ({ status: 'paid' }) };
  db.collection = name => name === 'gift_memberships' ? {
    where: () => ({ limit: () => ({ get: async () => ({ docs: [gift] }) }) }),
  } : collection(name);
  deps['@/app/lib/giftCode'] = { normalizeGiftCode: s => s };
  deps['@/app/lib/membershipOffer'] = offer;
  deps['next-auth/jwt'] = { getToken: async () => ({ discordId: 'u1' }) };
  deps['@/app/lib/giftMembership'] = loadCommonJs(compile('lib/giftMembership'), deps);
  for (const flow of ['membership', 'onboarding']) {
    const { POST } = loadCommonJs(compile('api/' + flow + '/gift/redeem/route'), deps);
    for (const status of ['active', 'pending', 'stopped']) {
      db.docs.set('membership_subscriptions/u1', { status, stopRequested: status === 'stopped' });
      const res = await POST({ rider, json: async () => ({ code: 'DZR-AAAA-BBBB' }) });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).status, status === 'stopped' ? 'settling' : 'subscribed');
    }
  }
  assert.equal([...db.docs.keys()].some(key => key.startsWith('payments/')), false);
});

test('a gift winning the race leaves only a cleanup record and late approval is never charged', async () => {
  const { db, mod, vipps } = setup({ agreement: 'PENDING' });
  db.docs.set('payments/gift', { userId: 'u1', status: 'succeeded', coversYears: [2027] });
  const result = await subscribe(mod, { onboarding: { sessionId: 'join', attribution: {} } });
  assert.match(result.error, /Dækningen er ændret/);
  assert.equal(result.url, undefined);
  const stub = db.docs.get('membership_subscriptions/u1');
  assert.equal(stub.status, 'expired');
  assert.deepEqual(stub.supersededAgreementIds, ['agr_1']);
  assert.equal(stub.confirmationUrl, undefined);
  assert.equal(mod.describeSubscription(stub), null);
  assert.equal(mod.manualPaymentBlocker(stub), null);
  assert.equal(await mod.replaceBlocker('u1'), null);
  vipps.old.set('agr_1', 'ACTIVE');
  vipps.charges = [{ id: 'chr_initial', type: 'INITIAL', status: 'RESERVED', amount: 5000 }];
  assert.equal((await mod.syncAllSubscriptions()).synced, 1);
  assert.equal(vipps.old.get('agr_1'), 'STOPPED');
  assert.deepEqual(vipps.captures, []);
  assert.deepEqual(vipps.created, []);
  assert.equal(db.docs.has('payments/recurring_chr_initial'), false);
  assert.deepEqual(db.docs.get('membership_subscriptions/u1').supersededAgreementIds, []);
  assert.equal((await mod.syncAllSubscriptions()).synced, 0);
});

test('coverage conflicts preserve an existing agreement and carry all unused IDs into a retry', async () => {
  const { db, mod, vipps } = setup({ agreement: 'PENDING' });
  await subscribe(mod);
  await mod.stopSubscription('u1');
  const previous = db.docs.get('membership_subscriptions/u1');
  db.docs.set('payments/checkout', { userId: 'u1', status: 'succeeded', coversYears: [2027] });
  for (let i = 0; i < 2; i++) assert.match((await subscribe(mod)).error, /Dækningen er ændret/);
  assert.deepEqual(db.docs.get('membership_subscriptions/u1'), {
    ...previous, supersededAgreementIds: ['agr_2', 'agr_3'],
  });
  const retry = await subscribe(mod, { initialYears: [], coveredThroughYear: 2027 });
  assert.equal(retry.url, 'https://vipps.test/confirm/agr_4');
  vipps.old.set('agr_2', 'ACTIVE');
  vipps.old.set('agr_3', 'EXPIRED');
  const current = await mod.syncSubscription('u1');
  assert.equal(vipps.old.get('agr_2'), 'STOPPED');
  assert.deepEqual(current.supersededAgreementIds, ['agr_1']);
  assert.equal(current.confirmationUrl, retry.url);
});

test('an agreement with an unusable approval URL is tracked without offering the link', async () => {
  const { db, mod, vipps } = setup({ agreement: 'PENDING' });
  vipps.draftUrl = 'http://vipps.test/insecure';
  await assert.rejects(subscribe(mod), /approval URL/);
  const saved = db.docs.get('membership_subscriptions/u1');
  assert.deepEqual(saved.supersededAgreementIds, ['agr_1']);
  assert.equal(mod.describeSubscription(saved), null);
});

test('failure to save a draft tracks its ID unless the write actually committed', async () => {
  for (const committed of [false, true]) {
    const { db, mod } = setup({ agreement: 'PENDING' });
    const run = db.runTransaction;
    db.runTransaction = async callback => {
      db.runTransaction = run;
      if (committed) await run(callback);
      throw new Error('unavailable');
    };
    await assert.rejects(subscribe(mod), /unavailable/);
    const saved = db.docs.get('membership_subscriptions/u1');
    assert.deepEqual(saved.supersededAgreementIds, committed ? [] : ['agr_1']);
    assert.equal(saved.status, committed ? 'pending' : 'expired');
  }
});

test('a stale stop button cannot stop a newer agreement', async () => {
  const { route, rider, vipps, read } = await joinFixture({ agreement: 'ACTIVE' });
  const headers = new Headers({ 'X-Subscription-Created-At': '2020-12-01T00:00:00.000Z' });
  assert.equal((await route.DELETE({ rider, headers })).status, 409);
  assert.equal(vipps.agreement, 'ACTIVE');
  headers.set('X-Subscription-Created-At', (await read()).subscription.createdAt);
  assert.equal((await route.DELETE({ rider, headers })).status, 200);
  assert.equal(vipps.agreement, 'STOPPED');
});

test('a cancelled payment stays blocked until a processing debit actually settles', async () => {
  const { mod, vipps, rider, route, read } = await joinFixture({
    charges: [{ id: 'chr_initial', type: 'INITIAL', status: 'PROCESSING' }],
  });
  await read();
  await route.DELETE({ rider });
  assert.equal((await read()).subscription.unsettled, true);
  assert.equal(mod.manualPaymentBlocker(await mod.syncSubscription('u1')), 'settling');
  vipps.charges[0].status = 'CANCELLED';
  assert.equal((await read()).subscription.unsettled, false);
  assert.equal(mod.manualPaymentBlocker(await mod.syncSubscription('u1')), null);
});

const report = require('../../app/lib/difReport.ts');
const { reportingMembers } = loadCommonJs(compile('api/admin/_lib/membershipHistory'), {
  '@/app/lib/difReport': report,
  '@/app/lib/membershipSubscription': setup().mod,
  '@/app/lib/sharedConstants': {},
  '@/app/utils/firebaseAdminConfig': {},
});

function adminReport(payments, subscriptions, now = at('2026-12-15')) {
  const members = reportingMembers({ payments, memberships: [] }, subscriptions, now);
  return { members, totals: report.yearlyTotals(payments, members, now) };
}

test('admin reports separate payment dates, subscription coverage and active agreements', () => {
  const paid = 'paid', recurring = 'subscription_paid', expected = 'subscription_expected';
  for (const [current, next, status, counts] of [
    [paid, undefined, null, [0, 0]],
    [paid, expected, 'active', [1, 1]],
    [paid, paid, 'active', [1, 1]],
    [recurring, expected, 'active', [1, 1]],
    [recurring, recurring, 'active', [1, 1]],
    [recurring, recurring, 'stopped', [1, 1]],
    [paid, paid, 'stopped', [0, 0]],
    [recurring, undefined, 'stopped', [1, 0]],
  ]) {
    const coversYears = next === current ? [2026, 2027] : [2026];
    const payment = {
      id: 'p', userId: 'u', status: 'succeeded', paidAt: '2026-09-10', amountDkk: 100, coversYears,
      paymentProvider: current === recurring ? 'vipps-recurring' : 'vipps',
    };
    const agreement = { userId: 'u', status, activatedAt: '2026-10-01', amountDkk: 100, charges: {} };
    const { members: [member], totals: [future, present] } = adminReport([payment], [agreement]);
    assert.equal(Boolean(member.activeSubscription), status === 'active');
    assert.deepEqual(member.years, coversYears);
    assert.deepEqual(member.difYears, coversYears);
    assert.deepEqual([member.coverage[2026], member.coverage[2027]], [current, next]);
    if (status === 'active') assert.equal(member.activeSubscription.nextChargeDate, next === expected ? '2027-01-01' : '2028-01-01');
    assert.deepEqual([present.subscriptions, future.subscriptions], counts);
    assert.equal(present.subscriptionTotalDkk, current === recurring ? 100 : 0);
    assert.equal(future.count, Number(!!next));
    assert.equal(future.payments, Number(next === expected));
    assert.equal(future.subscriptionTotalDkk, next === expected ? 100 : 0);
    assert.equal(future.avgSubscriptionDkk, next === expected ? 100 : null);
  }
});

test('renewal projections include outstanding charges and retries once, and wait for initial payment', () => {
  const { mod } = setup();
  const now = at('2026-12-31T23:59:59Z');
  const sub = { status: 'active', coveredThroughYear: 2026, charges: {} };
  const renewal = (changes, years = [2026], date = now) => mod.subscriptionRenewal({ ...sub, ...changes }, years, date);
  for (const status of ['pending', 'expired', 'stopped']) assert.equal(renewal({ status }), null);
  for (const status of ['FAILED', 'PENDING', 'CANCELLED']) {
    assert.equal(renewal({ initialYears: [2026], initialChargeId: 'first', charges: { first: { years: [2026], status } } }), null);
  }
  assert.equal(renewal({ initialYears: [2026], initialChargeId: null }), null);
  const retry = { years: [2027], status: 'FAILED' };
  assert.equal(renewal({ charges: { retry } }).expected, true);
  const charges = { retry, scheduled: { years: [2027], status: 'PROCESSING', due: '2027-01-03' } };
  assert.deepEqual(renewal({ charges }), { nextChargeDate: '2027-01-03', expected: true });
  assert.deepEqual(renewal({ charges }, [2026, 2027]), { nextChargeDate: '2028-01-01', expected: false });
  assert.equal(renewal({}, [2026], at('2027-01-01T00:00:00Z')).expected, false);
});

test('prepaid subscribers affect membership counts but only new charges affect averages', () => {
  const subscriptions = Array.from({ length: 100 }, (_, i) => ({
    userId: String(i), status: 'active', activatedAt: '2026-05-01', amountDkk: i < 60 ? 100 : 150, charges: {},
  }));
  const payments = subscriptions.map(({ userId }, i) => ({
    id: userId, userId, paidAt: '2025-12-10', status: 'succeeded', amountDkk: 100,
    coversYears: i < 50 ? [2025, 2026, 2027] : [2025, 2026],
  }));
  const projected = adminReport(payments, subscriptions);
  assert.equal(projected.totals.find(row => row.year === 2025).subscriptions, 0);
  const charges = subscriptions.slice(50).map(({ userId, amountDkk }) => ({
    id: 'charge' + userId, userId, paidAt: '2027-01-01', status: 'succeeded', amountDkk,
    coversYears: [2027], paymentProvider: 'vipps-recurring',
  }));
  const paid = adminReport([...payments, ...charges], subscriptions, at('2027-01-03'));
  for (const { totals } of [projected, paid]) {
    const row = totals.find(total => total.year === 2027);
    assert.deepEqual([row.subscriptions, row.subscriptionPayments, row.subscriptionTotalDkk, row.avgSubscriptionDkk], [100, 50, 7000, 140]);
    assert.deepEqual([row.count, row.payments, row.totalAmountDkk, row.avgPaymentDkk], [100, 50, 7000, 140]);
  }
});

test('an early subscription payment wins over overlapping coverage and a stale scheduled charge', () => {
  const payment = { id: 'early', userId: 'u', status: 'succeeded', paidAt: '2026-12-30', amountDkk: 100, coversYears: [2027] };
  const payments = [
    { ...payment, paymentProvider: 'vipps-recurring', recurring: { agreementId: 'old' } },
    { ...payment, id: 'manual', coversYears: [2026, 2027] },
    { ...payment, id: 'failed', status: 'failed', paymentProvider: 'vipps-recurring', coversYears: [2026] },
  ];
  const charges = { annual: { years: [2027], status: 'PENDING', due: '2027-01-01' } };
  const agreement = { userId: 'u', status: 'active', agreementId: 'new', amountDkk: 150, charges };
  const { members: [member], totals: [future, present] } = adminReport(payments, [agreement], at('2026-12-31'));
  assert.deepEqual(member.coverage, { 2026: 'paid', 2027: 'subscription_paid' });
  assert.equal(member.activeSubscription.nextChargeDate, '2028-01-01');
  assert.deepEqual([present.payments, present.subscriptionTotalDkk, present.avgSubscriptionDkk], [2, 100, 100]);
  assert.deepEqual([future.subscriptions, future.payments, future.avgPaymentDkk], [1, 0, null]);
});

test('incomplete agreements cannot break paid history or create unpriced forecasts', () => {
  const payment = { id: 'p', userId: 'u', status: 'succeeded', paidAt: '2026-05-01', coversYears: [2026], amountDkk: 100 };
  const sub = { userId: 'u', status: 'active', amountDkk: 100 };
  for (const changes of [{ initialYears: [2026], initialChargeId: 'missing' }, { amountDkk: -1 }, { amountDkk: undefined }]) {
    const { members: [member], totals: [future] } = adminReport([payment], [{ ...sub, ...changes }]);
    assert.deepEqual(member.coverage, { 2026: 'paid' });
    assert.equal(future.payments, 0);
  }
  const charges = { annual: { status: 'PROCESSING', due: '2027-01-03' } };
  const { members: [member], totals: [future] } = adminReport([payment], [{ ...sub, charges }]);
  assert.equal(member.activeSubscription.nextChargeDate, '2027-01-03');
  assert.equal(future.subscriptionTotalDkk, 100);
});
