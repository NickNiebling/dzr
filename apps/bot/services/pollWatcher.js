/**
 * Watches Discord's built-in polls for members. The member gets a DM when an answer reaches their
 * threshold, and another if it drops below it again. A watch ends with its poll.
 *
 * Polls are read through REST every five minutes. discord.js keeps the last known
 * count when an answer falls to zero votes, so its cached Poll objects cannot be trusted here.
 */
const { ChannelType, RESTJSONErrorCodes: DiscordError, Routes } = require("discord.js");
const { reportRecurringError } = require("./recurringError");
const { createTurnQueue } = require("./turnQueue");

const COLLECTION = "poll_watches";
const MAX_WATCHES_PER_MEMBER = 10;
const CHECK_INTERVAL_MS = 5 * 60_000;
const TICK_SLACK_MS = 30_000; // The minute ticks drift a little; do not slip to the sixth one.
const VOTERS_PER_PAGE = 100;
const MAX_MESSAGE_LENGTH = 2000;
const UNREACHABLE = new Set([
  DiscordError.UnknownChannel, DiscordError.UnknownMessage, DiscordError.UnknownMember,
  DiscordError.UnknownUser, DiscordError.MissingAccess, DiscordError.MissingPermissions,
]);

function parseMessageLink(link) {
  const match = /^<?https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)\/?>?$/.exec(String(link).trim());
  return match && { guildId: match[1], channelId: match[2], messageId: match[3] };
}

function hasExpired(poll, now) {
  return poll.expiry && Date.parse(poll.expiry) <= now;
}

function readAnswers(poll) {
  const counts = new Map(poll.results.answer_counts.map(({ id, count }) => [id, count]));
  return poll.answers.map(({ answer_id: id, poll_media: media }) => ({
    id,
    text: media?.text || media?.emoji?.name || `Mulighed ${id}`,
    count: counts.get(id) || 0, // Discord leaves out answers without votes.
  }));
}

const escape = (text) => String(text).replace(/([\\*_~`|>[\]])/g, "\\$1");
const votes = (count) => `${count} ${count === 1 ? "stemme" : "stemmer"}`;
const pollLink = ({ guildId, channelId, messageId }) => `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;

function buildAlert(watch, question, answer, names, reached) {
  const head = [
    reached
      ? `📊 **${escape(answer.text)}** har nu ${votes(answer.count)} (din grænse er ${watch.threshold}).`
      : `📉 **${escape(answer.text)}** er faldet til ${votes(answer.count)} (din grænse er ${watch.threshold}).`,
    `Afstemning: ${escape(question)}`,
    pollLink(watch),
  ].join("\n");
  if (!names.length) return head;

  let text = `${head}\n\n**Stemmer:**`;
  for (const [index, name] of names.entries()) {
    const line = `\n• ${escape(name)}`;
    // Leave room for the "og N flere" line.
    if (text.length + line.length > MAX_MESSAGE_LENGTH - 30) return `${text}\n… og ${names.length - index} flere`;
    text += line;
  }
  return text;
}

function unavailable(error) {
  if (!UNREACHABLE.has(error?.code)) throw error; // Retry transient failures next tick.
  return null;
}

async function fetchChannel(client, { channelId }) {
  const channel = await client.channels.fetch(channelId, { force: true });
  // discord.js resolves thread permissions against the cached parent.
  if (channel?.isThread()) await client.channels.fetch(channel.parentId, { force: true });
  return channel;
}

function fetchMessage(client, { channelId, messageId }) {
  return client.rest.get(Routes.channelMessage(channelId, messageId)).catch(unavailable);
}

async function canSeePoll(channel, { guildId, userId }) {
  if (channel?.guild?.id !== guildId) return false;
  // Cached membership can outlive access.
  const member = await channel.guild.members.fetch({ user: userId, force: true });
  const permissions = channel.permissionsFor(member);
  if (!permissions?.has(["ViewChannel", "ReadMessageHistory"])) return false;
  if (channel.type === ChannelType.PrivateThread && !permissions.has("ManageThreads")) {
    await channel.members.fetch({ member: userId, force: true });
  }
  return true;
}

async function fetchVoterNames(client, { channelId, messageId }, answer, guild) {
  const route = Routes.pollAnswerVoters(channelId, messageId, answer.id);
  const users = [];
  while (users.length < answer.count) {
    const query = new URLSearchParams({ limit: String(VOTERS_PER_PAGE) });
    if (users.length) query.set("after", users.at(-1).id);
    const { users: page } = await client.rest.get(route, { query });
    users.push(...page);
    if (page.length < VOTERS_PER_PAGE) break;
  }
  return users.map((user) => guild.members.cache.get(user.id)?.displayName || user.global_name || user.username);
}

async function sendDm(client, userId, content) {
  try {
    await client.users.send(userId, { content, allowedMentions: { parse: [] } });
    return true;
  } catch (error) {
    if (error?.code === DiscordError.CannotSendMessagesToThisUser || error?.code === DiscordError.UnknownUser) return false;
    throw error;
  }
}

function firestoreBackend() {
  // Required lazily: services/firebase.js throws without the Firebase env vars, which would break unit tests.
  const { db } = require("./firebase");
  const collection = db.collection(COLLECTION);
  return {
    load: async () => (await collection.get()).docs.map((doc) => doc.data()),
    save: (id, watch) => collection.doc(id).set(watch),
    remove: (id) => collection.doc(id).delete(),
  };
}

function createPollWatcher({ backend, now = Date.now } = {}) {
  const storage = () => (backend ||= firestoreBackend());
  const watches = new Map();
  // Commands and deliveries for one member must finish their writes in order.
  const memberQueue = createTurnQueue({ maxWaiting: Infinity });
  const unsaved = new WeakSet();
  let loading = null;
  let running = false;
  let lastCheckAt = -Infinity;

  const watchId = ({ messageId, userId }) => `${messageId}_${userId}`;

  // Reads Firestore once, then serves from memory so an idle check costs nothing.
  function load() {
    loading ||= storage().load().then(
      (stored) => { for (const watch of stored) watches.set(watchId(watch), watch); },
      (error) => { loading = null; throw error; }
    );
    return loading;
  }

  async function remove(watch) {
    await storage().remove(watchId(watch));
    watches.delete(watchId(watch));
  }

  const memberWatches = (userId) => [...watches.values()].filter((watch) => watch.userId === userId);

  /** Returns a Danish reply for the member. */
  async function add(client, userId, guildId, link, threshold, excludedAnswer) {
    const target = parseMessageLink(link);
    if (!target) return "❌ Det ligner ikke et link til en besked. Højreklik på afstemningen (hold fingeren på den på mobilen), og vælg **Kopiér beskedlink**.";
    if (target.guildId !== guildId) return "❌ Afstemningen skal ligge her på serveren.";

    await load();
    const watch = { ...target, userId, threshold, reached: [], createdAt: new Date(now()).toISOString() };
    const id = watchId(watch);
    // Retrying /ladder_poll must not repeat the DM or reset delivered alerts.
    const existing = watches.get(id);
    // Ladder passes null for a full poll. Manual watches omit the argument.
    if (excludedAnswer !== undefined && existing) {
      if ((existing.excludedAnswer ?? null) !== excludedAnswer) {
        await storage().save(id, { ...existing, excludedAnswer });
        existing.excludedAnswer = excludedAnswer;
      }
      return "✅ Du overvåger allerede afstemningen.";
    }
    // Keep an automatic watch's exclusion when /poll_watch changes its threshold.
    excludedAnswer ??= existing?.excludedAnswer;
    if (excludedAnswer) watch.excludedAnswer = excludedAnswer;
    if (!watches.has(id) && memberWatches(userId).length >= MAX_WATCHES_PER_MEMBER) {
      return `❌ Du overvåger allerede ${MAX_WATCHES_PER_MEMBER} afstemninger. Stop en af dem med \`/poll_unwatch\`.`;
    }

    const notFound = "❌ Jeg kan ikke finde afstemningen, eller du har ikke adgang til den.";
    const channel = await fetchChannel(client, target).catch(unavailable);
    if (!(await canSeePoll(channel, watch).catch(unavailable))) return notFound;
    const message = await fetchMessage(client, target);
    if (!message) return notFound;
    const { poll } = message;
    if (!poll) return "❌ Beskeden er ikke en af Discords indbyggede afstemninger.";
    if (poll.results?.is_finalized || hasExpired(poll, now())) return "❌ Afstemningen er slut.";

    const question = poll.question?.text || "afstemningen";
    const dmCheck = `👀 Jeg kan sende dig private beskeder her om **${escape(question)}**.\n${pollLink(watch)}`;
    if (!(await sendDm(client, userId, dmCheck))) {
      return "❌ Jeg kan ikke sende dig private beskeder. Tillad dem i serverens privatlivsindstillinger, og prøv igen.";
    }

    await storage().save(id, watch);
    watches.set(id, watch);
    const exclusion = excludedAnswer ? ` “${escape(excludedAnswer)}” tæller ikke med.` : "";
    return `✅ Jeg tjekker **${escape(question)}** hvert 5. minut. Du får besked, når en mulighed når ${votes(threshold)} eller falder under igen.${exclusion}`;
  }

  /** Stops one watch, or all of the member's watches without a link. Returns a Danish reply. */
  async function stop(userId, link) {
    const target = link ? parseMessageLink(link) : null;
    if (link && !target) return "❌ Det ligner ikke et link til en besked.";
    await load();
    const chosen = memberWatches(userId).filter((watch) => !target || watch.messageId === target.messageId);
    if (!chosen.length) return target ? "Du overvåger ikke den afstemning." : "Du overvåger ingen afstemninger.";
    for (const watch of chosen) await remove(watch);
    return chosen.length === 1 ? "✅ Overvågningen er stoppet." : `✅ ${chosen.length} overvågninger er stoppet.`;
  }

  /** Stops every member's watch on polls that were replaced. Tells the members who did not replace them. */
  async function stopReplaced(client, links, newLinks, replacedBy) {
    await load();
    const messageIds = new Set(links.map((link) => parseMessageLink(link).messageId));
    const replaced = [...watches.values()].filter((watch) => messageIds.has(watch.messageId));
    for (const userId of new Set(replaced.map((watch) => watch.userId))) {
      const stopped = await memberQueue.tryEnqueue(userId, async () => {
        const current = memberWatches(userId).filter((watch) => messageIds.has(watch.messageId));
        for (const watch of current) await remove(watch);
        return current.length > 0;
      });
      if (!stopped || userId === replacedBy) continue;
      const content = `ℹ️ En afstemning, du overvåger, er erstattet af en ny, så jeg er holdt op med at overvåge den gamle.\nNy afstemning: ${newLinks.join(" og ")}\nBrug \`/poll_watch\` for at overvåge den nye.`;
      // The watch is already gone, so a failed message must not count as a failed stop.
      await sendDm(client, userId, content).catch((error) => console.error("[pollWatcher] Replacement notice:", error?.message || error));
    }
  }

  async function saveDelivery(watch) {
    // A DM cannot be rolled back. Retry only the write if Firestore is temporarily down.
    unsaved.add(watch);
    await storage().save(watchId(watch), watch);
    unsaved.delete(watch);
  }

  async function checkWatch(client, watch, { channel, poll, names }) {
    if (watches.get(watchId(watch)) !== watch) return; // Stopped or replaced during the poll lookup.
    if (!poll || !(await canSeePoll(channel, watch).catch(unavailable))) {
      await remove(watch);
      await sendDm(client, watch.userId, `ℹ️ Jeg er holdt op med at overvåge en afstemning, fordi den er slettet, eller fordi vi ikke længere begge har adgang til den.\n${pollLink(watch)}`);
      return;
    }
    if (unsaved.has(watch)) await saveDelivery(watch);
    // Missing results are not zero votes. After expiry Discord still has to finalize the tally.
    if (!poll.results?.answer_counts || (hasExpired(poll, now()) && !poll.results.is_finalized)) return;
    for (const answer of readAnswers(poll)) {
      if (answer.text === watch.excludedAnswer) continue;
      const reached = answer.count >= watch.threshold;
      if (reached === watch.reached.includes(answer.id)) continue;

      if (!names.has(answer.id)) names.set(answer.id, fetchVoterNames(client, watch, answer, channel.guild));
      const content = buildAlert(watch, poll.question?.text || "Uden titel", answer, await names.get(answer.id), reached);
      if (!(await sendDm(client, watch.userId, content))) return remove(watch);
      watch.reached = reached ? [...watch.reached, answer.id] : watch.reached.filter((id) => id !== answer.id);
      await saveDelivery(watch);
    }
    if (poll.results.is_finalized) await remove(watch);
  }

  async function checkPoll(client, group) {
    const poll = (await fetchMessage(client, group[0]))?.poll;
    const channel = poll && await fetchChannel(client, group[0]).catch(unavailable);
    const shared = { channel, poll, names: new Map() };
    for (const watch of group) {
      try {
        await memberQueue.tryEnqueue(watch.userId, () => checkWatch(client, watch, shared));
      } catch (error) {
        reportRecurringError("pollWatcher.watch", "❌ Error checking poll watch:", error?.message || error);
      }
    }
  }

  /** One sweep over all watched polls. Handles its own errors and never overlaps itself. */
  async function check(client) {
    if (running) return;
    running = true;
    try {
      await load();
      const polls = Map.groupBy(watches.values(), (watch) => watch.messageId);
      for (const group of polls.values()) {
        try {
          await checkPoll(client, group);
        } catch (error) {
          reportRecurringError("pollWatcher.poll", "❌ Error reading watched poll:", error?.message || error);
        }
      }
    } catch (error) {
      reportRecurringError("pollWatcher.load", "❌ Error loading poll watches:", error?.message || error);
    } finally {
      running = false;
    }
  }

  /** Called on every scheduler tick; sweeps at once after a start and then every five minutes. */
  async function maybeCheck(client) {
    if (running || now() - lastCheckAt < CHECK_INTERVAL_MS - TICK_SLACK_MS) return;
    lastCheckAt = now();
    await check(client);
  }

  return {
    add: (client, user, guildId, link, threshold, excludedAnswer) =>
      memberQueue.tryEnqueue(user.id, () => add(client, user.id, guildId, link, threshold, excludedAnswer)),
    stop: (userId, link) => memberQueue.tryEnqueue(userId, () => stop(userId, link)),
    stopReplaced,
    check,
    maybeCheck,
  };
}

const pollWatcher = createPollWatcher();

module.exports = {
  createPollWatcher,
  parseMessageLink,
  addPollWatch: pollWatcher.add,
  stopPollWatch: pollWatcher.stop,
  stopReplacedPollWatches: pollWatcher.stopReplaced,
  maybeCheckPolls: pollWatcher.maybeCheck,
};
