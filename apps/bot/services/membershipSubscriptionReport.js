/**
 * Turns what the website's subscription job did into one admin-channel message.
 * Returns "" when nothing happened, so a quiet half hour posts nothing.
 */
const LABELS = {
  activated: (e) => `✅ New subscription: ${e.fullName} (${dkk(e.amountDkk)} a year)`,
  paid: (e) => `💰 Paid: ${e.fullName}, ${dkk(e.amountDkk)} for ${e.year}`,
  chargeCreated: (e) => `🗓️ Charge created: ${e.fullName}, ${dkk(e.amountDkk)} for ${e.year}, due ${e.due}`,
  chargeFailed: (e) => `⚠️ Charge failed: ${e.fullName}, ${dkk(e.amountDkk)} for ${e.year}. Vipps gave up after its retries.`,
  captureFailed: (e) => `⚠️ Capture failed: ${e.fullName}, ${dkk(e.amountDkk)} for ${e.year}. Membership is granted; capture it in the Vipps portal.`,
  stopped: (e) => `🛑 Subscription stopped: ${e.fullName}`,
  expired: (e) => `⌛ Subscription not approved in MobilePay: ${e.fullName}`,
};

function dkk(amount) {
  return Number.isFinite(amount) ? `${amount} DKK` : "an unknown amount";
}

function formatSubscriptionReport(result) {
  const lines = (result?.events || [])
    .map((event) => LABELS[event?.kind]?.({ ...event, fullName: String(event.fullName || "").trim() || "Unknown member" }))
    .filter(Boolean);
  const failed = Number(result?.failed) || 0;
  if (!lines.length && !failed) return "";
  const header = "**Membership subscriptions**";
  const footer = failed ? `\n${failed} subscription(s) could not be synced; see Sentry.` : "";
  // Discord's limit is 2000 characters; keep the newest lines if there are very many.
  let body = lines.join("\n");
  if (body.length > 1800) body = `…\n${body.slice(-1800)}`;
  return `${header}${body ? `\n${body}` : ""}${footer}`;
}

module.exports = { formatSubscriptionReport };
