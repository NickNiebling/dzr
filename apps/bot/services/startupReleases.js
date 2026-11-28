const { createHash } = require("node:crypto");

async function readVersion(url, service, fetchImpl) {
  if (!url) return null;
  try {
    const response = await fetchImpl(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const { service: reportedService, version } = await response.json();
    if (reportedService === service && typeof version === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(version)) return version;
  } catch {
    // A component that is still rolling out can be picked up at the next startup.
  }
  return null;
}

async function announceStartupReleases({ client, db, guildId, channelId, botVersion, websiteUrl, apiUrl, fetchImpl = fetch }) {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isSendable() || channel.guildId !== guildId) throw new Error("Invalid release notification channel");

  const releases = [
    ["bot", "Discord-botten er online. Slash-kommandoerne er registreret hos Discord.", botVersion],
    ["website", "Hjemmesiden er live i produktion.", readVersion(websiteUrl, "website", fetchImpl)],
    ["api", "API’et er live i produktion.", readVersion(apiUrl, "api", fetchImpl)],
  ];
  await Promise.all(releases.map(async ([service, text, pendingVersion]) => {
    const version = await pendingVersion;
    if (!version) return;
    const key = `${channelId}_${service}_${version}`;
    const receipt = db.collection("production_release_notices").doc(key);
    if ((await receipt.get()).data()?.messageId) return;
    // Overlapping starts use the same nonce so Discord can deduplicate recent sends.
    const message = await channel.send({
      content: `✅ ${text}\nVersion \`${version}\``,
      allowedMentions: { parse: [] },
      nonce: createHash("sha256").update(key).digest("hex").slice(0, 24),
      enforceNonce: true,
    });
    await receipt.set({ messageId: message.id });
  }));
}

module.exports = { announceStartupReleases };
