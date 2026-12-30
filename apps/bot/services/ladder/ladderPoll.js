const { ChannelType, RESTJSONErrorCodes, Routes, ThreadAutoArchiveDuration } = require("discord.js");
const config = require("../../config/config");
const { ladderDocument } = require("./ladderStore");
const ladderTeams = require("./ladderTeams");
const pollWatcher = require("../pollWatcher");

const CANNOT_RIDE = "Kan ikke";
const SKIPS_WEEK = "Springer over";
const DAYS = ["Mandag", "Tirsdag", "Onsdag", "Torsdag", "Fredag", "Lørdag", "Søndag"];
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

function isoWeek(date) {
  // The Thursday determines the ISO year. Count Thursdays since January 1.
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const year = date.getUTCFullYear();
  return { year, week: 1 + Math.floor((date - Date.UTC(year, 0, 1)) / WEEK_MS) };
}

function pollWeek(week, now) {
  // Do calendar arithmetic on the Copenhagen date, independent of DST and the server's zone.
  const day = new Date(now.toLocaleDateString("sv-SE", { timeZone: "Europe/Copenhagen" }));
  if (week == null) day.setUTCDate(day.getUTCDate() + 7);
  const current = isoWeek(day);
  if (week == null) return current;

  const year = week < current.week ? current.year + 1 : current.year;
  // December 28 always belongs to the last ISO week.
  if (!Number.isInteger(week) || week < 1 || week > isoWeek(new Date(Date.UTC(year, 11, 28))).week) return null;
  return { year, week };
}

// The same time range appears in slash command input and at the end of Discord answers.
const TIME = "([01]?\\d|2[0-3])(?:[:.]([0-5]\\d))?";
const RANGE = TIME + "\\s*[-–]\\s*" + TIME;
const SLOT_INPUT = new RegExp("^" + RANGE + "$");
const SLOT_ANSWER = new RegExp("\\s" + RANGE + "$");

function parseSlot(input) {
  return normalizedSlot(SLOT_INPUT.exec(input.trim()));
}

function normalizedSlot(match) {
  if (!match) return null;
  const [start, end] = [[match[1], match[2]], [match[3], match[4]]]
    .map(([hour, minute = "00"]) => `${hour.padStart(2, "0")}:${minute}`);
  return start < end ? `${start}-${end}` : null;
}

const dayQuestion = number => `Hvilke dage kan du køre Ladder i uge ${number}?`;
const slotQuestion = number => `Hvornår kan du køre Ladder i uge ${number}?`;

function buildPoll(question, times) {
  if (times.length === 10) {
    return {
      question,
      answers: times,
      content: "Reagér med 👎 på denne afstemning, hvis du ikke kan køre på nogen af tidspunkterne.",
    };
  }
  return { question, answers: [...times, CANNOT_RIDE] };
}

function buildPolls({ year, week }, number, slots) {
  // January 4 always belongs to ISO week 1.
  const january4 = new Date(Date.UTC(year, 0, 4));
  const monday = january4 - ((january4.getUTCDay() || 7) - 1) * DAY_MS + (week - 1) * WEEK_MS;
  const days = DAYS.map((name, index) => {
    const date = new Date(monday + index * DAY_MS);
    const day = `${date.getUTCDate()}/${date.getUTCMonth() + 1} ${name}`;
    return slots.length ? slots.map(slot => `${day} ${slot}`) : [day];
  });
  const question = slots.length ? slotQuestion(number) : dayQuestion(number);
  const times = days.flat();
  if (times.length <= 10) return [buildPoll(question, times)];
  return [
    buildPoll(`${question} (hverdage)`, days.slice(0, 5).flat()),
    buildPoll(`${question} (weekend)`, days.slice(5).flat()),
  ];
}

const LEASE_MS = 5 * 60_000;

// A crash between creating the thread and recording its ID leaves only the name and start time.
async function findThread(channel, name, createdAt) {
  const matches = t => t.name === name && t.ownerId === channel.guild.members.me.id &&
    t.createdTimestamp >= createdAt - 60_000 && t.type === ChannelType.PublicThread;
  const active = await channel.threads.fetchActive();
  const thread = active.threads.find(matches);
  if (thread) return thread;
  let before;
  do {
    const page = await channel.threads.fetchArchived({ before, limit: 100 });
    const found = page.threads.find(matches);
    if (found || !page.hasMore) return found;
    before = page.threads.last().archivedAt;
  } while (before >= createdAt - 60_000);
}

// The bot's polls for the week, whichever times they were sent with. Replaced polls are at or before `after`.
async function findPolls(thread, botId, number, after) {
  const questions = [dayQuestion(number), slotQuestion(number)];
  const polls = [];
  let cursor = after ?? "0";
  for (;;) {
    const messages = await thread.messages.fetch({ after: cursor, limit: 100 });
    polls.push(...messages.filter(m => m.author.id === botId && questions.some(q => m.poll?.question.text?.startsWith(q))).values());
    if (messages.size !== 100) return polls;
    cursor = messages.first().id;
  }
}

// A slot poll with unreadable answers must never be retried as a whole-day poll.
function pollSlots(poll, number) {
  if (poll.question.text === dayQuestion(number)) return [];
  const slots = new Set();
  for (const { text } of poll.answers.values()) {
    if (text === CANNOT_RIDE || text === SKIPS_WEEK) continue;
    const slot = normalizedSlot(SLOT_ANSWER.exec(text));
    if (!slot) throw new Error("Unreadable Ladder poll answer");
    slots.add(slot);
  }
  const expected = poll.question.text === slotQuestion(number) ? 1 : 2;
  if (slots.size !== expected) throw new Error("Unexpected Ladder slot count");
  return [...slots];
}

// A rejected send may have reached Discord. Only a successful read can confirm absence.
async function sendOrRecoverPoll(thread, { botId, roleId, number, after, index, question, answers, content, matches }) {
  // Discord answers a repeated nonce with the first message, so a replacement needs a new one.
  const nonce = after ?? thread.id;
  let sent;
  try {
    sent = await thread.send({
      ...(index === 0 && {
        allowedMentions: { parse: [], roles: [roleId] },
      }),
      nonce: index ? nonce + "-" + index : nonce, enforceNonce: true,
      content: index === 0 ? [`<@&${roleId}>`, content].filter(Boolean).join("\n") : content,
      poll: {
        question: { text: question },
        answers: answers.map(text => ({ text })),
        duration: 14 * 24, // Hours
        allowMultiselect: true,
      },
    });
  } catch (error) {
    console.error("[ladder_poll] Send failed, checking thread:", error);
  }
  if (sent && matches(sent)) return { message: sent };

  const polls = await findPolls(thread, botId, number, after);
  const message = polls.find(matches);
  if (message) return { message, polls };
  // A repeated nonce can return a poll with the original times.
  const other = sent?.poll ?? polls[0]?.poll;
  if (other && index === 0) return { conflict: pollSlots(other, number) };
  return { missing: true };
}

const messageId = url => url.split("/").at(-1);
const newestMessageId = urls => urls.map(messageId).reduce((a, b) => BigInt(a) > BigInt(b) ? a : b);

const ALREADY_CLOSED = new Set([RESTJSONErrorCodes.PollExpired, RESTJSONErrorCodes.UnknownMessage, RESTJSONErrorCodes.UnknownChannel]);

// Stops the watches first, so nobody gets an alert from a poll that no longer counts.
async function retireReplacedPolls(client, ref, replaced, urls, userId) {
  const retired = [];
  try {
    await pollWatcher.stopReplacedPollWatches(client, replaced, urls, userId);
    for (const url of replaced) {
      const [channelId, id] = url.split("/").slice(-2);
      await client.rest.post(Routes.expirePoll(channelId, id)).catch(error => {
        if (!ALREADY_CLOSED.has(error.code)) throw error;
      });
      retired.push(url);
    }
  } catch (error) {
    // Links that are not retired stay in the document, so repeating the command tries again.
    console.error("[ladder_poll] Could not retire replaced polls:", error);
  }
  if (retired.length) {
    try {
      // Another call can have changed the list since it was read.
      await ref.firestore.runTransaction(async (tx) => {
        const current = (await tx.get(ref)).data()?.replaced ?? [];
        tx.update(ref, { replaced: current.filter(url => !retired.includes(url)) });
      });
    } catch (error) {
      console.error("[ladder_poll] Could not save retired polls:", error);
      return false;
    }
  }
  return retired.length === replaced.length;
}

// `replace` posts a new poll for a week that already has one. Without it a repeated call returns the existing poll.
async function createLadderPoll(client, teamName, options = {}) {
  const { ref, replaced, ...result } = await postLadderPoll(client, teamName, options);
  if (result.url && replaced?.length) {
    result.retired = await retireReplacedPolls(client, ref, replaced, result.urls, options.userId);
  }
  return result;
}

// A scheduled caller can omit member. The slash command checks the caller's role separately.
async function postLadderPoll(client, teamName, { member, week, slots: slotInputs = [], replace = false, now = new Date() }) {
  const slots = slotInputs.map(parseSlot);
  if (slots.includes(null)) return { error: "Skriv tidsslots som fx 19:00-20:00. Sluttiden skal være senere end starttiden." };
  if (new Set(slots).size !== slots.length) return { error: "De to tidsslots skal være forskellige." };
  const target = pollWeek(week, now);
  if (!target) return { error: "Ugen findes ikke i det valgte ISO-år." };
  const team = await ladderTeams.getTeam(teamName);
  if (!team?.channelId) return { error: "Vælg et hold med en kanal tilknyttet via /ladder_link." };

  const channel = await client.channels.fetch(team.channelId, { force: true }).catch(error => {
    if (error.status === 403 || error.status === 404) return null;
    throw error;
  });
  if (!channel) return { error: "Jeg kan ikke finde holdets kanal eller mangler adgang til den." };
  if (channel.guild?.id !== config.discord.guildId || channel.type !== ChannelType.GuildText) {
    return { error: "Holdets kanal skal være en tekstkanal på DZR-serveren." };
  }
  const access = ["ViewChannel", "ReadMessageHistory", "SendMessages"];
  if (member && !channel.permissionsFor(member)?.has(access)) {
    return { error: "Du skal kunne læse og skrive i holdets kanal." };
  }
  if (!channel.permissionsFor(channel.guild.members.me)?.has([...access, "CreatePublicThreads", "SendMessagesInThreads", "SendPolls"])) {
    return { error: "Jeg mangler rettigheder til at læse, oprette tråde eller sende afstemninger i holdets kanal." };
  }

  // Check outside the transaction, but allow retries that only clean up old polls.
  let roleError;
  try {
    if (!team.roleId || team.roleId === channel.guild.id || !await channel.guild.roles.fetch(team.roleId)) {
      roleError = "Tilknyt en holdrolle med /ladder_link, før du opretter en afstemning.";
    }
  } catch (error) {
    console.error("[ladder_poll] Role lookup failed:", error);
    roleError = "Kunne ikke hente holdrollen. Prøv igen senere.";
  }

  const number = String(target.week).padStart(2, "0");
  const key = `poll-${target.year}-W${number}-${encodeURIComponent(team.name.trim().toLowerCase())}`;
  const ref = ladderDocument(key);
  // Claim the week across bot processes. Never call Discord inside a retried Firestore transaction.
  const started = Date.now();
  const claim = await ref.firestore.runTransaction(async (tx) => {
    const saved = (await tx.get(ref)).data();
    if (saved?.channelId && saved.channelId !== channel.id) {
      return { error: "Denne uge er knyttet til en anden kanal." };
    }
    const posted = saved?.url ? saved.urls ?? [saved.url] : [];
    let replaced = saved?.replaced ?? [];
    // The previous replacement must be cleaned up before the week can be replaced again.
    const postponed = replace && replaced.length > 0;
    if (posted.length && (!replace || postponed)) {
      const slots = saved.slots ?? [];
      // Older split polls used "Springer over" in the weekend poll.
      const exclusions = saved.exclusions ?? (slots.length === 2 ? [null, SKIPS_WEEK] : [CANNOT_RIDE]);
      return { duplicate: true, postponed, url: saved.url, urls: posted, slots, exclusions, ref, replaced };
    }
    const createdAt = saved?.createdAt?.toMillis?.() ?? Number(saved?.createdAt ?? now);
    if (saved?.status === "creating" && (saved.leaseUntil ?? createdAt + LEASE_MS) > now.getTime()) {
      return { duplicate: true };
    }
    if (roleError) return { error: roleError };
    const threadId = saved?.threadId ?? null;
    const leaseUntil = now.getTime() + LEASE_MS;
    // A retry must complete the first attempt's polls, not mix two sets of times in one thread.
    // Only a finished poll can be replaced, so repeating a failed replacement continues it.
    const claimed = posted.length ? slots : saved?.slots ?? slots;
    const after = posted.length ? newestMessageId(posted) : saved?.after ?? null;
    replaced = [...replaced, ...posted];
    tx.set(ref, {
      status: "creating", channelId: channel.id, threadId, createdAt: new Date(createdAt), leaseUntil, slots: claimed, after, replaced,
    });
    return { threadId, createdAt, recover: Boolean(saved), slots: claimed, after, replaced };
  });
  if (claim.duplicate || claim.error) return claim;

  // Slow Discord reads must not turn into sends after another process can take over.
  const expired = () => Date.now() - started >= LEASE_MS;
  const timedOut = { error: "Forsøget tog for lang tid. Prøv /ladder_poll igen." };
  const name = `🪜Uge ${number}`;
  const urls = [];
  const exclusions = [];
  let slotsInUse = claim.slots;
  let thread;
  let sentAny = false;
  try {
    if (claim.threadId) {
      thread = await client.channels.fetch(claim.threadId, { force: true }).catch(error => {
        if (error.code === RESTJSONErrorCodes.UnknownChannel) return null;
        throw error;
      });
      if (thread && thread.parentId !== channel.id) throw new Error("Misplaced Ladder thread");
    } else if (claim.recover) {
      thread = await findThread(channel, name, claim.createdAt);
    }
    if (expired()) return timedOut;
    const recovered = Boolean(thread);
    if (!thread) thread = await channel.threads.create({
      name, type: ChannelType.PublicThread,
      // Votes do not keep a thread active, and the channel default can be one day. One week is the longest Discord allows.
      autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
    });
    if (expired()) return timedOut;
    if (thread.id !== claim.threadId) await ref.update({ threadId: thread.id });

    const botId = channel.guild.members.me.id;
    let existing = recovered ? await findPolls(thread, botId, number, claim.after) : [];
    // A poll members can already vote in decides the times, whatever was saved or asked for.
    if (existing.length) slotsInUse = pollSlots(existing[0].poll, number);
    for (const [index, { question, answers, content }] of buildPolls(target, number, slotsInUse).entries()) {
      const matches = m => m.poll?.question.text === question && pollSlots(m.poll, number).join() === slotsInUse.join();
      let message = existing.find(matches);
      if (!message) {
        if (expired()) return timedOut;
        const delivery = await sendOrRecoverPoll(thread, { botId, roleId: team.roleId, number, after: claim.after, index, question, answers, content, matches });
        if (delivery.missing) {
          if (expired()) return timedOut;
          // New times are allowed only when no part of the poll was posted.
          await ref.update({ status: "retry", leaseUntil: 0, slots: urls.length ? slotsInUse : null });
          return { error: urls.length
            ? `Kun en del af afstemningen blev sendt i <#${thread.id}>. Prøv /ladder_poll igen for at sende resten.`
            : `Afstemningen blev ikke sendt i <#${thread.id}>. Prøv /ladder_poll igen.` };
        }
        if (delivery.conflict) {
          slotsInUse = delivery.conflict;
          throw new Error("Discord returned another poll");
        }
        message = delivery.message;
        existing = delivery.polls ?? existing;
        sentAny = true;
      }
      urls.push(message.url);
      const answersSent = [...message.poll.answers.values()];
      exclusions.push(answersSent.find(a => a.text === CANNOT_RIDE || a.text === SKIPS_WEEK)?.text ?? null);
    }
  } catch (error) {
    console.error("[ladder_poll] Delivery:", error);
    if (expired()) return timedOut;
    // Delivery is uncertain. Keep the times until the thread can be checked again.
    await ref.update({ status: "creating", leaseUntil: 0, threadId: thread?.id ?? claim.threadId, slots: slotsInUse });
    return { error: "Kunne ikke bekræfte afstemningen. Prøv /ladder_poll igen senere." };
  }

  const result = { url: urls[0], urls, exclusions, slots: slotsInUse, duplicate: !sentAny, ref, replaced: claim.replaced };
  if (expired()) return result;
  try {
    await ref.update({ status: "posted", url: urls[0], urls, exclusions, slots: slotsInUse });
  } catch (error) {
    console.error("[ladder_poll] Could not save poll link:", error);
    await ref.update({ leaseUntil: 0 }).catch(() => {}); // Otherwise the lease expires naturally.
    result.warning = "⚠️ Linket kunne ikke gemmes i Ladder.";
  }
  return result;
}

module.exports = { createLadderPoll, parseSlot, buildPoll };
