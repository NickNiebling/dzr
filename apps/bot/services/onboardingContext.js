const { COLLECTION, STEP_KEYS } = require("./onboardingDm");
const { toMs } = require("./announcer/pacing");

// A reminder's lastAt and the shared lastBotDmAt are written before delivery.
async function onboardingContext(db, discordId, maxAgeMs, getStatus, now = Date.now()) {
  try {
    const doc = (await db.collection(COLLECTION).doc(discordId).get()).data();
    let latest = null;
    for (const entries of [doc?.steps, doc?.reminders]) {
      for (const [step, entry] of Object.entries(entries || {})) {
        if (!STEP_KEYS.has(step)) continue;
        const at = toMs(entry?.sentAt);
        if (!Number.isFinite(at) || at > now || now - at >= maxAgeMs) continue;
        if (!latest || at > latest.at) latest = { step, at };
      }
    }
    if (!latest || (await getStatus())?.nextStep !== latest.step) return null;

    const topic = latest.step.startsWith("link_zwift_id_")
      ? "I asked for their Zwift name or ID to link their profile. A reply giving a name (including club tags or alternative spellings) implies a request to search via my_zwiftid with searchterm. A numeric ID implies my_zwiftid with zwiftid. Neither requires clarification. Rider selection and profile confirmation still apply."
      : `I sent guidance about ${latest.step.replaceAll("_", " ")}.`;
    return {
      role: "assistant",
      content: `[Onboarding background, ${new Date(latest.at).toISOString()}] ${topic} Their current request takes priority. Handle unrelated questions normally.`,
    };
  } catch (error) {
    console.warn("Onboarding context unavailable:", error?.message || error);
    return null;
  }
}

module.exports = { onboardingContext };
