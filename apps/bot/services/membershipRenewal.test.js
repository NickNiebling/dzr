const test = require("node:test");
const assert = require("node:assert/strict");
const { fakeDb } = require("./announcer/testDb");
const { canRenewFor, renewalSeason, isRenewalDue, listRenewalCandidates, blocksManualRenewal, optionYears, hasRenewalOption, resetOptionsCache, hasRenewed, SUBSCRIPTIONS } = require("./membershipRenewal");

const TZ = "Europe/Copenhagen";

test("the renewal season runs from 1 December to the end of February, local time", () => {
  assert.equal(renewalSeason(new Date("2026-11-30T22:59:00Z"), TZ), null); // 23:59 on 30 November
  assert.equal(renewalSeason(new Date("2026-11-30T23:00:00Z"), TZ), 2027); // midnight, 1 December
  assert.equal(renewalSeason(new Date("2026-12-20T12:00:00Z"), TZ), 2027);
  assert.equal(renewalSeason(new Date("2027-01-15T12:00:00Z"), TZ), 2027);
  assert.equal(renewalSeason(new Date("2027-02-28T22:00:00Z"), TZ), 2027);
  assert.equal(renewalSeason(new Date("2027-02-28T23:00:00Z"), TZ), null); // 1 March
  assert.equal(renewalSeason(new Date("2027-07-01T12:00:00Z"), TZ), null);
});

const OPTIONS_2027 = [{ id: "next", label: "2027", coversYears: [2027] }];

function db({ membership, payments = [], subscription, paymentOptions = OPTIONS_2027 } = {}) {
  resetOptionsCache();
  const d = fakeDb();
  d.docs.set("system_settings/global", { membership: { paymentOptions } });
  if (membership) d.docs.set("memberships/1", membership);
  payments.forEach((p, i) => d.docs.set(`payments/p${i}`, { userId: "1", status: "succeeded", ...p }));
  if (subscription) d.docs.set(`${SUBSCRIPTIONS}/1`, subscription);
  return d;
}

test("due: paid through last year, not this one, no subscription", async () => {
  assert.equal(await isRenewalDue(db({ membership: { coveredThroughYear: 2026 } }), "1", 2027), true);
  assert.equal(await isRenewalDue(db({ payments: [{ coversYears: [2026] }] }), "1", 2027), true);
});

test("not due: already renewed, a stale rollup behind a newer payment, long lapsed, or never paid", async () => {
  assert.equal(await isRenewalDue(db({ membership: { coveredThroughYear: 2027 } }), "1", 2027), false);
  assert.equal(await isRenewalDue(db({ membership: { coveredThroughYear: 2026 }, payments: [{ coversYears: [2027] }] }), "1", 2027), false);
  assert.equal(await isRenewalDue(db({ payments: [{ coveredThroughYear: 2025 }] }), "1", 2027), false);
  assert.equal(await isRenewalDue(db({ payments: [{ coveredThroughYear: 2026, status: "failed" }] }), "1", 2027), false);
  assert.equal(await isRenewalDue(db(), "1", 2027), false);
});

test("not due with an active or pending MobilePay subscription; due again once it is stopped", async () => {
  const paid = { membership: { coveredThroughYear: 2026 } };
  assert.equal(await isRenewalDue(db({ ...paid, subscription: { status: "active" } }), "1", 2027), false);
  assert.equal(await isRenewalDue(db({ ...paid, subscription: { status: "pending" } }), "1", 2027), false);
  assert.equal(await isRenewalDue(db({ ...paid, subscription: { status: "stopped" } }), "1", 2027), true);
});

test("sweep candidates: coverage ending last year in the rollup or a succeeded payment", async () => {
  const d = fakeDb();
  d.docs.set("memberships/a", { coveredThroughYear: 2026 });
  d.docs.set("memberships/b", { coveredThroughYear: 2027 });
  d.docs.set("payments/p1", { userId: "c", status: "succeeded", coveredThroughYear: 2026 });
  d.docs.set("payments/p2", { userId: "d", status: "failed", coveredThroughYear: 2026 });
  d.docs.set("payments/p3", { userId: "a", status: "succeeded", coveredThroughYear: 2026 });
  assert.deepEqual(await listRenewalCandidates(d, 2027), ["a", "c"]);
});

test("not due while the membership page has no period a 2026 member can buy for 2027", async () => {
  const paid = { membership: { coveredThroughYear: 2026 } };
  assert.equal(await isRenewalDue(db({ ...paid, paymentOptions: [{ id: "current", coversYears: [2026] }] }), "1", 2027), false);
  assert.equal(await isRenewalDue(db({ ...paid, paymentOptions: [{ id: "both", coversYears: [2026, 2027] }] }), "1", 2027), false);
  const both = [{ id: "both", coversYears: [2026, 2027] }, { id: "next", coversYears: [2027] }];
  assert.equal(await isRenewalDue(db({ ...paid, paymentOptions: both }), "1", 2027), true);
});

test("payment options resolve as on the site: saved options, else only the current year", () => {
  const dec = new Date("2026-12-20T12:00:00Z");
  assert.deepEqual(optionYears(null, dec), [[2026]]);
  assert.deepEqual(optionYears([{ id: "", coversYears: [2027] }, { id: "x", coversYears: ["2027", 1999] }], dec), [[2027]]);
  assert.equal(hasRenewalOption([[2026, 2027]], 2027), false);
  assert.equal(hasRenewalOption([[2026, 2027], [2027, 2028]], 2027), true);
});

test("a subscription blocks the reminder while it renews or may still pay", () => {
  assert.equal(blocksManualRenewal(null), false);
  assert.equal(blocksManualRenewal({ status: "active" }), true);
  assert.equal(blocksManualRenewal({ status: "pending" }), true);
  assert.equal(blocksManualRenewal({ status: "stopped", stopRequested: true }), true);
  assert.equal(blocksManualRenewal({ status: "stopped", charges: { c1: { status: "PENDING" } } }), true);
  assert.equal(blocksManualRenewal({ status: "stopped", charges: { c1: { status: "FAILED" }, c2: { status: "CHARGED", granted: true } } }), false);
  assert.equal(blocksManualRenewal({ status: "expired" }), false);
});

test("renewed: coverage reaches the year", async () => {
  assert.equal(await hasRenewed(db({ payments: [{ coversYears: [2027] }] }), "1", 2027), true);
  assert.equal(await hasRenewed(db({ membership: { coveredThroughYear: 2026 } }), "1", 2027), false);
});

test("the annual cutoff overrides legacy periods and changes at UTC midnight", async () => {
  const d = db();
  d.docs.set("system_settings/global", { membership: { renewalDate: "12-15", paymentOptions: OPTIONS_2027 } });
  assert.equal(await canRenewFor(d, 2027, new Date("2026-12-14T23:59:59Z")), false);
  assert.equal(await canRenewFor(d, 2027, new Date("2026-12-15T00:00:00Z")), true);
  assert.equal(await canRenewFor(d, 2027, new Date("2027-01-01T00:00:00Z")), true);
});
