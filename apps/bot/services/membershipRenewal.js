/**
 * Who should be reminded to renew their club membership, and when.
 *
 * The season for renewing year Y runs from 1 December of Y-1 to the end of February of Y, in the
 * club's time zone. A member is due when their paid coverage ends exactly at Y-1 (they were a
 * member last year, so this reaches people renewing, not long-lapsed ex-members) and no MobilePay
 * subscription may still pay for them (see blocksManualRenewal). Nobody is due until the
 * membership page sells Y: an admin saves the payment options in system_settings/global.
 *
 * Coverage is read the way packages/shared/coach/membership.js reads it: the memberships rollup,
 * then succeeded payments in case the rollup is stale. Read errors are thrown, so a lookup blip
 * means no reminder rather than a wrong one.
 */
const shared = require("../constants.json");
const { localParts } = require("./announcer/pacing");
const { reportRecurringError } = require("./recurringError");

const COLLECTIONS = shared.firestore;
const SUBSCRIPTIONS = "membership_subscriptions";
const RENEWING = new Set(["active", "pending"]);
// Charge statuses that will never pay (app/lib/membershipSubscription.ts SETTLED_UNPAID).
const SETTLED_UNPAID = new Set(["FAILED", "CANCELLED"]);
const OPTIONS_CACHE_MS = 10 * 60 * 1000;

/** The membership year being renewed at this moment, or null outside the season. */
function renewalSeason(now, tz) {
  const [year, month] = localParts(now, tz).dateKey.split("-").map(Number);
  if (month === 12) return year + 1;
  if (month <= 2) return year;
  return null;
}

/** The last year the member's paid coverage reaches, or null when they never paid. */
async function readCoveredThroughYear(db, discordId) {
  const id = String(discordId);
  let max = null;
  const take = (value) => {
    if (typeof value === "number" && (max == null || value > max)) max = value;
  };
  const membership = await db.collection(COLLECTIONS.memberships).doc(id).get();
  if (membership.exists) take(membership.data()?.coveredThroughYear);
  const payments = await db.collection(COLLECTIONS.payments).where("userId", "==", id).where("status", "==", "succeeded").get();
  for (const doc of payments.docs) {
    const data = doc.data() || {};
    take(data.coveredThroughYear);
    for (const year of Array.isArray(data.coversYears) ? data.coversYears : []) take(year);
  }
  return max;
}

/**
 * True when a subscription renews the member, or may still pay: active or awaiting approval, a stop
 * MobilePay has not confirmed yet, or a charge that is not settled. The website refuses a manual
 * payment in the first cases, and a reminder could make the member pay twice in the last.
 */
function blocksManualRenewal(sub) {
  if (!sub) return false;
  if (RENEWING.has(String(sub.status || "")) || sub.stopRequested) return true;
  return Object.values(sub.charges || {}).some((charge) => !charge?.granted && !SETTLED_UNPAID.has(String(charge?.status)));
}

/** True when the member has a subscription that renews them or may still pay. */
async function hasAutoRenewal(db, discordId) {
  const snap = await db.collection(SUBSCRIPTIONS).doc(String(discordId)).get();
  return snap.exists && blocksManualRenewal(snap.data());
}

/**
 * The years the membership page sells, as app/lib/membershipPaymentOptions.ts resolves them:
 * the admin's saved options, or only the current UTC year when none are saved.
 */
function sellableYears(paymentOptions, now) {
  const years = new Set();
  for (const option of Array.isArray(paymentOptions) ? paymentOptions : []) {
    if (!option || typeof option !== "object" || !String(option.id || "").trim()) continue;
    for (const year of Array.isArray(option.coversYears) ? option.coversYears : []) {
      const y = Number(year);
      if (Number.isInteger(y) && y >= 2000 && y <= 2100) years.add(y);
    }
  }
  if (!years.size) years.add(now.getUTCFullYear());
  return years;
}

let optionsCache = { at: 0, years: null };

/** Whether the membership page sells year. Cached; a read error is thrown. Reported when it does not. */
async function canRenewFor(db, year, now = new Date()) {
  if (!optionsCache.years || now.getTime() - optionsCache.at >= OPTIONS_CACHE_MS) {
    const snap = await db.collection(COLLECTIONS.systemSettings).doc("global").get();
    optionsCache = { at: now.getTime(), years: sellableYears(snap.exists ? snap.data()?.membership?.paymentOptions : null, now) };
    if (!optionsCache.years.has(year)) {
      reportRecurringError("renewal.noPaymentOption", `Renewal reminders for ${year} are on hold: no membership payment option covers ${year}. Add one in the admin membership settings.`);
    }
  }
  return optionsCache.years.has(year);
}

/** For tests: forget the cached payment options. */
function resetOptionsCache() {
  optionsCache = { at: 0, years: null };
}

/**
 * Discord ids that may be due to renew for year: coverage ending at year-1 in the rollup or in a
 * succeeded payment. A superset; isRenewalDue decides each one.
 */
async function listRenewalCandidates(db, year) {
  const ids = new Set();
  const memberships = await db.collection(COLLECTIONS.memberships).where("coveredThroughYear", "==", year - 1).get();
  for (const doc of memberships.docs) ids.add(String(doc.id));
  const payments = await db.collection(COLLECTIONS.payments).where("coveredThroughYear", "==", year - 1).get();
  for (const doc of payments.docs) {
    const data = doc.data() || {};
    if (data.status === "succeeded" && data.userId) ids.add(String(data.userId));
  }
  return [...ids].sort();
}

/** Whether the member has paid for year: the reminder worked, for the funnel. */
async function hasRenewed(db, discordId, year) {
  return ((await readCoveredThroughYear(db, discordId)) ?? 0) >= year;
}

/** Whether this member should be reminded to renew for year. */
async function isRenewalDue(db, discordId, year) {
  if (!(await canRenewFor(db, year))) return false;
  if ((await readCoveredThroughYear(db, discordId)) !== year - 1) return false;
  return !(await hasAutoRenewal(db, discordId));
}

module.exports = {
  renewalSeason,
  readCoveredThroughYear,
  blocksManualRenewal,
  hasAutoRenewal,
  sellableYears,
  canRenewFor,
  resetOptionsCache,
  isRenewalDue,
  hasRenewed,
  listRenewalCandidates,
  SUBSCRIPTIONS,
};
