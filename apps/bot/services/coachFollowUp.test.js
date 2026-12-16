const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { loadCommonJs } = require("./test-support/verification");

test("follow-up totals count successful DMs independently of eligibility changes and marker retries", async () => {
  const ids = ["sent", "closed", "lost-role", "disconnected", "retry-marker"];
  const attempts = [], markers = [];
  let saved;
  const seen = new Set();
  function eligible(id, condition) {
    const key = id + condition;
    const repeat = seen.has(key);
    seen.add(key);
    return !repeat || id !== condition;
  }
  const coach = loadCommonJs(readFileSync(require.resolve("./coachFollowUp"), "utf8"), {
    openai: {}, "../config/config": {}, "./coachProfile": {}, "./coachUsage": {}, "./coachLlm": {},
    "./coachFollowUpSchedule": {
      followUpClockWindow: () => ({ open: true, todayKey: "today" }),
      shouldRunFollowUpSweep: () => ({ run: true, todayKey: "today" }),
      isFollowUpDue: () => true,
    },
    "./firebase": {
      getBotState: async () => null,
      listCoachProfiles: async () => ids.map(discordId => ({ discordId })),
      listCalendarEntries: async () => [], listCoachChatNotes: async () => [],
      markCoachFollowUpSent: async id => {
        markers.push(id);
        if (id === "retry-marker" && markers.length === 3) throw new Error("temporary write failure");
      },
      setBotState: async (_, data) => { saved = data; },
    },
    "./intervalsService": {
      hasClubMemberRole: id => eligible(id, "lost-role"),
      isConnected: id => eligible(id, "disconnected"),
      getRecentActivities: async () => ({}),
    },
    "./memberCalendar": { formatCalendarForPrompt: () => "" },
    "./coachChatNotes": { formatActiveGoalsForPrompt: () => "" },
    "./coachBot": { getCoachClient: async () => ({ users: { fetch: async id => ({ createDM: async () => id }) } }) },
    "./coachDm": { sendNoEmbeds: async id => {
      attempts.push(id);
      if (id === "closed") throw new Error("closed DMs");
    } },
    "./recurringError": { reportRecurringError: () => {} },
  }, { process: { env: {} }, console: { log() {}, warn() {} } });

  assert.deepEqual(await coach.maybeSendCoachFollowUps(), { sent: 2, considered: 5 });
  assert.equal(saved.sent, 2);
  assert.equal(saved.considered, 5);
  assert.deepEqual(attempts, ["sent", "closed", "retry-marker"]);
  assert.deepEqual(markers, ["sent", "closed", "retry-marker", "retry-marker"]);
});
