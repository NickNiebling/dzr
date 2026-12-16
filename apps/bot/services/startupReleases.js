const { createHash } = require("node:crypto");

async function readVersion(url, service, fetchImpl) {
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

const descriptions = {
  bot: "Discord-botten er online. Slash-kommandoerne er registreret hos Discord.",
  api: "API’et er live i produktion.",
  website: "Hjemmesiden er live i produktion.",
};

async function sendSummary({ client, db, guildId, channelId }, releases, isStopped) {
  if (!releases.length) return;
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isSendable() || channel.guildId !== guildId) throw new Error("Invalid release notification channel");

  // Another instance may have announced some of these versions during the wait.
  const receipts = await Promise.all(releases.map(({ receipt }) => receipt.get()));
  const pending = releases.filter((_, index) => !receipts[index].data()?.messageId);
  if (!pending.length || isStopped()) return;

  const key = pending.map(({ key }) => key).join("|");
  const message = await channel.send({
    content: pending.map(({ service, version }) =>
      `✅ ${descriptions[service]}\nVersion \`${version}\``).join("\n"),
    allowedMentions: { parse: [] },
    nonce: createHash("sha256").update(key).digest("hex").slice(0, 24),
    enforceNonce: true,
  });
  const batch = db.batch();
  for (const { receipt } of pending) batch.set(receipt, { messageId: message.id });
  await batch.commit();
}

function startReleaseChecks(options) {
  const { db, channelId, getBotVersion, apiUrl, websiteUrl, fetchImpl = fetch } = options;
  const sources = { bot: getBotVersion };
  if (apiUrl) sources.api = () => readVersion(apiUrl, "api", fetchImpl);
  if (websiteUrl) sources.website = () => readVersion(websiteUrl, "website", fetchImpl);

  const services = Object.keys(sources);
  const confirmed = new Map();
  const checking = new Set();
  let expired = false;
  let stopped = false;
  let sending = false;
  const deadline = setTimeout(() => {
    expired = true;
    clearInterval(timer);
    void publish();
  }, 15 * 60_000);

  function stop() {
    stopped = true;
    clearTimeout(deadline);
    clearInterval(timer);
  }

  async function publish() {
    if (sending || stopped) return;
    sending = true;
    try {
      const releases = services.map((service) => confirmed.get(service)).filter(Boolean);
      await sendSummary(options, releases, () => stopped);
      stop();
    } catch (error) {
      console.error("Could not announce production releases:", error.message);
    } finally {
      sending = false;
    }
  }

  async function check(service) {
    if (checking.has(service) || confirmed.has(service)) return;
    checking.add(service);
    try {
      const version = await sources[service]();
      if (!version || stopped || expired) return;
      const key = `${channelId}_${service}_${version}`;
      const receipt = db.collection("production_release_notices").doc(key);
      const announced = (await receipt.get()).data()?.messageId;
      if (stopped || expired) return;
      // Only the bot knows its target version. Public endpoints may still serve an old release.
      if (!announced) confirmed.set(service, { service, version, key, receipt });
      else if (service === "bot") confirmed.set(service, null);
      if (confirmed.size === services.length) void publish();
    } catch (error) {
      console.error(`Could not check ${service} release:`, error.message);
    } finally {
      checking.delete(service);
    }
  }

  function poll() {
    if (confirmed.size === services.length) void publish();
    else services.forEach(check);
  }

  const timer = setInterval(poll, 60_000);
  poll();
  return stop;
}

module.exports = { startReleaseChecks };
