/**
 * Personal DM reminders for members stuck on a step, sent when they are likely to see them.
 * A daily sweep (runReminderSweep) also looks at every member, active or not, so members who
 * only read the server, and so never trigger a look, are reminded too.
 *
 * Any server activity (message, reaction, voice) schedules a look at that member 10-60 minutes
 * later, at most once per recheckHours. At that time the member must still be active; then their
 * onboarding status decides the step, and the shared DM record decides whether a reminder is due.
 * The DM never mentions their activity.
 *
 * The record is onboarding_dms/{discordId}, shared with the onboarding DMs:
 *   reminders.<step> = { count, lastAt, sentAt?, snoozedAt?, clickedAt?, dmFailedAt?, season? }
 *   lastBotDmAt      the newest DM from the bot of any kind (onboarding, reminder, admin outreach)
 *   companionJoinedAt funnel: first seen in the Companion club after a join_companion reminder
 *   renewedAt        funnel: first seen renewed after a renew_membership reminder that season
 * renew_membership comes back every year, so its entry carries the year being renewed (season);
 * an entry from an earlier season counts as no entry: its count and snooze start over.
 * Texts: packages/shared/reminderTexts.js, editable by admins on /admin/onboarding.
 * Claiming a reminder (count + 1, lastAt, lastBotDmAt, daily counter) happens in one transaction
 * before the send, so two instances cannot both send it; a failed send costs that reminder.
 */
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require("discord.js");
const shared = require("../../constants.json");
const { DEFAULTS, loadSettings } = require("./settings");
const { localParts, toMs, DAY_MS } = require("./pacing");
const { sendsOf } = require("./dmStats");
const { resolveReminderText } = require("../reminderTexts");
const { renewalSeason } = require("../membershipRenewal");

const COLLECTION = shared.firestore.onboardingDms || "onboarding_dms";
const DAILY_STATE = "dm_reminders_daily";
const SWEEP_STATE = "reminder_sweep";
// Between DMs in the sweep, so a burst of identical DMs does not look like spam to Discord.
const SWEEP_GAP_MS = 45 * 1000;
const PREFIX = "annrem:";
const DM_CLOSED = 50007;

/** Steps a reminder may be sent for, in the order they are checked. */
const REMINDER_STEPS = ["renew_membership", "link_zwift_id_channel", "link_zwift_id_join", "connect_intervals", "join_companion"];
const SEASONAL = new Set(["renew_membership"]);

const lastActivity = new Map();
const lastLooked = new Map();
const due = new Map();
let settingsSnapshot = DEFAULTS;

/**
 * The step to remind about, or null. inCompanion: true, false, or null when unknown.
 * renewalDue first: it is the only step with a deadline.
 */
function reminderStep(status, inCompanion, renewalDue = false) {
  if (!status?.inServer) return null;
  if (renewalDue) return "renew_membership";
  if (["link_zwift_id_channel", "link_zwift_id_join", "connect_intervals"].includes(status.nextStep)) return status.nextStep;
  if (status.verified && status.zwiftId && inCompanion === false) return "join_companion";
  return null;
}

/** A step's entry, or {} when it belongs to an earlier season of a seasonal step. */
function currentEntry(doc, step, season) {
  const entry = doc?.reminders?.[step] || {};
  return SEASONAL.has(step) && entry.season !== season ? {} : entry;
}

/** Whether a reminder for step may be sent to the member with this record. season: seasonal steps only. */
function decideReminder(doc, step, nowMs, cfg, season = null) {
  if (doc?.test) return { ok: false, reason: "test" };
  const entry = currentEntry(doc, step, season);
  if (entry.snoozedAt) return { ok: false, reason: "snoozed" };
  if ((entry.count || 0) >= cfg.maxPerStep) return { ok: false, reason: "max_per_step" };
  return memberBlocked(doc, nowMs, cfg) || { ok: true };
}

/** The checks that do not depend on the step: { ok: false, reason } when none may be sent, else null. */
function memberBlocked(doc, nowMs, cfg) {
  if (doc?.test) return { ok: false, reason: "test" };
  if (Object.values(doc?.steps || {}).some((row) => row?.dmFailedAt) || Object.values(doc?.reminders || {}).some((row) => row?.dmFailedAt)) {
    return { ok: false, reason: "dms_closed" };
  }
  const lastDm = Math.max(toMs(doc?.lastBotDmAt) || 0, ...sendsOf(doc).map((send) => send.at));
  if (nowMs - lastDm < cfg.minDaysSinceLastDm * DAY_MS) return { ok: false, reason: "recent_dm" };
  const lastReminder = Math.max(0, ...Object.values(doc?.reminders || {}).map((row) => toMs(row?.lastAt) || 0));
  if (nowMs - lastReminder < cfg.perMemberDays * DAY_MS) return { ok: false, reason: "recent_reminder" };
  return null;
}

function defaultRenewalYear(settings, now = new Date()) {
  return renewalSeason(now, settings?.tz || DEFAULTS.tz) ?? now.getUTCFullYear() + 1;
}

/**
 * The DM text for a step: the admin's text from /admin/onboarding when set, else the default.
 * renewalYear fills {year}; it defaults to the season's year, or next year outside the season (previews).
 */
function reminderText(step, settings = settingsSnapshot, renewalYear = defaultRenewalYear(settings)) {
  return resolveReminderText(step, settings?.dmReminders?.texts, {
    siteOrigin: shared.siteOrigin,
    zwiftIdChannelId: shared.discord.channels.zwiftId,
    renewalYear,
  });
}

function reminderButtons(step) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${PREFIX}done:${step}`).setStyle(ButtonStyle.Success).setLabel("Tak, det kigger jeg på").setEmoji("👍"),
    new ButtonBuilder().setCustomId(`${PREFIX}stop:${step}`).setStyle(ButtonStyle.Secondary).setLabel("Ikke nu").setEmoji("🔕"),
  )];
}

/** Server activity by a member. Cheap: memory only. */
function noteActivity(userId, nowMs = Date.now(), random = Math.random) {
  const id = String(userId);
  lastActivity.set(id, nowMs);
  const cfg = settingsSnapshot.dmReminders;
  // Only the reminders' own switch: turning bot announcements off leaves reminders running.
  if (!cfg.enabled || due.has(id)) return;
  if (nowMs - (lastLooked.get(id) || 0) < cfg.recheckHours * 60 * 60 * 1000) return;
  lastLooked.set(id, nowMs);
  const delayMin = cfg.delayMinMinutes + random() * (cfg.delayMaxMinutes - cfg.delayMinMinutes);
  due.set(id, nowMs + delayMin * 60 * 1000);
  // Bound memory on a busy server: forget looks older than the recheck window.
  if (lastLooked.size > 5000) {
    for (const [key, at] of lastLooked) if (nowMs - at > cfg.recheckHours * 60 * 60 * 1000) lastLooked.delete(key);
  }
}

/** Let these members be scheduled again on their next activity. */
function forgetLooks(ids) {
  for (const id of ids) lastLooked.delete(id);
}

/** Members whose look is due and who are still active: [{ id }]. Removes them from the schedule. */
function takeDue(nowMs, cfg) {
  const ready = [];
  for (const [id, at] of due) {
    if (at > nowMs) continue;
    due.delete(id);
    if (nowMs - (lastActivity.get(id) || 0) <= cfg.activeWithinMinutes * 60 * 1000) ready.push(id);
  }
  return ready;
}

function defaultDeps(client) {
  const { getOnboardingStatus } = require("../onboardingStatus");
  const { listCompanionIds } = require("./sources");
  const db = require("../firebase").db;
  return {
    db,
    now: () => new Date(),
    getStatus: (id) => getOnboardingStatus(client, id),
    inCompanion: async (zwiftId) => {
      const ids = await listCompanionIds(db);
      return ids.size ? ids.has(String(zwiftId)) : null;
    },
    fetchUser: (id) => client.users.fetch(id),
    renewalDue: (id, year) => require("../membershipRenewal").isRenewalDue(db, id, year),
    renewed: (id, year) => require("../membershipRenewal").hasRenewed(db, id, year),
    renewalCandidates: (year) => require("../membershipRenewal").listRenewalCandidates(db, year),
    listMembers: async () => {
      const guild = client.guilds.cache.get(shared.discord.guildId) || (await client.guilds.fetch(shared.discord.guildId));
      const cached = guild.members.cache;
      const members = cached.size === guild.memberCount ? cached : await guild.members.fetch();
      return [...members.values()].filter((m) => !m.user.bot).map((m) => ({ id: m.id, joinedAt: m.joinedTimestamp || 0 }));
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** Transaction: re-check and claim. Returns true when this instance may send. season: seasonal steps. */
async function claimReminder(db, id, step, now, settings, season = null) {
  const ref = db.collection(COLLECTION).doc(id);
  const dailyRef = db.collection("bot_state").doc(DAILY_STATE);
  const today = localParts(now, settings.tz).dateKey;
  return db.runTransaction(async (tx) => {
    const [snap, dailySnap] = [await tx.get(ref), await tx.get(dailyRef)];
    const doc = (snap.exists && snap.data()) || {};
    const daily = (dailySnap.exists && dailySnap.data()) || {};
    const sentToday = daily.dateKey === today ? daily.count || 0 : 0;
    if (sentToday >= settings.dmReminders.dailyCap) return false;
    if (!decideReminder(doc, step, now.getTime(), settings.dmReminders, season).ok) return false;
    const entry = currentEntry(doc, step, season);
    const claimed = { count: (entry.count || 0) + 1, lastAt: now };
    // A new season clears last season's buttons, so its snooze does not stop this one.
    if (SEASONAL.has(step)) Object.assign(claimed, { season, snoozedAt: entry.snoozedAt || null, clickedAt: entry.clickedAt || null });
    tx.set(ref, {
      reminders: { [step]: claimed },
      lastBotDmAt: now,
    }, { merge: true });
    tx.set(dailyRef, { dateKey: today, count: sentToday + 1 }, { merge: true });
    return true;
  });
}

/**
 * Look at one member and send a reminder if one is due. Returns the outcome, for logs and tests.
 * allow(step): false sends nothing for that step (the sweep holds some members back).
 */
async function maybeRemind(id, { deps, settings, allow = null }) {
  const status = await deps.getStatus(id);
  if (!status?.inServer) return "not_in_server";
  const inCompanion = status.verified && status.zwiftId ? await deps.inCompanion(status.zwiftId) : null;
  const ref = deps.db.collection(COLLECTION).doc(id);
  if (inCompanion === true) {
    // Funnel: count the Companion join once, and only for members we reminded.
    const snap = await ref.get();
    const doc = (snap.exists && snap.data()) || {};
    if (doc.reminders?.join_companion && !doc.companionJoinedAt) await ref.set({ companionJoinedAt: deps.now() }, { merge: true });
  }
  const now = deps.now();
  const season = settings.dmReminders.renewalEnabled ? renewalSeason(now, settings.tz) : null;
  let renewalDue = season != null && deps.renewalDue ? await deps.renewalDue(id, season) : false;
  if (season != null) {
    const snap = await ref.get();
    const doc = (snap.exists && snap.data()) || {};
    const entry = currentEntry(doc, "renew_membership", season);
    // Snoozed or used up this season: let the other steps have their turn.
    if (entry.snoozedAt || (entry.count || 0) >= settings.dmReminders.maxPerStep) renewalDue = false;
    // Funnel: paid for the season after this season's reminder, snoozed or not.
    if (!renewalDue && entry.lastAt && (toMs(doc.renewedAt) || 0) < toMs(entry.lastAt) && deps.renewed && (await deps.renewed(id, season))) {
      await ref.set({ renewedAt: now }, { merge: true });
    }
  }
  const step = reminderStep(status, inCompanion, renewalDue);
  if (!step || (allow && !allow(step))) return "nothing_due";
  const stepSeason = SEASONAL.has(step) ? season : null;
  if (!(await claimReminder(deps.db, id, step, now, settings, stepSeason))) return "not_due";
  try {
    const user = await deps.fetchUser(id);
    await user.send({ content: reminderText(step, settings, season ?? undefined), components: reminderButtons(step) });
  } catch (error) {
    if (error?.code === DM_CLOSED) {
      await ref.set({ reminders: { [step]: { dmFailedAt: now } } }, { merge: true });
      return "dm_closed";
    }
    console.warn(`DM reminder to ${id} failed:`, error?.message || error);
    return "error";
  }
  // lastAt is a claim. Only a successful Discord send can supply conversation context.
  try {
    await ref.set({ reminders: { [step]: { sentAt: deps.now() } } }, { merge: true });
  } catch (error) {
    console.warn("Could not record reminder delivery:", error?.message || error);
  }
  return `sent:${step}`;
}

/** Minute tick: look at members whose delay has passed. */
async function processDue(client, { deps } = {}) {
  const d = deps || defaultDeps(client);
  const settings = await (d.loadSettings || loadSettings)(d.db);
  settingsSnapshot = settings;
  if (!settings.dmReminders.enabled) {
    forgetLooks([...due.keys()]);
    due.clear();
    return [];
  }
  const ready = takeDue(d.now().getTime(), settings.dmReminders);
  if (!ready.length) return [];
  // /announcer_pause pauses reminders too. The skipped members are looked at again on their next
  // activity after a resume, instead of waiting out recheckHours.
  const stateSnap = await d.db.collection("bot_state").doc("announcer").get();
  if (stateSnap.exists && stateSnap.data()?.paused) {
    forgetLooks(ready);
    return [];
  }
  const outcomes = [];
  for (const id of ready) {
    try {
      const outcome = await maybeRemind(id, { deps: d, settings });
      outcomes.push({ id, outcome });
      if (outcome.startsWith("sent")) console.log(`🔔 DM reminder ${outcome} to ${id}`);
    } catch (error) {
      console.warn(`DM reminder check for ${id} failed:`, error?.message || error);
    }
  }
  return outcomes;
}

let sweeping = false;
let membersBlockedUntil = 0;

// Only retry the read, before claiming the day or sending any DMs.
async function loadSweepMembers(d) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await d.listMembers();
    } catch (error) {
      const seconds = error?.data?.retry_after;
      if (error?.data?.opcode !== 8 || !Number.isFinite(seconds) || seconds <= 0) throw error;
      const delay = Math.ceil(seconds * 1000);
      membersBlockedUntil = d.now().getTime() + delay;
      // Leave longer waits and repeated limits to the minute tick.
      if (attempt || delay >= 60000) {
        console.warn("Reminder sweep deferred by Discord for", seconds, "seconds");
        return null;
      }
      await d.sleep(delay);
      membersBlockedUntil = 0;
    }
  }
}

async function isPaused(db) {
  const snap = await db.collection("bot_state").doc("announcer").get();
  return snap.exists && !!snap.data()?.paused;
}

/** Claims today's sweep (one instance, once a day). True when this instance should run it. */
async function claimSweep(db, dateKey) {
  const ref = db.collection("bot_state").doc(SWEEP_STATE);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.data()?.lastRunDate === dateKey) return false;
    tx.set(ref, { lastRunDate: dateKey }, { merge: true });
    return true;
  });
}

async function sentToday(db, dateKey) {
  const snap = await db.collection("bot_state").doc(DAILY_STATE).get();
  const daily = (snap.exists && snap.data()) || {};
  return daily.dateKey === dateKey ? daily.count || 0 : 0;
}

/**
 * Minute tick: once a day at sweepHour, look at every member, active or not, and send the reminder
 * that is due, within the usual limits (per-member spacing, max per step, snooze, recent DMs,
 * daily cap). Order: members due to renew first in the renewal season, then the newest members.
 * Members whose DM record rules out any DM today are skipped before the costlier status read.
 * Unpaid members without a linked Zwift ID who joined more than sweepUnverifiedJoinedWithinDays
 * ago are left to the activity reminders. DMs are spaced SWEEP_GAP_MS apart. The sweep stops at
 * the daily cap, at local midnight, and when reminders or the round are switched off or paused;
 * the rest wait for later days. The day is claimed only once members are loaded, so a failed load
 * is retried on the next tick. Not awaited by the tick: it can take a while.
 */
async function runReminderSweep(client, { deps } = {}) {
  if (sweeping) return null;
  sweeping = true;
  try {
    const d = deps || defaultDeps(client);
    const settings = await (d.loadSettings || loadSettings)(d.db);
    const cfg = settings.dmReminders;
    if (!cfg.enabled || !cfg.sweepEnabled) return null;
    const now = d.now();
    const local = localParts(now, settings.tz);
    if (now.getTime() < membersBlockedUntil || local.hour !== cfg.sweepHour) return null;
    if (await isPaused(d.db)) return null;
    const sweepDone = await d.db.collection("bot_state").doc(SWEEP_STATE).get();
    if (sweepDone.exists && sweepDone.data()?.lastRunDate === local.dateKey) return null;

    // Load before claiming: a failed load leaves the day unclaimed, so the next tick retries.
    const season = cfg.renewalEnabled ? renewalSeason(now, settings.tz) : null;
    const renewing = new Set(season != null ? await d.renewalCandidates(season) : []);
    const members = await loadSweepMembers(d);
    if (!members) return null;
    members.sort((a, b) =>
      Number(renewing.has(b.id)) - Number(renewing.has(a.id)) || b.joinedAt - a.joinedAt);
    const recentJoinMs = now.getTime() - cfg.sweepUnverifiedJoinedWithinDays * DAY_MS;
    if (!(await claimSweep(d.db, local.dateKey))) return null;

    const outcomes = [];
    let skipped = 0;
    let stopped = null;
    for (const { id, joinedAt } of members) {
      // Re-checked for every member: the sweep runs for many minutes, past midnight even.
      if (localParts(d.now(), settings.tz).dateKey !== local.dateKey) { stopped = "new_day"; break; }
      if ((await sentToday(d.db, local.dateKey)) >= cfg.dailyCap) { stopped = "daily_cap"; break; }
      const current = await (d.loadSettings || loadSettings)(d.db);
      if (!current.dmReminders.enabled || !current.dmReminders.sweepEnabled) { stopped = "switched_off"; break; }
      if (await isPaused(d.db)) { stopped = "paused"; break; }
      try {
        const snap = await d.db.collection(COLLECTION).doc(id).get();
        if (memberBlocked((snap.exists && snap.data()) || {}, d.now().getTime(), cfg)) {
          skipped += 1;
          continue;
        }
        const allow = (step) => step !== "link_zwift_id_channel" || joinedAt >= recentJoinMs;
        const outcome = await maybeRemind(id, { deps: d, settings, allow });
        outcomes.push({ id, outcome });
        if (outcome.startsWith("sent")) {
          console.log(`🔔 Reminder sweep ${outcome} to ${id}`);
          await d.sleep(SWEEP_GAP_MS);
        }
      } catch (error) {
        console.warn(`Reminder sweep check for ${id} failed:`, error?.message || error);
      }
    }
    const sent = outcomes.filter((row) => row.outcome.startsWith("sent")).length;
    console.log(`🔔 Reminder sweep: ${sent} sent, ${outcomes.length} looked at, ${skipped} skipped on their DM record${stopped ? `; stopped: ${stopped}` : ""}`);
    return outcomes;
  } finally {
    sweeping = false;
  }
}

/** The 👍 / 🔕 buttons on a reminder DM. */
async function handleReminderInteraction(interaction, deps) {
  const db = deps?.db || require("../firebase").db;
  const [, action, step] = interaction.customId.split(":");
  const field = action === "stop" ? "snoozedAt" : "clickedAt";
  await db.collection(COLLECTION).doc(String(interaction.user.id)).set({ reminders: { [step]: { [field]: new Date() } } }, { merge: true });
  const reply = action === "stop"
    ? "Forstået 🔕 Jeg minder dig ikke om det her igen. Skriv til mig, hvis du får brug for hjælp."
    : "Super 👍 Skriv til mig her, hvis du går i stå undervejs.";
  await interaction.update({ components: [] });
  await interaction.followUp({ content: reply });
}

function isReminderInteraction(interaction) {
  return interaction.isButton() && interaction.customId.startsWith(PREFIX);
}

/** For tests: forget the in-memory schedule. */
function resetSchedule() {
  membersBlockedUntil = 0;
  lastActivity.clear();
  lastLooked.clear();
  due.clear();
}

module.exports = {
  REMINDER_STEPS,
  reminderStep,
  decideReminder,
  reminderText,
  noteActivity,
  takeDue,
  maybeRemind,
  processDue,
  runReminderSweep,
  claimReminder,
  handleReminderInteraction,
  isReminderInteraction,
  resetSchedule,
  COLLECTION,
};
