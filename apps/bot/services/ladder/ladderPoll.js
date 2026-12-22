const { ChannelType, RESTJSONErrorCodes } = require("discord.js");
const config = require("../../config/config");
const { ladderDocument } = require("./ladderStore");
const ladderTeams = require("./ladderTeams");

const CANNOT_RIDE = "Kan ikke";
const ANSWERS = ["Mandag", "Tirsdag", "Onsdag", "Torsdag", "Fredag", "Lørdag", "Søndag", CANNOT_RIDE];
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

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

// A scheduled caller can omit member. The slash command checks the caller's role separately.
async function createLadderPoll(client, teamName, { member, week, now = new Date() } = {}) {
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

  const number = String(target.week).padStart(2, "0");
  const key = `poll-${target.year}-W${number}-${encodeURIComponent(team.name.trim().toLowerCase())}`;
  const ref = ladderDocument(key);
  // Claim the week across bot processes. Never call Discord inside a retried Firestore transaction.
  const claim = await ref.firestore.runTransaction(async (tx) => {
    const saved = (await tx.get(ref)).data();
    if (saved && saved.status !== "retry") {
      return { duplicate: true, url: saved.channelId === channel.id ? saved.url : null };
    }
    const threadId = saved?.channelId === channel.id ? saved.threadId : null;
    tx.set(ref, { status: "creating", channelId: channel.id, threadId, createdAt: now });
    return { threadId };
  });
  if (claim.duplicate) return claim;

  let thread;
  let message;
  try {
    if (claim.threadId) {
      const previous = await client.channels.fetch(claim.threadId, { force: true }).catch(error => {
        if (error.code === RESTJSONErrorCodes.UnknownChannel) return null;
        throw error;
      });
      if (previous && previous.parentId !== channel.id) throw new Error("Misplaced Ladder thread");
      thread = previous;
    }
    if (!thread) {
      thread = await channel.threads.create({ name: `🪜Uge ${number}`, type: ChannelType.PublicThread });
    }
    message = await thread.send({
      poll: {
        question: { text: `Hvilke dage kan du køre Ladder i uge ${number}?` },
        answers: ANSWERS.map(text => ({ text })),
        duration: 24,
        allowMultiselect: true,
      },
    });
  } catch (error) {
    console.error("[ladder_poll] Discord:", error);
    // Reuse the thread on a definite rejection. A timeout may mean Discord accepted the poll.
    if (!thread || (error.status >= 400 && error.status < 500)) {
      await ref.update({ status: "retry", threadId: thread?.id ?? claim.threadId });
      return { error: thread
        ? `Tråden <#${thread.id}> er oprettet, men Discord afviste afstemningen. Prøv igen i samme tråd med /ladder_poll.`
        : "Kunne ikke oprette eller hente tråden. Prøv igen senere." };
    }
    return { error: `Kunne ikke bekræfte afstemningen i <#${thread.id}>. Tjek tråden, og kontakt en administrator.` };
  }

  try {
    await ref.update({ status: "posted", threadId: thread.id, url: message.url });
  } catch (error) {
    console.error("[ladder_poll] Could not save poll link:", error);
    return { url: message.url, warning: "⚠️ Linket kunne ikke gemmes i Ladder." };
  }
  return { url: message.url };
}

module.exports = { createLadderPoll, CANNOT_RIDE };
