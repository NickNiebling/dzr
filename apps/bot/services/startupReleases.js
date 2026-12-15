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

function startReleaseChecks(getOptions) {
  const confirmed = new Map();
  let stopped = false;
  let expired = false;
  let sending = false;
  let timer;
  const deadline = setTimeout(() => {
    expired = true;
    clearTimeout(timer);
    void publish();
  }, 15 * 60_000);

  function stop() {
    stopped = true;
    clearTimeout(deadline);
    clearTimeout(timer);
  }

  async function publish() {
    if (sending || stopped) return;
    sending = true;
    try {
      const releases = Object.keys(descriptions).map((service) => confirmed.get(service)).filter(Boolean);
      await sendSummary(getOptions(), releases, () => stopped);
      stop();
    } catch (error) {
      console.error("Could not announce production releases:", error.message);
    } finally {
      sending = false;
    }
  }

  async function check() {
    const { db, channelId, botVersion, apiUrl, websiteUrl, fetchImpl = fetch } = getOptions();
    const sources = [["bot", () => botVersion]];
    if (apiUrl) sources.push(["api", () => readVersion(apiUrl, "api", fetchImpl)]);
    if (websiteUrl) sources.push(["website", () => readVersion(websiteUrl, "website", fetchImpl)]);

    await Promise.all(sources.map(async ([service, getVersion]) => {
      if (confirmed.has(service)) return;
      try {
        const version = await getVersion();
        if (!version || stopped || expired) return;
        const key = `${channelId}_${service}_${version}`;
        const receipt = db.collection("production_release_notices").doc(key);
        const announced = (await receipt.get()).data()?.messageId;
        if (stopped || expired) return;
        // Only the bot knows its target version. Public endpoints may still serve an old release.
        if (!announced) confirmed.set(service, { service, version, key, receipt });
        else if (service === "bot") confirmed.set(service, null);
      } catch (error) {
        console.error(`Could not check ${service} release:`, error.message);
      }
    }));

    if (stopped || expired) return;
    if (sources.every(([service]) => confirmed.has(service))) await publish();
    if (!stopped && !expired) timer = setTimeout(check, 60_000);
  }

  void check();
  return stop;
}

module.exports = { startReleaseChecks };
