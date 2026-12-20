// Older payments only identify their final year. Never infer the intervening years.
/** @param {Record<string, unknown>} payment
 * @returns {number[]} */
function paymentYears(payment) {
  const years = Array.isArray(payment.coversYears) && payment.coversYears.length
    ? payment.coversYears
    : [payment.coveredThroughYear];
  return years.filter(year => Number.isInteger(year) && year >= 2000 && year <= 2100);
}

module.exports = { paymentYears };
