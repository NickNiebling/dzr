const { createHash } = require("node:crypto");
const timers = require("node:timers/promises");
const { ChannelType, Routes } = require("discord.js");

const RENDER_STARTUP_TIMEOUT_MS = 120_000;
const RENDER_STARTUP_RETRY_MS = 5_000;
const LEASE_MS = 120_000;
const READY_MESSAGES = {
  website: "✅ **Hjemmesiden er live i produktion.**",
  api: "✅ **API’et er live i produktion.**",
  bot: "✅ **Discord-botten er live i produktion.** Slash-kommandoerne er registreret hos Discord.",
};

async function probeRelease(fetchImpl, service, url, signal) {
  try {
    const response = await fetchImpl(url, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
    if (!response.ok) return null;
    const release = await response.json();
    if (release?.service !== service || typeof release.version !== "string"
        || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(release.version)) return null;
    return release;
  } catch {
    // A service may be temporarily unreachable during its rollout.
    return null;
  }
}

async function waitForRenderRelease(fetchImpl, url, version, signal) {
  // The Discord gateway can be ready before Render switches the public URL to this instance.
  const startup = AbortSignal.any([signal, AbortSignal.timeout(RENDER_STARTUP_TIMEOUT_MS)]);
  try {
    while (!startup.aborted) {
      const release = await probeRelease(fetchImpl, "bot", url, startup);
      if (!startup.aborted && release && release.version === version) return release;
      await timers.setTimeout(RENDER_STARTUP_RETRY_MS, undefined, { signal: startup, ref: false });
    }
  } catch (error) {
    if (!startup.aborted) throw error;
  }
  if (!signal.aborted) console.warn("Render did not serve the new bot version during the startup release check");
  return null;
}

async function findReleaseMessage(rest, route, botUserId, { content, firstAttemptAt }) {
  let before;
  // Discord returns newest first. Only scan messages that could include the previous attempt.
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ limit: "100" });
    if (before) query.set("before", before);
    const messages = await rest.get(route, { query });
    const match = messages.find((message) => message.author?.id === botUserId && message.content === content);
    if (match) return match.id;
    const oldest = messages.at(-1);
    if (messages.length < 100 || Date.parse(oldest.timestamp) < firstAttemptAt - 5000) return null;
    before = oldest.id;
  }
  throw new Error("Could not verify previous release message in #it history");
}

function checkStartupReleases({
  db, rest, botUserId, guildId, channelId, urls, botVersion,
  signal = new AbortController().signal, fetchImpl = fetch, now = Date.now,
}) {
  const targets = Object.entries(urls).filter(([, url]) => url);
  const messageRoute = Routes.channelMessages(channelId);

  async function deliver(service, { version, commit }) {
    const id = `${channelId}_${service}_${version}`;
    const ref = db.collection("production_release_notices").doc(id);
    const commitLabel = typeof commit === "string" && /^[a-f0-9]{40}$/.test(commit)
      ? ` · commit \`${commit.slice(0, 7)}\`` : "";
    const claim = await db.runTransaction(async (transaction) => {
      const previous = (await transaction.get(ref)).data();
      const time = now();
      if (signal.aborted || previous?.messageId || previous?.leaseUntil > time) return null;
      const delivery = {
        firstAttemptAt: previous?.firstAttemptAt ?? time,
        content: previous?.content ?? `${READY_MESSAGES[service]}\nVersion \`${version}\`${commitLabel}`,
        leaseUntil: time + LEASE_MS,
      };
      transaction.set(ref, delivery);
      return { ...delivery, retrying: Boolean(previous) };
    });
    if (!claim || signal.aborted) return;
    const channel = await rest.get(Routes.channel(channelId));
    if (channel.guild_id !== guildId || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
      throw new Error("Release notification channel is not a text channel in the configured Discord server");
    }

    // A previous send may have reached Discord before the bot could store its receipt.
    let messageId = claim.retrying ? await findReleaseMessage(rest, messageRoute, botUserId, claim) : null;
    if (!messageId) {
      if (signal.aborted || now() >= claim.leaseUntil) return;
      const message = await rest.post(messageRoute, { body: {
        content: claim.content,
        allowed_mentions: { parse: [] },
        nonce: createHash("sha256").update(id).digest("hex").slice(0, 24),
        enforce_nonce: true,
      } });
      messageId = message.id;
    }
    await ref.update({ messageId });
  }

  return Promise.all(targets.map(async ([service, url]) => {
    try {
      const release = service === "bot"
        ? await waitForRenderRelease(fetchImpl, url, botVersion, signal)
        : await probeRelease(fetchImpl, service, url, signal);
      if (release && !signal.aborted) await deliver(service, release);
    } catch (error) {
      console.error(`Release notification failed for ${service}:`, error?.message);
    }
  }));
}

module.exports = { checkStartupReleases };
