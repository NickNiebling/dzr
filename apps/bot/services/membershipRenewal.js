/**
 * Who should be reminded to renew their club membership, and when.
 *
 * The season for renewing year Y runs from 1 December of Y-1 to the end of February of Y, in the
 * club's time zone. A member is due when their paid coverage ends exactly at Y-1 (they were a
 * member last year, so this reaches people renewing, not long-lapsed ex-members) and no MobilePay
 * subscription may still pay for them (see blocksManualRenewal). Nobody is due until the
 * membership page offers Y to a member who has already paid for Y-1.
 *
 * Check both the membership rollup and successful payments. Read errors propagate so a
 * temporary failure cannot cause a wrong reminder.
 */
const { membershipDate, membershipWindow } = require("./membershipWindow");
const shared = require("../constants.json");
const { localParts } = require("./announcer/pacing");
const { reportRecurringError } = require("./recurringError");

const COLLECTIONS = shared.firestore;
const SUBSCRIPTIONS = "membership_subscriptions";
const RENEWING = new Set(["active", "pending"]);
// Charge statuses that will never pay (app/lib/membershipSubscription.ts SETTLED_UNPAID).
const SETTLED_UNPAID = new Set(["FAILED", "CANCELLED"]);
const WINDOW_CACHE_MS = 10 * 60 * 1000;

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

let cachedWindow;

/** Cache the settings read for a reminder round, never across UTC midnight. */
async function canRenewFor(db, year, now = new Date()) {
  const today = membershipDate(now);
  if (cachedWindow?.db !== db || cachedWindow.day !== today || now.getTime() >= cachedWindow.expires) {
    const snap = await db.collection(COLLECTIONS.systemSettings).doc("global").get();
    const { availableYears } = membershipWindow(today, snap.data()?.membership?.renewalDate);
    cachedWindow = { db, day: today, expires: now.getTime() + WINDOW_CACHE_MS, availableYears };
    if (!availableYears.includes(year)) {
      reportRecurringError(
        "renewal.noPaymentOption",
        `Renewal reminders for ${year} are on hold. Check the annual renewal date in the admin membership settings.`,
      );
    }
  }
  return cachedWindow.availableYears.includes(year);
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
async function isRenewalDue(db, discordId, year, now = new Date()) {
  if (!(await canRenewFor(db, year, now))) return false;
  if ((await readCoveredThroughYear(db, discordId)) !== year - 1) return false;
  return !(await hasAutoRenewal(db, discordId));
}

module.exports = {
  renewalSeason,
  readCoveredThroughYear,
  blocksManualRenewal,
  hasAutoRenewal,
  canRenewFor,
  isRenewalDue,
  hasRenewed,
  listRenewalCandidates,
  SUBSCRIPTIONS,
};
