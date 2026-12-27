const test = require("node:test");
const assert = require("node:assert/strict");
const { fakeDb } = require("./testDb");
const { reminderStep, decideReminder, reminderText, noteActivity, takeDue, processDue, runReminderSweep, resetSchedule, REMINDER_STEPS, COLLECTION } = require("./dmReminders");
const { DEFAULTS } = require("./settings");

const NOW = new Date("2026-10-29T11:00:00Z");
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const CFG = DEFAULTS.dmReminders;
const ago = (days) => new Date(NOW.getTime() - days * DAY);

test("the step: onboarding's next step first, then the Companion club for verified members", () => {
  assert.equal(reminderStep({ inServer: true, nextStep: "link_zwift_id_channel" }, null), "link_zwift_id_channel");
  assert.equal(reminderStep({ inServer: true, nextStep: "connect_intervals", verified: true, zwiftId: "1" }, false), "connect_intervals");
  assert.equal(reminderStep({ inServer: true, nextStep: "become_club_member", verified: true, zwiftId: "1" }, false), "join_companion");
  assert.equal(reminderStep({ inServer: true, nextStep: "done", verified: true, zwiftId: "1" }, true), null);
  assert.equal(reminderStep({ inServer: true, nextStep: "done", verified: true, zwiftId: "1" }, null), null);
  assert.equal(reminderStep({ inServer: true, nextStep: "meet_verification" }, null), null);
  assert.equal(reminderStep({ inServer: false }, false), null);
});

test("every reminder step has a text that never mentions the member's activity", () => {
  for (const step of REMINDER_STEPS) {
    const text = reminderText(step);
    assert.ok(text, step);
    assert.doesNotMatch(text, /aktiv|online|så dig/i);
  }
});

test("limits: recent DMs, per-member spacing, max per step, snooze, closed DMs and test users", () => {
  const ok = (doc, step = "join_companion") => decideReminder(doc, step, NOW.getTime(), CFG);
  assert.equal(ok({}).ok, true);
  assert.equal(ok({ steps: { link_zwift_id_channel: { sentAt: ago(3) } } }).reason, "recent_dm");
  assert.equal(ok({ lastBotDmAt: ago(2) }).reason, "recent_dm");
  assert.equal(ok({ steps: { link_zwift_id_channel: { sentAt: ago(8) } } }).ok, true);
  assert.equal(ok({ reminders: { connect_intervals: { lastAt: ago(10), count: 1 } } }).reason, "recent_reminder");
  assert.equal(ok({ reminders: { join_companion: { lastAt: ago(30), count: 3 } } }).reason, "max_per_step");
  assert.equal(ok({ reminders: { join_companion: { lastAt: ago(30), count: 1, snoozedAt: ago(29) } } }).reason, "snoozed");
  assert.equal(ok({ steps: { join: { dmFailedAt: ago(40) } } }).reason, "dms_closed");
  assert.equal(ok({ test: true }).reason, "test");
});

test("activity schedules one look 10-60 minutes later; only members still active are taken", () => {
  resetSchedule();
  const t0 = NOW.getTime();
  noteActivity("a", t0, () => 0); // 10 minutes
  noteActivity("b", t0, () => 1); // 60 minutes
  noteActivity("a", t0 + MIN, () => 1); // already scheduled: no second look
  assert.deepEqual(takeDue(t0 + 9 * MIN, CFG), []);
  assert.deepEqual(takeDue(t0 + 11 * MIN, CFG), ["a"]);
  // b went quiet: by the time its look is due, its last activity is an hour old.
  assert.deepEqual(takeDue(t0 + 61 * MIN, CFG), []);
  // a was looked at; more activity soon after does not schedule another look.
  noteActivity("a", t0 + 20 * MIN, () => 0);
  assert.deepEqual(takeDue(t0 + 40 * MIN, CFG), []);
});

function setup({ status, inCompanion = null, sendError = null, renewalDue } = {}) {
  resetSchedule();
  const db = fakeDb();
  const sent = [];
  let clock = NOW.getTime();
  const deps = {
    db,
    now: () => new Date(clock),
    getStatus: async () => status,
    inCompanion: async () => inCompanion,
    fetchUser: async (id) => ({ send: async (payload) => { if (sendError) throw sendError; sent.push({ id, payload }); } }),
  };
  if (renewalDue) deps.renewalDue = renewalDue;
  return { db, sent, deps, advance: (ms) => { clock += ms; }, elapsed: () => clock - NOW.getTime() };
}

const UNLINKED = { inServer: true, verified: false, nextStep: "link_zwift_id_channel" };

test("a due look sends the reminder with buttons and records it in the shared DM record", async () => {
  const { db, sent, deps, advance } = setup({ status: UNLINKED });
  noteActivity("42", NOW.getTime(), () => 0);
  advance(11 * MIN);
  const outcomes = await processDue(null, { deps });
  assert.deepEqual(outcomes, [{ id: "42", outcome: "sent:link_zwift_id_channel" }]);
  assert.equal(sent[0].payload.content, [
    "👋 Hej!",
    "Har du tid til at linke dit Zwift ID nu? Så bliver du ✅ **Verificeret Medlem** og får adgang til flere funktioner på Discord og hjemmesiden.",
    "Send mig dit **Zwift ID eller dit Zwift-navn** her i chatten, så hjælper jeg dig videre.",
  ].join("\n\n"));
  const ids = sent[0].payload.components[0].components.map((button) => button.data.custom_id);
  assert.deepEqual(ids, ["annrem:done:link_zwift_id_channel", "annrem:stop:link_zwift_id_channel"]);
  const doc = db.docs.get(`${COLLECTION}/42`);
  assert.equal(doc.reminders.link_zwift_id_channel.count, 1);
  assert.deepEqual(doc.reminders.link_zwift_id_channel.sentAt, deps.now());
  assert.ok(doc.lastBotDmAt);
  assert.equal(db.docs.get("bot_state/dm_reminders_daily").count, 1);
});

test("nothing is sent while paused, or once the daily cap is reached", async () => {
  const paused = setup({ status: UNLINKED });
  paused.db.docs.set("bot_state/announcer", { paused: true });
  noteActivity("1", NOW.getTime(), () => 0);
  paused.advance(11 * MIN);
  assert.deepEqual(await processDue(null, { deps: paused.deps }), []);

  const capped = setup({ status: UNLINKED });
  capped.db.docs.set("bot_state/dm_reminders_daily", { dateKey: "2026-10-29", count: CFG.dailyCap });
  noteActivity("2", NOW.getTime(), () => 0);
  capped.advance(11 * MIN);
  assert.deepEqual(await processDue(null, { deps: capped.deps }), [{ id: "2", outcome: "not_due" }]);
  assert.equal(capped.sent.length, 0);
});

test("closed DMs are recorded so the member is not tried again", async () => {
  const { db, deps, advance } = setup({ status: UNLINKED, sendError: Object.assign(new Error("Cannot send"), { code: 50007 }) });
  noteActivity("7", NOW.getTime(), () => 0);
  advance(11 * MIN);
  assert.deepEqual(await processDue(null, { deps }), [{ id: "7", outcome: "dm_closed" }]);
  const doc = db.docs.get(`${COLLECTION}/7`);
  assert.ok(doc.reminders.link_zwift_id_channel.dmFailedAt);
  assert.equal(doc.reminders.link_zwift_id_channel.sentAt, undefined);
  assert.equal(decideReminder(doc, "join_companion", NOW.getTime() + 60 * DAY, CFG).reason, "dms_closed");
});

test("a member found in the Companion club after a reminder is counted as converted", async () => {
  const status = { inServer: true, verified: true, zwiftId: "123", nextStep: "done" };
  const { db, deps, advance } = setup({ status, inCompanion: true });
  db.docs.set(`${COLLECTION}/9`, { reminders: { join_companion: { count: 1, lastAt: new Date(NOW.getTime() - 20 * DAY) } } });
  noteActivity("9", NOW.getTime(), () => 0);
  advance(11 * MIN);
  assert.deepEqual(await processDue(null, { deps }), [{ id: "9", outcome: "nothing_due" }]);
  assert.ok(db.docs.get(`${COLLECTION}/9`).companionJoinedAt);
});

test("an admin's text replaces the default; an empty one falls back", () => {
  const settings = { dmReminders: { texts: { join_companion: "  Hej! Kom med i Companion-klubben.  ", connect_intervals: "   " } } };
  assert.equal(reminderText("join_companion", settings), "Hej! Kom med i Companion-klubben.");
  assert.match(reminderText("connect_intervals", settings), /DZR Coach/);
  assert.match(reminderText("link_zwift_id_join", settings), /\/join\/zwift-id/);
  assert.equal(reminderText("unknown_step", settings), null);
});

test("turning bot announcements off leaves DM reminders running", async () => {
  const { sent, deps, advance } = setup({ status: UNLINKED });
  deps.loadSettings = async () => ({ ...DEFAULTS, enabled: false });
  await processDue(null, { deps }); // takes the settings snapshot noteActivity reads
  noteActivity("11", NOW.getTime(), () => 0);
  advance(11 * MIN);
  assert.deepEqual(await processDue(null, { deps }), [{ id: "11", outcome: "sent:link_zwift_id_channel" }]);
  assert.equal(sent.length, 1);
});

test("a member skipped while paused is looked at again on their next activity after a resume", async () => {
  const { db, sent, deps, advance } = setup({ status: UNLINKED });
  deps.loadSettings = async () => DEFAULTS;
  db.docs.set("bot_state/announcer", { paused: true });
  noteActivity("12", NOW.getTime(), () => 0);
  advance(11 * MIN);
  assert.deepEqual(await processDue(null, { deps }), []);

  db.docs.set("bot_state/announcer", { paused: false });
  noteActivity("12", deps.now().getTime(), () => 0);
  advance(11 * MIN);
  assert.deepEqual(await processDue(null, { deps }), [{ id: "12", outcome: "sent:link_zwift_id_channel" }]);
  assert.equal(sent.length, 1);
});

const DEC = new Date("2026-12-20T11:00:00Z");
const CLUB = { inServer: true, verified: true, zwiftId: "123", nextStep: "connect_intervals" };

function seasonSetup(renewal) {
  const ctx = setup({ status: CLUB, renewalDue: async (id, year) => renewal(id, year) });
  ctx.deps.now = () => new Date(DEC.getTime() + ctx.elapsed());
  ctx.deps.loadSettings = async () => DEFAULTS;
  return ctx;
}

async function look(ctx, id) {
  noteActivity(id, ctx.deps.now().getTime(), () => 0);
  ctx.advance(11 * MIN);
  return processDue(null, { deps: ctx.deps });
}

test("the step: renewal comes before every other step", () => {
  assert.equal(reminderStep({ inServer: true, nextStep: "link_zwift_id_channel" }, null, true), "renew_membership");
  assert.equal(reminderStep({ inServer: true, nextStep: "done", verified: true, zwiftId: "1" }, false, true), "renew_membership");
  assert.equal(reminderStep({ inServer: false }, null, true), null);
});

test("in season, a member due for renewal gets the renewal DM for the coming year", async () => {
  const years = [];
  const ctx = seasonSetup((id, year) => { years.push(year); return true; });
  assert.deepEqual(await look(ctx, "20"), [{ id: "20", outcome: "sent:renew_membership" }]);
  assert.deepEqual(years, [2027]);
  assert.match(ctx.sent[0].payload.content, /medlemskab for 2027/);
  assert.doesNotMatch(ctx.sent[0].payload.content, /\{year\}/);
  const entry = ctx.db.docs.get(`${COLLECTION}/20`).reminders.renew_membership;
  assert.equal(entry.season, 2027);
  assert.equal(entry.count, 1);
});

test("renewal is not checked out of season or when switched off", async () => {
  let asked = 0;
  const off = seasonSetup(() => { asked += 1; return true; });
  off.deps.loadSettings = async () => ({ ...DEFAULTS, dmReminders: { ...DEFAULTS.dmReminders, renewalEnabled: false } });
  assert.deepEqual(await look(off, "21"), [{ id: "21", outcome: "sent:connect_intervals" }]);

  const october = setup({ status: CLUB, renewalDue: async () => { asked += 1; return true; } });
  october.deps.loadSettings = async () => DEFAULTS;
  assert.deepEqual(await look(october, "22"), [{ id: "22", outcome: "sent:connect_intervals" }]);
  assert.equal(asked, 0);
});

test("last season's count and snooze do not carry over; this season's do", () => {
  const nowMs = DEC.getTime();
  const old = { reminders: { renew_membership: { season: 2026, count: 3, lastAt: ago(330), snoozedAt: ago(330) } } };
  assert.equal(decideReminder(old, "renew_membership", nowMs, CFG, 2027).ok, true);
  const snoozed = { reminders: { renew_membership: { season: 2027, count: 1, lastAt: ago(-30), snoozedAt: ago(-31) } } };
  assert.equal(decideReminder(snoozed, "renew_membership", nowMs, CFG, 2027).reason, "snoozed");
});

test("a new season's claim starts the count over and clears last season's buttons", async () => {
  const ctx = seasonSetup(() => true);
  ctx.db.docs.set(`${COLLECTION}/23`, { reminders: { renew_membership: { season: 2026, count: 3, lastAt: new Date("2026-01-10T12:00:00Z"), snoozedAt: new Date("2026-01-11T12:00:00Z") } } });
  assert.deepEqual(await look(ctx, "23"), [{ id: "23", outcome: "sent:renew_membership" }]);
  const entry = ctx.db.docs.get(`${COLLECTION}/23`).reminders.renew_membership;
  assert.equal(entry.count, 1);
  assert.equal(entry.season, 2027);
  assert.equal(entry.snoozedAt, null);
});

test("a member who renews after this season's reminder is counted as converted", async () => {
  const ctx = seasonSetup(() => false);
  ctx.deps.renewed = async () => true;
  ctx.db.docs.set(`${COLLECTION}/24`, { reminders: { renew_membership: { season: 2027, count: 1, lastAt: new Date("2026-12-05T12:00:00Z") } } });
  await look(ctx, "24");
  assert.ok(ctx.db.docs.get(`${COLLECTION}/24`).renewedAt);
});

test("a member who snoozed this season's renewal reminder gets the other steps again", async () => {
  const ctx = seasonSetup(() => true);
  ctx.db.docs.set(`${COLLECTION}/25`, { reminders: { renew_membership: { season: 2027, count: 1, lastAt: new Date("2026-12-01T12:00:00Z"), snoozedAt: new Date("2026-12-01T12:05:00Z") } } });
  assert.deepEqual(await look(ctx, "25"), [{ id: "25", outcome: "sent:connect_intervals" }]);
});

// 18:00 in Copenhagen on 20 December 2026.
const SWEEP_AT = new Date("2026-12-20T17:00:00Z");
const daysBefore = (days) => SWEEP_AT.getTime() - days * DAY;

/** statuses: id -> onboarding status; members: [{ id, joinedAt }] in any order. */
function sweepSetup({ statuses = {}, members, renewing = [], settings = DEFAULTS } = {}) {
  const ctx = setup({});
  ctx.deps.getStatus = async (id) => statuses[id] || { inServer: true, verified: true, zwiftId: "1", nextStep: "done" };
  ctx.deps.inCompanion = async () => true;
  ctx.deps.renewalDue = async (id) => renewing.includes(id);
  ctx.deps.renewalCandidates = async () => renewing;
  ctx.deps.listMembers = async () => members || Object.keys(statuses).map((id) => ({ id, joinedAt: daysBefore(10) }));
  ctx.deps.now = () => new Date(SWEEP_AT.getTime() + ctx.elapsed());
  ctx.deps.loadSettings = async () => settings;
  ctx.slept = [];
  ctx.deps.sleep = async (ms) => { ctx.slept.push(ms); };
  return ctx;
}

const sentSteps = (outcomes) => outcomes.filter((row) => row.outcome.startsWith("sent")).map((row) => `${row.id}:${row.outcome.slice(5)}`);

test("the daily sweep reminds members who were never active, every step, spaced out, once a day", async () => {
  const ctx = sweepSetup({
    statuses: { a: UNLINKED, b: CLUB, c: { inServer: true, verified: true, zwiftId: "1", nextStep: "done" } },
    renewing: ["c"],
  });
  const outcomes = await runReminderSweep(null, { deps: ctx.deps });
  assert.deepEqual(sentSteps(outcomes).sort(), ["a:link_zwift_id_channel", "b:connect_intervals", "c:renew_membership"]);
  assert.equal(ctx.slept.length, 3);
  assert.equal(await runReminderSweep(null, { deps: ctx.deps }), null);
  assert.equal(ctx.sent.length, 3);
});

test("the sweep goes renewals first, then the newest members, and stops at the daily cap", async () => {
  const ctx = sweepSetup({
    statuses: { old: CLUB, renew: CLUB, fresh: CLUB },
    members: [{ id: "old", joinedAt: daysBefore(400) }, { id: "renew", joinedAt: daysBefore(800) }, { id: "fresh", joinedAt: daysBefore(5) }],
    renewing: ["renew"],
  });
  ctx.db.docs.set("bot_state/dm_reminders_daily", { dateKey: "2026-12-20", count: CFG.dailyCap - 2 });
  const outcomes = await runReminderSweep(null, { deps: ctx.deps });
  assert.deepEqual(sentSteps(outcomes), ["renew:renew_membership", "fresh:connect_intervals"]);
});

test("unpaid members without a Zwift ID who joined long ago are left to the activity reminders", async () => {
  const paidNoZwift = { inServer: true, verified: false, nextStep: "link_zwift_id_join" };
  const ctx = sweepSetup({
    statuses: { longAgo: UNLINKED, recent: UNLINKED, paidLongAgo: paidNoZwift },
    members: [{ id: "longAgo", joinedAt: daysBefore(200) }, { id: "recent", joinedAt: daysBefore(30) }, { id: "paidLongAgo", joinedAt: daysBefore(200) }],
  });
  const outcomes = await runReminderSweep(null, { deps: ctx.deps });
  assert.deepEqual(sentSteps(outcomes).sort(), ["paidLongAgo:link_zwift_id_join", "recent:link_zwift_id_channel"]);
  assert.deepEqual(outcomes.find((row) => row.id === "longAgo"), { id: "longAgo", outcome: "nothing_due" });
});

test("the sweep skips members whose DM record rules out a DM before reading their status", async () => {
  const looked = [];
  const ctx = sweepSetup({ statuses: { recent: CLUB, closed: CLUB, ok: CLUB } });
  const getStatus = ctx.deps.getStatus;
  ctx.deps.getStatus = async (id) => { looked.push(id); return getStatus(id); };
  ctx.db.docs.set(`${COLLECTION}/recent`, { lastBotDmAt: new Date("2026-12-18T12:00:00Z") });
  ctx.db.docs.set(`${COLLECTION}/closed`, { reminders: { join_companion: { dmFailedAt: new Date("2026-01-01T12:00:00Z") } } });
  assert.deepEqual(sentSteps(await runReminderSweep(null, { deps: ctx.deps })), ["ok:connect_intervals"]);
  assert.deepEqual(looked, ["ok"]);
});

test("the sweep runs only at its hour, unpaused and switched on; out of season it has no renewals", async () => {
  const early = sweepSetup({ statuses: { a: CLUB } });
  early.deps.now = () => new Date("2026-12-20T15:00:00Z");
  assert.equal(await runReminderSweep(null, { deps: early.deps }), null);

  const paused = sweepSetup({ statuses: { a: CLUB } });
  paused.db.docs.set("bot_state/announcer", { paused: true });
  assert.equal(await runReminderSweep(null, { deps: paused.deps }), null);

  const off = sweepSetup({ statuses: { a: CLUB }, settings: { ...DEFAULTS, dmReminders: { ...DEFAULTS.dmReminders, sweepEnabled: false } } });
  assert.equal(await runReminderSweep(null, { deps: off.deps }), null);

  const summer = sweepSetup({ statuses: { a: CLUB }, renewing: ["a"] });
  summer.deps.now = () => new Date("2026-07-20T16:00:00Z");
  assert.deepEqual(sentSteps(await runReminderSweep(null, { deps: summer.deps })), ["a:connect_intervals"]);
});

test("a member who snoozed or used up the renewal reminders still counts as renewed; not paying does not", async () => {
  const used = seasonSetup(() => true);
  used.deps.renewed = async () => true;
  used.db.docs.set(`${COLLECTION}/40`, { reminders: { renew_membership: { season: 2027, count: 3, lastAt: new Date("2026-12-05T12:00:00Z") } } });
  await look(used, "40");
  assert.ok(used.db.docs.get(`${COLLECTION}/40`).renewedAt);

  const pending = seasonSetup(() => false);
  pending.deps.renewed = async () => false;
  pending.db.docs.set(`${COLLECTION}/41`, { reminders: { renew_membership: { season: 2027, count: 1, lastAt: new Date("2026-12-05T12:00:00Z") } } });
  await look(pending, "41");
  assert.equal(pending.db.docs.get(`${COLLECTION}/41`).renewedAt, undefined);
});

test("a failed member load leaves the day unclaimed, so the next tick retries", async () => {
  const ctx = sweepSetup({ statuses: { a: CLUB } });
  const listMembers = ctx.deps.listMembers;
  ctx.deps.listMembers = async () => { throw new Error("GuildMembersTimeout"); };
  await assert.rejects(runReminderSweep(null, { deps: ctx.deps }));
  ctx.deps.listMembers = listMembers;
  assert.deepEqual(sentSteps(await runReminderSweep(null, { deps: ctx.deps })), ["a:connect_intervals"]);
});

test("a pause or switch-off during the sweep stops it before the next DM", async () => {
  const paused = sweepSetup({ statuses: { a: CLUB, b: CLUB } });
  paused.deps.sleep = async () => { paused.db.docs.set("bot_state/announcer", { paused: true }); };
  assert.equal(sentSteps(await runReminderSweep(null, { deps: paused.deps })).length, 1);

  const off = sweepSetup({ statuses: { a: CLUB, b: CLUB } });
  const offSettings = { ...DEFAULTS, dmReminders: { ...DEFAULTS.dmReminders, enabled: false } };
  let turnedOff = false;
  off.deps.loadSettings = async () => (turnedOff ? offSettings : DEFAULTS);
  off.deps.sleep = async () => { turnedOff = true; };
  assert.equal(sentSteps(await runReminderSweep(null, { deps: off.deps })).length, 1);
});

test("a sweep still running at local midnight stops, leaving the new day's cap alone", async () => {
  const late = { ...DEFAULTS, dmReminders: { ...DEFAULTS.dmReminders, sweepHour: 23 } };
  const ctx = sweepSetup({ statuses: { a: CLUB, b: CLUB }, settings: late });
  const start = new Date("2026-12-20T22:59:00Z").getTime(); // 23:59 in Copenhagen
  ctx.deps.now = () => new Date(start + ctx.elapsed());
  ctx.deps.sleep = async () => { ctx.advance(2 * MIN); };
  assert.equal(sentSteps(await runReminderSweep(null, { deps: ctx.deps })).length, 1);
  assert.equal(ctx.db.docs.get("bot_state/dm_reminders_daily").dateKey, "2026-12-20");
});

test("opcode 8 waits once before claiming the sweep and never retries a DM", async () => {
  const { deps } = sweepSetup({ statuses: { a: CLUB } });
  const list = deps.listMembers;
  let reads = 0;
  deps.listMembers = async () => {
    if (++reads === 1) throw { data: { opcode: 8, retry_after: 16.077 } };
    return list();
  };
  deps.sleep = async ms => {
    if (reads === 1) {
      assert.ok(ms >= 16077 && ms <= 16078);
      assert.equal(await runReminderSweep(null, { deps }), null);
    }
  };
  assert.deepEqual(sentSteps(await runReminderSweep(null, { deps })), ["a:connect_intervals"]);
  assert.equal(await runReminderSweep(null, { deps }), null);
  assert.equal(reads, 2);
});

test("repeated gateway limits defer the next tick without claiming the day", async () => {
  const { deps, slept } = sweepSetup({ statuses: { a: CLUB } });
  const list = deps.listMembers;
  deps.listMembers = async () => { throw { data: { opcode: 8, retry_after: 2 } }; };
  assert.equal(await runReminderSweep(null, { deps }), null);
  assert.deepEqual(slept, [2000]);
  deps.listMembers = list;
  assert.equal(await runReminderSweep(null, { deps }), null);
  deps.now = () => new Date(+SWEEP_AT + 61000);
  assert.deepEqual(sentSteps(await runReminderSweep(null, { deps })), ["a:connect_intervals"]);
});
