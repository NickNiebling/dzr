const { createHash } = require("node:crypto");

async function readVersion(url, service, fetchImpl) {
  if (!url) return null;
  try {
    const response = await fetchImpl(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const { service: reportedService, version } = await response.json();
    if (reportedService === service && typeof version === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(version)) return version;
  } catch {
    // A component that is still rolling out can be picked up at the next check.
  }
  return null;
}

async function announceStartupReleases({
  client, db, guildId, channelId, botVersion, websiteUrl, apiUrl,
  fetchImpl = fetch, isActive = () => true, completed = new Set(),
}) {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isSendable() || channel.guildId !== guildId) throw new Error("Invalid release notification channel");

  if (!isActive()) return;
  const releases = [
    ["bot", "Discord-botten er online. Slash-kommandoerne er registreret hos Discord.", () => botVersion],
    ["website", "Hjemmesiden er live i produktion.", () => readVersion(websiteUrl, "website", fetchImpl)],
    ["api", "API’et er live i produktion.", () => readVersion(apiUrl, "api", fetchImpl)],
  ].filter(([service]) => !completed.has(service));
  const results = await Promise.allSettled(releases.map(async ([service, text, getVersion]) => {
    const version = await getVersion();
    if (!version || !isActive()) return;
    const key = `${channelId}_${service}_${version}`;
    const receipt = db.collection("production_release_notices").doc(key);
    if ((await receipt.get()).data()?.messageId) {
      // Only the bot knows its target version. A public endpoint may still serve the old deployment.
      if (service === "bot") completed.add(service);
      return;
    }
    if (!isActive()) return;
    // Overlapping starts use the same nonce so Discord can deduplicate recent sends.
    const message = await channel.send({
      content: `✅ ${text}\nVersion \`${version}\``,
      allowedMentions: { parse: [] },
      nonce: createHash("sha256").update(key).digest("hex").slice(0, 24),
      enforceNonce: true,
    });
    await receipt.set({ messageId: message.id });
    completed.add(service);
  }));
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
}

function startReleaseChecks(getOptions) {
  let stopped = false;
  let timer;
  const completed = new Set();
  const deadline = setTimeout(stop, 15 * 60_000);

  function stop() {
    stopped = true;
    clearTimeout(deadline);
    clearTimeout(timer);
  }

  async function check() {
    try {
      const options = getOptions();
      await announceStartupReleases({ ...options, completed, isActive: () => !stopped });
      if (completed.has("bot") && (!options.websiteUrl || completed.has("website"))
          && (!options.apiUrl || completed.has("api"))) stop();
    } catch (error) {
      console.error("Could not announce production releases:", error.message);
    }
    // Even on failure, wait for all sends to settle before scheduling another pass.
    if (!stopped) timer = setTimeout(check, 60_000);
  }

  void check();
  return stop;
}

module.exports = { announceStartupReleases, startReleaseChecks };
