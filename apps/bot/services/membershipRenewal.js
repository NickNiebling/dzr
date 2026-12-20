/**
 * Who should be reminded to renew their club membership, and when.
 *
 * The season for renewing year Y runs from 1 December of Y-1 to the end of February of Y, in the
 * club's time zone. A member is due when their paid coverage ends exactly at Y-1 (they were a
 * member last year, so this reaches people renewing, not long-lapsed ex-members) and no MobilePay
 * subscription may still pay for them (see blocksManualRenewal). Nobody is due until the
 * membership page sells Y on its own (see hasRenewalOption), in system_settings/global.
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

// Support the old site until it initializes the annual renewal date.
function optionYears(paymentOptions, now) {
  const options = [];
  for (const option of Array.isArray(paymentOptions) ? paymentOptions : []) {
    if (!option || typeof option !== "object" || !String(option.id || "").trim()) continue;
    const years = (Array.isArray(option.coversYears) ? option.coversYears : [])
      .map(Number)
      .filter((y) => Number.isInteger(y) && y >= 2000 && y <= 2100);
    if (years.length) options.push(years);
  }
  return options.length ? options : [[now.getUTCFullYear()]];
}

/**
 * Whether a member covered through year-1 can renew for year: some option covers year and not
 * year-1. The page hides, and payment refuses, an option with a year the member already paid,
 * so "2026 + 2027" alone does not let a 2026 member renew.
 */
function hasRenewalOption(options, year) {
  return options.some((years) => years.includes(year) && !years.includes(year - 1));
}

let optionsCache = { at: 0, options: null };

/** Whether members can renew for year on the membership page. Cached; a read error is thrown. Reported when not. */
async function canRenewFor(db, year, now = new Date()) {
  if (!optionsCache.options || optionsCache.day !== now.toISOString().slice(0, 10) || now.getTime() - optionsCache.at >= OPTIONS_CACHE_MS) {
    const snap = await db.collection(COLLECTIONS.systemSettings).doc("global").get();
    const membership = snap.exists ? snap.data()?.membership : null;
    const day = now.toISOString().slice(0, 10);
    const current = now.getUTCFullYear();
    // Once the cutoff opens, the site drops the already-paid current year from the offer.
    const options = membership?.renewalDate
      ? (day.slice(5) >= membership.renewalDate ? [[current], [current + 1]] : [[current]])
      : optionYears(membership?.paymentOptions, now);
    optionsCache = { at: now.getTime(), day, options };
    if (!hasRenewalOption(optionsCache.options, year)) {
      reportRecurringError(
        "renewal.noPaymentOption",
        `Renewal reminders for ${year} are on hold: no membership payment period covers ${year} without ${year - 1}. Check the annual renewal date in the admin membership settings.`,
      );
    }
  }
  return hasRenewalOption(optionsCache.options, year);
}

/** For tests: forget the cached payment options. */
function resetOptionsCache() {
  optionsCache = { at: 0, options: null };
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
  optionYears,
  hasRenewalOption,
  canRenewFor,
  resetOptionsCache,
  isRenewalDue,
  hasRenewed,
  listRenewalCandidates,
  SUBSCRIPTIONS,
};
