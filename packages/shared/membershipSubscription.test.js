const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { loadCommonJs } = require('../../apps/bot/services/test-support/verification');

// Annual subscriptions run against a fake Firestore and a fake Vipps Recurring API.
const source = ts.transpileModule(readFileSync(path.resolve(__dirname, '../../app/lib/membershipSubscription.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

function fakeDb() {
  const docs = new Map();
  const snap = (key) => ({ id: key.split('/')[1], exists: docs.has(key), data: () => docs.get(key) });
  return {
    docs,
    collection: (name) => ({
      doc: (id) => ({
        get: async () => snap(`${name}/${id}`),
        set: async (data, options) => {
          const key = `${name}/${id}`;
          docs.set(key, options?.merge ? { ...docs.get(key), ...data } : data);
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
  const vipps = { agreement, charges, captures: [], created: [], failures: [], roleSyncs: [] };
  const mod = loadCommonJs(source, {
    '@/packages/shared/recurringError': { reportRecurringError: (...args) => vipps.failures.push(args[0]) },
    '@/app/utils/firebaseAdminConfig': { adminDb: db },
    '@/app/utils/discordRoleSync': { syncClubMemberRole: async (args) => { vipps.roleSyncs.push(args); return { status: 'ok' }; } },
    '@/app/lib/ensureCoachProfile': { ensureDefaultCoachProfile: async () => {} },
    '@/app/api/membership/vippsClient': {
      vippsGetAgreement: async () => ({ status: vipps.agreement }),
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
        return { agreementId: 'agr_1', vippsConfirmationUrl: 'https://vipps.test/confirm', chargeId: input.initialCharge ? 'chr_initial' : undefined };
      },
      vippsStopAgreement: async () => {
        if (vipps.agreement !== 'ACTIVE') throw new Error('Cannot modify an agreement which is not active.');
        vipps.agreement = 'STOPPED';
      },
    },
  }, {});
  return { db, vipps, mod };
}

async function subscribe(mod) {
  await mod.createSubscription({
    userId: 'u1', fullName: 'Rider One', userEmail: '', amountDkk: 50, coveredThroughYear: null,
    initialYears: [2027], initialLabel: '2027', siteUrl: 'https://site.test',
  });
}

const at = (iso) => new Date(iso);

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
