const { ChannelType, RESTJSONErrorCodes, ThreadAutoArchiveDuration } = require("discord.js");
const config = require("../../config/config");
const { ladderDocument } = require("./ladderStore");
const ladderTeams = require("./ladderTeams");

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

// The answer that is not a time to ride, which watches must ignore.
const skipAnswer = slots => slots.length === 2 ? SKIPS_WEEK : CANNOT_RIDE;

// Discord allows 10 answers per poll. Two slots a day need 14, so that week is split in two polls.
// Five weekdays fill the first one, so the skip answer for the whole week is in the weekend poll.
function buildPolls({ year, week }, number, slots) {
  // January 4 always belongs to ISO week 1.
  const january4 = new Date(Date.UTC(year, 0, 4));
  const monday = january4 - ((january4.getUTCDay() || 7) - 1) * DAY_MS + (week - 1) * WEEK_MS;
  const days = DAYS.map((name, index) => {
    const date = new Date(monday + index * DAY_MS);
    const day = `${date.getUTCDate()}/${date.getUTCMonth() + 1} ${name}`;
    return slots.length ? slots.map(slot => `${day} ${slot}`) : [day];
  });
  if (!slots.length) return [{ question: dayQuestion(number), answers: [...days.flat(), skipAnswer(slots)] }];
  const question = slotQuestion(number);
  if (slots.length === 1) return [{ question, answers: [...days.flat(), skipAnswer(slots)] }];
  return [
    { question: `${question} (hverdage)`, answers: days.slice(0, 5).flat() },
    { question: `${question} (weekend)`, answers: [...days.slice(5).flat(), skipAnswer(slots)] },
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

// The bot's polls for the week, whichever times they were sent with.
async function findPolls(thread, botId, number) {
  const questions = [dayQuestion(number), slotQuestion(number)];
  const polls = [];
  let after = "0";
  for (;;) {
    const messages = await thread.messages.fetch({ after, limit: 100 });
    polls.push(...messages.filter(m => m.author.id === botId && questions.some(q => m.poll?.question.text?.startsWith(q))).values());
    if (messages.size !== 100) return polls;
    after = messages.first().id;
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
async function sendOrRecoverPoll(thread, { botId, roleId, number, index, question, answers, matches }) {
  let sent;
  try {
    sent = await thread.send({
      ...(index === 0 && {
        content: roleId ? `<@&${roleId}>` : "@everyone",
        allowedMentions: roleId ? { parse: [], roles: [roleId] } : { parse: ["everyone"] },
      }),
      nonce: index ? thread.id + "-" + index : thread.id, enforceNonce: true,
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

  const polls = await findPolls(thread, botId, number);
  const message = polls.find(matches);
  if (message) return { message, polls };
  // A repeated nonce can return a poll with the original times.
  const other = sent?.poll ?? polls[0]?.poll;
  if (other && index === 0) return { conflict: pollSlots(other, number) };
  return { missing: true };
}

// A scheduled caller can omit member. The slash command checks the caller's role separately.
async function createLadderPoll(client, teamName, { member, week, slots: slotInputs = [], now = new Date() } = {}) {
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

  // Temporary fallback for legacy links and deleted roles. Propagate lookup failures.
  const role = team.roleId ? await channel.guild.roles.fetch(team.roleId) : null;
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
    if (saved?.url) return { duplicate: true, url: saved.url, urls: saved.urls ?? [saved.url], slots: saved.slots ?? [] };
    const createdAt = saved?.createdAt?.toMillis?.() ?? Number(saved?.createdAt ?? now);
    if (saved?.status === "creating" && (saved.leaseUntil ?? createdAt + LEASE_MS) > now.getTime()) {
      return { duplicate: true };
    }
    const threadId = saved?.threadId ?? null;
    const leaseUntil = now.getTime() + LEASE_MS;
    // A retry must complete the first attempt's polls, not mix two sets of times in one thread.
    const claimed = saved?.slots ?? slots;
    tx.set(ref, { status: "creating", channelId: channel.id, threadId, createdAt: new Date(createdAt), leaseUntil, slots: claimed });
    return { threadId, createdAt, recover: Boolean(saved), slots: claimed };
  });
  if (claim.duplicate || claim.error) return claim;

  // Slow Discord reads must not turn into sends after another process can take over.
  const expired = () => Date.now() - started >= LEASE_MS;
  const timedOut = { error: "Forsøget tog for lang tid. Prøv /ladder_poll igen." };
  const name = `🪜Uge ${number}`;
  const urls = [];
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
    let existing = recovered ? await findPolls(thread, botId, number) : [];
    // A poll members can already vote in decides the times, whatever was saved or asked for.
    if (existing.length) slotsInUse = pollSlots(existing[0].poll, number);
    for (const [index, { question, answers }] of buildPolls(target, number, slotsInUse).entries()) {
      const matches = m => m.poll?.question.text === question && pollSlots(m.poll, number).join() === slotsInUse.join();
      let message = existing.find(matches);
      if (!message) {
        if (expired()) return timedOut;
        const delivery = await sendOrRecoverPoll(thread, { botId, roleId: role?.id, number, index, question, answers, matches });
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
    }
  } catch (error) {
    console.error("[ladder_poll] Delivery:", error);
    if (expired()) return timedOut;
    // Delivery is uncertain. Keep the times until the thread can be checked again.
    await ref.update({ status: "creating", leaseUntil: 0, threadId: thread?.id ?? claim.threadId, slots: slotsInUse });
    return { error: "Kunne ikke bekræfte afstemningen. Prøv /ladder_poll igen senere." };
  }

  const result = { url: urls[0], urls, slots: slotsInUse, duplicate: !sentAny };
  if (expired()) return result;
  try {
    await ref.update({ status: "posted", url: urls[0], urls, slots: slotsInUse });
  } catch (error) {
    console.error("[ladder_poll] Could not save poll link:", error);
    await ref.update({ leaseUntil: 0 }).catch(() => {}); // Otherwise the lease expires naturally.
    result.warning = "⚠️ Linket kunne ikke gemmes i Ladder.";
  }
  return result;
}

module.exports = { createLadderPoll, parseSlot, skipAnswer };
