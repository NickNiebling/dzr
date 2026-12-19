/**
 * Watches Discord's built-in polls for members. The member gets a DM when an answer reaches their
 * threshold, and another if it drops below it again. A watch ends with its poll.
 *
 * Polls are read through REST every five minutes. discord.js keeps the last known
 * count when an answer falls to zero votes, so its cached Poll objects cannot be trusted here.
 */
const { reportRecurringError } = require("./recurringError");

const COLLECTION = "poll_watches";
const MAX_WATCHES_PER_MEMBER = 5;
const CHECK_INTERVAL_MS = 5 * 60_000;
const TICK_SLACK_MS = 30_000; // The minute ticks drift a little; do not slip to the sixth one.
const VOTERS_PER_PAGE = 100;
const MAX_MESSAGE_LENGTH = 2000;
const PRIVATE_THREAD = 12;
const CANNOT_DM = 50007;
// Unknown channel, unknown message, missing access, missing permissions.
const POLL_UNREACHABLE = new Set([10003, 10008, 50001, 50013]);

function parseMessageLink(link) {
  const match = /^<?https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)\/?>?$/.exec(String(link).trim());
  return match && { guildId: match[1], channelId: match[2], messageId: match[3] };
}

function isPollActive(poll, now = Date.now()) {
  return !poll.results?.is_finalized && (!poll.expiry || Date.parse(poll.expiry) > now);
}

function readAnswers(poll) {
  const counts = new Map((poll.results?.answer_counts || []).map(({ id, count }) => [id, count]));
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

async function canSeePoll(channel, userId) {
  const member = await channel.guild.members.fetch(userId).catch((error) => {
    if (error?.code === 10007 || error?.code === 10013) return null; // Left the server.
    throw error;
  });
  if (!member || !channel.permissionsFor(member)?.has(["ViewChannel", "ReadMessageHistory"])) return false;
  if (channel.type !== PRIVATE_THREAD || channel.permissionsFor(member).has("ManageThreads")) return true;
  return channel.members.fetch(userId).then(() => true, (error) => {
    if (error?.code === 10007) return false;
    throw error;
  });
}

async function fetchPoll(client, { channelId, messageId }) {
  const message = await client.rest.get(`/channels/${channelId}/messages/${messageId}`);
  return message.poll || null;
}

async function fetchVoterNames(client, { channelId, messageId }, answerId, guild) {
  const users = [];
  let page;
  do {
    const query = new URLSearchParams({ limit: String(VOTERS_PER_PAGE) });
    if (users.length) query.set("after", users.at(-1).id);
    ({ users: page } = await client.rest.get(`/channels/${channelId}/polls/${messageId}/answers/${answerId}`, { query }));
    users.push(...page);
  } while (page.length === VOTERS_PER_PAGE);
  return users.map((user) => guild.members.cache.get(user.id)?.displayName || user.global_name || user.username);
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
    if (watches.get(watchId(watch)) !== watch) return;
    await storage().remove(watchId(watch));
    watches.delete(watchId(watch));
  }

  const forMember = (userId) => [...watches.values()].filter((watch) => watch.userId === userId);

  /** Returns a Danish reply for the member. */
  async function add(client, user, guildId, link, threshold) {
    const target = parseMessageLink(link);
    if (!target) return "❌ Det ligner ikke et link til en besked. Højreklik på afstemningen (hold fingeren på den på mobilen), og vælg **Kopiér beskedlink**.";
    if (target.guildId !== guildId) return "❌ Afstemningen skal ligge her på serveren.";

    await load();
    const watch = { ...target, userId: user.id, threshold, reached: [], createdAt: new Date(now()).toISOString() };
    const id = watchId(watch);
    const limitReached = () => !watches.has(id) && forMember(user.id).length >= MAX_WATCHES_PER_MEMBER;
    const limitText = `❌ Du overvåger allerede ${MAX_WATCHES_PER_MEMBER} afstemninger. Stop en af dem med \`/poll_unwatch\`.`;
    if (limitReached()) return limitText;

    const notFound = "❌ Jeg kan ikke finde afstemningen, eller du har ikke adgang til den.";
    let poll;
    try {
      const channel = await client.channels.fetch(target.channelId);
      // The link's server id is typed by the member, so check the channel's own server too.
      if (channel?.guild?.id !== guildId || !(await canSeePoll(channel, user.id))) return notFound;
      poll = await fetchPoll(client, target);
    } catch (error) {
      if (POLL_UNREACHABLE.has(error?.code)) return notFound;
      throw error;
    }
    if (!poll) return "❌ Beskeden er ikke en af Discords indbyggede afstemninger.";
    if (!isPollActive(poll, now())) return "❌ Afstemningen er slut.";

    const question = poll.question?.text || "afstemningen";
    try {
      await user.send({
        content: `👀 Jeg holder øje med **${escape(question)}** og skriver her, når en mulighed har mindst ${votes(threshold)}. Jeg tjekker hvert 5. minut.\n${pollLink(watch)}`,
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      if (error?.code !== CANNOT_DM) throw error;
      return "❌ Jeg kan ikke sende dig private beskeder. Tillad dem i serverens privatlivsindstillinger, og prøv igen.";
    }

    if (limitReached()) return limitText; // Another command may have finished while this one waited.
    await storage().save(id, watch);
    watches.set(id, watch);
    return `✅ Jeg holder øje med **${escape(question)}** og sender dig en privat besked ved mindst ${votes(threshold)}.`;
  }

  /** Stops one watch, or all of the member's watches without a link. Returns a Danish reply. */
  async function stop(userId, link) {
    const target = link ? parseMessageLink(link) : null;
    if (link && !target) return "❌ Det ligner ikke et link til en besked.";
    await load();
    const chosen = forMember(userId).filter((watch) => !target || watch.messageId === target.messageId);
    if (!chosen.length) return target ? "Du overvåger ikke den afstemning." : "Du overvåger ingen afstemninger.";
    for (const watch of chosen) await remove(watch);
    return chosen.length === 1 ? "✅ Overvågningen er stoppet." : `✅ ${chosen.length} overvågninger er stoppet.`;
  }

  async function sendDm(client, watch, content) {
    const user = await client.users.fetch(watch.userId);
    await user.send({ content, allowedMentions: { parse: [] } });
  }

  async function stopUnreachable(client, watch) {
    await remove(watch);
    await sendDm(client, watch, `ℹ️ Jeg er holdt op med at overvåge en afstemning, fordi den er slettet, eller fordi vi ikke længere begge har adgang til den.\n${pollLink(watch)}`)
      .catch((error) => { if (error?.code !== CANNOT_DM) throw error; });
  }

  async function checkWatch(client, watch, poll, getNames) {
    for (const answer of readAnswers(poll)) {
      const reached = answer.count >= watch.threshold;
      if (reached === watch.reached.includes(answer.id)) continue;

      const channel = await client.channels.fetch(watch.channelId);
      if (!(await canSeePoll(channel, watch.userId))) return stopUnreachable(client, watch);
      const names = answer.count ? await getNames(answer.id, channel.guild) : [];
      if (watches.get(watchId(watch)) !== watch) return; // Stopped or replaced while we were reading.

      try {
        await sendDm(client, watch, buildAlert(watch, poll.question?.text || "Uden titel", answer, names, reached));
      } catch (error) {
        if (error?.code !== CANNOT_DM) throw error; // Not marked as sent, so the next check retries.
        return remove(watch);
      }
      watch.reached = reached ? [...watch.reached, answer.id] : watch.reached.filter((id) => id !== answer.id);
      if (watches.get(watchId(watch)) === watch) await storage().save(watchId(watch), watch);
    }
    if (!isPollActive(poll, now())) await remove(watch);
  }

  async function checkPoll(client, group) {
    let poll;
    try {
      poll = await fetchPoll(client, group[0]);
    } catch (error) {
      if (!POLL_UNREACHABLE.has(error?.code)) throw error;
    }
    const names = new Map();
    const getNames = (answerId, guild) => {
      if (!names.has(answerId)) names.set(answerId, fetchVoterNames(client, group[0], answerId, guild));
      return names.get(answerId);
    };
    for (const watch of group) {
      try {
        await (poll ? checkWatch(client, watch, poll, getNames) : stopUnreachable(client, watch));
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
      const polls = new Map();
      for (const watch of watches.values()) {
        if (!polls.has(watch.messageId)) polls.set(watch.messageId, []);
        polls.get(watch.messageId).push(watch);
      }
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
    if (now() - lastCheckAt < CHECK_INTERVAL_MS - TICK_SLACK_MS) return;
    lastCheckAt = now();
    await check(client);
  }

  return { add, stop, check, maybeCheck };
}

const pollWatcher = createPollWatcher();

module.exports = {
  createPollWatcher,
  parseMessageLink,
  addPollWatch: pollWatcher.add,
  stopPollWatch: pollWatcher.stop,
  maybeCheckPolls: pollWatcher.maybeCheck,
};
