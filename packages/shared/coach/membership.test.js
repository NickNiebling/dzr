const test = require('node:test');
const assert = require('node:assert/strict');

const year = new Date().getUTCFullYear();
const collections = { memberships: 'memberships', payments: 'payments' };

function database(summary, payments) {
  return {
    collection(name) {
      if (name === 'memberships') return {
        doc: () => ({ get: async () => ({ exists: !!summary, data: () => summary }) }),
      };
      assert.equal(name, 'payments');
      assert.ok(payments, 'a cached current year needs no payment lookup');
      const filters = [];
      return {
        where(key, op, value) { filters.push([key, op, value]); return this; },
        async get() {
          assert.deepEqual(filters, [['userId', '==', 'member'], ['status', '==', 'succeeded']]);
          return { docs: payments.map(payment => ({ data: () => payment })) };
        },
      };
    },
  };
}

for (const [runtime, gate] of [['site', require('./membership')], ['bot', require('../../../apps/bot/services/membership')]]) {
  const paid = (summary, payments) => gate.readPaidClubMember(database(summary, payments), collections, 'member');

  test(runtime + ' accepts a cached current year without querying payments', async () => {
    assert.equal(await paid({ currentStatus: 'community', coveredYears: [year, year + 1] }), true);
  });

  test(runtime + ' checks payments when the summary has not caught up with a successful payment', async () => {
    for (const coveredYears of [[], [year - 1], [year + 1]]) {
      const summary = { currentStatus: 'community', coveredYears };
      assert.equal(await paid(summary, [{ coversYears: [year] }]), true);
      assert.equal(await paid(summary, [{ coveredThroughYear: year }]), true);
      assert.equal(await paid(summary, []), false);
    }
  });

  test(runtime + ' rejects future-only coverage even with a cached club status', async () => {
    const summary = { currentStatus: 'club', coveredYears: [year + 1] };
    assert.equal(await paid(summary, [{ coversYears: [year + 1], coveredThroughYear: year + 1 }]), false);
  });

  test(runtime + ' checks successful payments for missing and legacy summaries', async () => {
    for (const summary of [null, { currentStatus: 'club', coveredThroughYear: year + 1 }]) {
      const future = { coversYears: [year + 1], coveredThroughYear: year + 1 };
      assert.equal(await paid(summary, [future]), false);
      assert.equal(await paid(summary, [{ coveredThroughYear: year + 1 }]), false);
      assert.equal(await paid(summary, [future, { coveredThroughYear: year }]), true);
      assert.equal(await paid(summary, [{ coversYears: [year, year + 1] }]), true);
    }
  });
}
