const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { loadCommonJs } = require("./test-support/verification");

const source = readFileSync(path.join(__dirname, "scheduler.js"), "utf8");
const noop = async () => {};

function loadScheduler(contentApi, maybePostScheduledQuiz = noop, { reportRecurringError = noop, globals = {}, dependencies = {} } = {}) {
  return loadCommonJs(source + "\nObject.assign(module.exports, { checkWeeklySeriesApply, checkMembershipSubscriptions, jobErrorMessage });", {
    "discord.js": {},
    "./contentApi": {
      getDueScheduledMessages: async () => [],
      refreshClubRoster: noop,
      refreshZwiftPowerRoster: noop,
      fixDueFiftyResults: noop,
      applyDueWeeklySeries: noop,
      syncMembershipSubscriptions: noop,
      ...contentApi,
    },
    "./newMemberService": { sweepGuildForNewMembers: noop },
    "../config/config": {},
    "./firebase": { getBotState: noop, setBotState: noop },
    "./zpRoleSync": { syncZpRolesForGuild: noop },
    "./quizService": { maybePostScheduledQuiz },
    "./coachFollowUp": { maybeSendCoachFollowUps: noop },
    "./ladder/ladderJobs": { maybeRunLadderJobs: noop },
    "./announcementIndex": { maybeSyncAnnouncements: noop },
    "./announcer": { maybeRunAnnouncer: noop },
    "./pollWatcher": { maybeCheckPolls: noop },
    "./recurringError": { reportRecurringError },
    "./memberSnapshot": { maybeSaveMemberSnapshot: noop },
    "./membershipSubscriptionReport": require("./membershipSubscriptionReport"),
    ...dependencies,
  }, {
    console: { log() {}, error() {} },
    process: { env: {} },
    ...globals,
  });
}

function makeClient(channels = []) {
  return {
    channels: { cache: new Map(channels), fetch: async () => null },
    guilds: { cache: new Map() },
  };
}

test("an overlapping scheduler check does not send the same scheduled message", async () => {
  const deliveryStarted = Promise.withResolvers();
  const finishDelivery = Promise.withResolvers();
  const deliveries = [];
  const marked = [];
  const client = makeClient([["channel", {
    name: "general",
    guild: { name: "DZR" },
    async send(payload) {
      deliveries.push(payload);
      deliveryStarted.resolve();
      await finishDelivery.promise;
    },
  }]]);
  const { checkScheduledMessages } = loadScheduler({
    getDueScheduledMessages: async () => [{
      id: "reminder", title: "Reminder", channel_id: "channel", content: "Time to ride!",
    }],
    processMessageContent: (content) => content,
    markScheduledMessageSent: async (id) => marked.push(id),
  });

  const firstCheck = checkScheduledMessages(client);
  await deliveryStarted.promise;
  const overlappingCheck = checkScheduledMessages(client);
  finishDelivery.resolve();
  await Promise.all([firstCheck, overlappingCheck]);

  assert.deepEqual(deliveries, [{ content: "Time to ride!" }]);
  assert.deepEqual(marked, ["reminder"]);
});

test("the scheduler checks again after a failed run and after a successful run", async (t) => {
  const getDueScheduledMessages = t.mock.fn(async () => []);
  const quiz = t.mock.fn(noop);
  quiz.mock.mockImplementationOnce(async () => { throw new Error("quiz unavailable"); });
  const { checkScheduledMessages } = loadScheduler({ getDueScheduledMessages }, quiz);
  const client = makeClient();

  await checkScheduledMessages(client);
  await checkScheduledMessages(client);
  await checkScheduledMessages(client);

  assert.equal(getDueScheduledMessages.mock.callCount(), 3);
  assert.equal(quiz.mock.callCount(), 3);
});

test("weekly failures give Sentry and the editor the same bounded diagnostic", async () => {
  const reports = [];
  const messages = [];
  const { checkWeeklySeriesApply } = loadScheduler({
    applyDueWeeklySeries: async () => {
      const error = new Error("Request failed");
      error.response = { status: 409, data: {
        error: { code: "route_locked", message: "Route locked", token: "private" },
      } };
      throw error;
    },
  }, noop, {
    reportRecurringError: (...args) => reports.push(args),
    globals: {
      Date: class extends Date { getMinutes() { return 30; } },
      process: { env: { ZWIFT_EVENT_EDITOR_DISCORD_ID: "editor" } },
    },
  });
  await checkWeeklySeriesApply({ users: { fetch: async () => ({ send: text => messages.push(text) }) } });
  assert.equal(reports[0][2], "HTTP 409 route_locked: Route locked");
  assert.deepEqual(messages, ["Weekly series route update failed: HTTP 409 route_locked: Route locked"]);
});

test("job errors handle strings, missing details and sensitive message fields", () => {
  const { jobErrorMessage } = loadScheduler({});
  assert.equal(jobErrorMessage({ response: { data: { error: "Not available" } } }), "Not available");
  assert.equal(jobErrorMessage({ response: { status: 502, data: { error: {} } } }), "HTTP 502: Request failed");
  assert.equal(jobErrorMessage({ code: "ETIMEDOUT", message: "Timeout" }), "ETIMEDOUT: Timeout");
  assert.equal(jobErrorMessage(new Error("Failed https://example.org/?key=x Bearer xyz")), "Failed [URL] [redacted]");
  assert.equal(jobErrorMessage(new Error("x".repeat(900))).length, 500);
});

test("subscription activity is posted to the admin channel; quiet runs and repeated failures are not", async () => {
  const posts = [];
  const state = new Map();
  let result = { synced: 1, failed: 0, events: [] };
  const { checkMembershipSubscriptions } = loadScheduler({
    syncMembershipSubscriptions: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
  }, noop, {
    globals: { Date: class extends Date { getMinutes() { return 30; } } },
    dependencies: {
      "../config/config": { membershipSubscriptions: { channelId: "admin" } },
      "./firebase": { getBotState: async key => state.get(key), setBotState: async (key, value) => { state.set(key, value); } },
    },
  });
  const client = { channels: { fetch: async id => ({ send: message => posts.push([id, message.content]) }) } };

  await checkMembershipSubscriptions(client);
  assert.deepEqual(posts, []);

  result = { synced: 1, failed: 0, events: [{ kind: "paid", fullName: "Rider One", amountDkk: 50, year: 2028 }] };
  await checkMembershipSubscriptions(client);
  await checkMembershipSubscriptions(client);
  assert.deepEqual(posts.map(([id]) => id), ["admin", "admin"]);
  assert.match(posts[0][1], /Paid: Rider One, 50 DKK for 2028/);

  result = new Error("Request failed");
  await checkMembershipSubscriptions(client);
  await checkMembershipSubscriptions(client);
  assert.equal(posts.length, 3);
  assert.match(posts[2][1], /The subscription job failed: Request failed/);
});
