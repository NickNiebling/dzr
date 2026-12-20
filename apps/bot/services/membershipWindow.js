// The site seeds this value in Firestore. The bot may run before the first site read.
const INITIAL_RENEWAL_DATE = "10-01";

function membershipDate(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/** @param {number} month */
function daysInMonth(month) {
  // A recurring date must exist in non-leap years too.
  return new Date(Date.UTC(2025, month, 0)).getUTCDate();
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isRenewalDate(value) {
  if (typeof value !== "string" || !/^\d{2}-\d{2}$/.test(value)) return false;
  const [month, day] = value.split("-").map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(month);
}

/**
 * @param {string} today UTC calendar date (YYYY-MM-DD).
 * @param {unknown} renewalDate Recurring MM-DD from membership settings.
 */
function membershipWindow(today, renewalDate) {
  const year = Number(today.slice(0, 4));
  const cutoff = isRenewalDate(renewalDate) ? renewalDate : INITIAL_RENEWAL_DATE;
  const renewalOpen = today.slice(5) >= cutoff;
  return { year, renewalOpen, availableYears: renewalOpen ? [year, year + 1] : [year] };
}

module.exports = { INITIAL_RENEWAL_DATE, membershipDate, daysInMonth, isRenewalDate, membershipWindow };
