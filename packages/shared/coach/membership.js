// SOURCE OF TRUTH. Do not edit apps/bot/services/membership.js directly.
//
// Copied into apps/bot by `npm run sync:shared`; the Next.js site imports this file via the @/*
// alias. CI fails on drift.
//
// This is the gate on the entire coach feature: it decides who may talk to DZR Coach and who may
// read or write coach settings. The bot and the website must agree exactly, or a member could be
// admitted by one and refused by the other.
//
// The Firestore handle is injected because each runtime builds its own (firebase-admin in the
// bot, adminDb in Next), and this module must not import either.

const { paymentYears } = require("../paymentYears");

/**
 * Paid DZR club membership for the current year, read strictly: Firestore errors are thrown.
 *
 * For callers that must tell "not paid" apart from "could not check" (onboarding records what it
 * sent, so a lookup blip must not become a permanent "go and pay" message).
 *
 * @param {object} db Firestore instance (bot `db` or Next `adminDb`)
 * @param {object} collections Collection names, e.g. { memberships, payments }
 * @param {string} discordId
 * @returns {Promise<boolean>}
 */
async function readPaidClubMember(db, collections, discordId) {
  const id = String(discordId || "").trim();
  if (!id) return false;
  const year = new Date().getUTCFullYear();
  const membershipSnap = await db.collection(collections.memberships).doc(id).get();
  const membership = membershipSnap.exists ? membershipSnap.data() || {} : {};
  if (Array.isArray(membership.coveredYears) && membership.coveredYears.includes(year)) return true;

  // A successful payment can be stored before the membership summary is refreshed.
  const paymentsSnap = await db
    .collection(collections.payments)
    .where("userId", "==", id)
    .where("status", "==", "succeeded")
    .get();

  return paymentsSnap.docs.some(doc => paymentYears(doc.data()).includes(year));
}

/**
 * Paid DZR club membership for the current year.
 *
 * A Verified Member / community Discord role is deliberately not enough — those are free.
 * Fails closed: any error returns false rather than admitting someone.
 *
 * @param {object} db Firestore instance (bot `db` or Next `adminDb`)
 * @param {object} collections Collection names, e.g. { memberships, payments }
 * @param {string} discordId
 * @returns {Promise<boolean>}
 */
async function isPaidClubMember(db, collections, discordId) {
  try {
    return await readPaidClubMember(db, collections, discordId);
  } catch (err) {
    console.error("isPaidClubMember failed", err?.message || err);
    return false;
  }
}

module.exports = { isPaidClubMember, readPaidClubMember };
