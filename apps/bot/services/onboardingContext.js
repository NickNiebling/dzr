const { COLLECTION, STEP_KEYS } = require("./onboardingDm");
const { toMs } = require("./announcer/pacing");
const { LINKS: ONBOARDING_LINKS, ZWIFT_ID_CHANNEL_ID } = require("./onboardingStatus");

// What each onboarding step asks the member to do, for the model to say in its own words.
const ONBOARDING_STEP_HELP = {
  link_zwift_id_channel: `Link their Zwift ID: write "zwiftid <their id>" in <#${ZWIFT_ID_CHANNEL_ID}>, use /my_zwiftid, or send the ID in this DM. The bot shows the profile to confirm.`,
  link_zwift_id_join: `They have paid; finish /join by linking the Zwift ID at ${ONBOARDING_LINKS.joinZwiftId}.`,
  meet_verification: "Meet the missing verification criteria listed in missingCriteria.",
  club_role_pending: "Their payment and the club role on Discord do not match yet. It usually syncs shortly; otherwise an admin can help in the help channel. Do not send them to /join again.",
  become_club_member: `Optional: become a paid club member at ${ONBOARDING_LINKS.join} (call club_overview for the fee).`,
  connect_intervals: "Use DZR Coach: type /coach in the server to get the intervals.icu connect link.",
  done: "Nothing left to do. Teams are optional: get_dzr_teams.",
};

function describeOnboarding(status) {
  if (!status.inServer) return { inServer: false, nextStep: null, help: "They are not in the DZR Discord server." };
  return {
    discordMember: !!status.community,
    verified: !!status.verified,
    zwiftIdLinked: !!status.zwiftId,
    paidClubMember: !!status.paidClubMember,
    clubRole: status.clubRole,
    intervalsConnected: !!status.intervalsConnected,
    missingCriteria: status.missingCriteria || [],
    nextStep: status.nextStep,
    help: status.nextStep ? ONBOARDING_STEP_HELP[status.nextStep] : "Verification is being processed; the verified role should arrive shortly.",
  };
}

function onboardingTopic(status) {
  const step = status.nextStep;
  if (step === "link_zwift_id_channel" || step === "link_zwift_id_join") {
    const goal = step === "link_zwift_id_join"
      ? "They have already paid. Linking their Zwift ID is the last step to finish /join."
      : "Linking their Zwift ID is the last requirement for verification. Paid membership is optional.";
    return `${goal} I invited them to reply here. A Zwift name, including a club tag or alternative spellings, requests a search via my_zwiftid with searchterm. A numeric Zwift ID requests my_zwiftid with zwiftid. Neither needs clarification. They select a rider after a search and confirm the profile before linking.`;
  }

  const help = ONBOARDING_STEP_HELP[step];
  switch (step) {
    case "meet_verification":
      return status.missingCriteria?.length
        ? `I explained what is still required for verification: ${status.missingCriteria.join(", ")}.`
        : "I explained the verification requirements. Check my_onboarding_status for current details.";
    case "club_role_pending":
      if (status.paidClubMember === true) return `Payment is recorded but the Discord club role is missing. ${help}`;
      if (status.paidClubMember === false) return `They have the Discord club role but no matching payment is recorded. ${help}`;
      return help;
    case "become_club_member":
      return `They are already verified. I mentioned the fee and DZR Coach as a membership benefit. ${help}`;
    case "connect_intervals":
      return `They are already a club member. Connecting training data is optional. ${help}`;
  }
}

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
    if (!latest) return null;
    const status = await getStatus();
    if (status?.nextStep !== latest.step) return null;

    const topic = onboardingTopic(status);
    if (!topic) return null;
    return {
      role: "assistant",
      content: `[Onboarding background, ${new Date(latest.at).toISOString()}] Their current request takes priority. Handle unrelated questions normally. ${topic}`,
    };
  } catch (error) {
    console.warn("Onboarding context unavailable:", error?.message || error);
    return null;
  }
}

module.exports = { onboardingContext, describeOnboarding };
