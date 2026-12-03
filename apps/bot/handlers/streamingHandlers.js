const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, TextInputBuilder,
  TextInputStyle, MessageFlags, PermissionsBitField } = require("discord.js");
const { StreamingError } = require("../services/streaming/model");
const { createTurnQueue } = require("../services/turnQueue");
const shared = require("../constants.json");

const COMMANDS = ["streaming_add", "streaming_remove", "streaming_overview"];
const isStreamingInteraction = (interaction) => COMMANDS.includes(interaction.commandName) || String(interaction.customId || "").startsWith("streaming:");
const stamp = (time) => time ? `<t:${Math.floor(time / 1000)}:f>` : "Endnu ikke set live";
const button = (action, userId, label, style = ButtonStyle.Primary) => new ButtonBuilder()
  .setCustomId(`streaming:${action}:${userId}`).setLabel(label).setStyle(style);
const row = (...buttons) => new ActionRowBuilder().addComponents(...buttons);

function channelModal(userId, registration) {
  const customId = registration ? `save_edit:${userId}:${registration.registrationId}` : `save_new:${userId}`;
  const modal = new ModalBuilder().setCustomId(`streaming:${customId}`).setTitle("Dine streamingkanaler");
  for (const [platform, label, placeholder] of [["youtube", "YouTube-kanal eller video (valgfri)", "https://www.youtube.com/@din-kanal eller et videolink"], ["twitch", "Twitch-kanal (valgfri)", "https://www.twitch.tv/din-kanal"]]) {
    const input = new TextInputBuilder().setCustomId(platform).setLabel(label).setStyle(TextInputStyle.Short)
      .setRequired(false).setMaxLength(200).setPlaceholder(placeholder);
    if (registration?.channels[platform]) input.setValue(registration.channels[platform].url);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return modal;
}

function createStreamingHandlers({ service, guildId, adminRoleId, channelId, streamerRoleId,
  setupUrl = `${shared.siteOrigin}/streaming/setup`, getClubRoleId = async () => null }) {
  const streamerRoleUpdates = createTurnQueue({ maxWaiting: Infinity });

  function syncStreamerRole(interaction) {
    if (!streamerRoleId) return;
    const userId = interaction.user.id;
    return streamerRoleUpdates.tryEnqueue(userId, async () => {
      try {
        const member = await interaction.guild.members.fetch(userId);
        // A newer save or removal may already have completed.
        if (await service.getRegistration(userId)) await member.roles.add(streamerRoleId);
        else await member.roles.remove(streamerRoleId);
      } catch (error) {
        console.warn(`Streaming could not sync the Streamer role for ${userId}.`, error?.code);
      }
    });
  }

  function guideUrl() {
    let url;
    try { url = new URL(setupUrl); } catch { /* reported without logging configuration */ }
    if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      throw new StreamingError("setup_unavailable", "Installationsguiden er midlertidigt utilgængelig. Prøv igen senere.", 503);
    }
    return url.href;
  }

  async function showGuide(interaction, url, registration, token) {
    const channels = Object.entries(registration.channels).map(([platform, channel]) => `Din ${platform === "youtube" ? "YouTube" : "Twitch"} kanal: ${channel.url}`).join("\n");
    const buttons = row(new ButtonBuilder().setLabel("Åbn installationsguiden").setEmoji("🔴").setStyle(ButtonStyle.Link).setURL(url),
      button("status", interaction.user.id, "Kontrollér OBS-forbindelse", ButtonStyle.Secondary));
    if (!token) buttons.addComponents(button("edit_channels", interaction.user.id, "Redigér kanaler og få ny nøgle"));

    await interaction.editReply({ content: (token
      ? "✅ **Dine kanaler er tilmeldt**\n\n"
      : "✅ **Du er allerede tilmeldt**\n\n")
      + (token ? `**Din personlige OBS-nøgle:**\n\`${token}\`\nNøglen vises kun i denne private besked. Del den ikke. Opdatér OBS, hvis du havde en nøgle i forvejen.\n\n`
        : "Din nøgle og dine kanaler er uændrede. Hvis du redigerer kanalerne, erstatter gemning din gamle nøgle.\n\n")
      + `Åbn [guiden](<${url}>) på den computer, hvor du bruger OBS. Forbindelsestesten er valgfri.\n\n`
      + channels,
      components: [buttons], allowedMentions: { parse: [] } });
  }

  async function overview(interaction) {
    const isAdmin = interaction.memberPermissions?.has(PermissionsBitField.Flags.Administrator)
      || interaction.member?.roles?.cache?.has(adminRoleId) || interaction.member?.roles?.includes?.(adminRoleId);
    if (!isAdmin) throw new StreamingError("forbidden", "Kun administratorer kan se streaming-overblikket.", 403);
    const registrations = (await service.overview()).sort((a, b) => a.discordId.localeCompare(b.discordId));
    const issues = await service.issues();
    const page = interaction.options.getInteger("page") || 1;
    const pages = Math.max(1, Math.ceil(registrations.length / 8));
    const selected = registrations.slice((Math.min(page, pages) - 1) * 8, Math.min(page, pages) * 8);
    const embed = new EmbedBuilder().setTitle("DZR Streaming").setColor(0x3498db)
      .setDescription(`${registrations.length} tilmeldte · Side ${Math.min(page, pages)}/${pages}\nAnnonceringer: <#${channelId}>`);
    for (const member of selected) {
      const channelLinks = Object.entries(member.channels).map(([platform, channel]) => `[${platform === "youtube" ? "YouTube" : "Twitch"}](${channel.url})`).join(" · ");
      const streamLinks = Object.entries(member.lastStreams || {}).map(([platform, stream]) => `[Seneste ${platform}-stream](${stream.url})`).join(" · ");
      const errors = [...new Set(issues.filter((item) => item.memberId === member.id).map((item) => item.lastError))];
      embed.addFields({ name: member.discordName.slice(0, 100), value: `<@${member.discordId}> · ${channelLinks}\nSenest gået live: ${stamp(member.lastLiveAt)}`
        + (streamLinks ? `\n${streamLinks}` : "") + (errors.length ? `\n⚠️ ${errors.join(", ")}` : "") });
    }
    await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
  }

  async function handle(interaction) {
    if (!isStreamingInteraction(interaction)) return false;
    const { commandName } = interaction;
    const [, action, owner, registrationId] = String(interaction.customId || "").split(":");
    const opensChannels = ["channels_new", "edit_channels"].includes(action) && interaction.isButton();
    const savesChannels = (action === "save_new" || (action === "save_edit" && registrationId)) && interaction.isModalSubmit();
    try {
      if (interaction.guildId !== guildId || interaction.user.bot) {
        throw new StreamingError("guild_required", "Brug kommandoen på DZR-serveren.", 403);
      }
      const userId = interaction.user.id;
      if (interaction.customId && owner !== userId) throw new StreamingError("not_owner", "Start dit eget flow med /streaming_add.", 403);

      // Slash and modal submissions can acknowledge before I/O. Buttons that open a modal cannot.
      if (commandName === "streaming_add" || savesChannels) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      }

      if (["streaming_add", "streaming_remove"].includes(commandName) || opensChannels || savesChannels || action === "remove") {
        const clubRoleId = await getClubRoleId();
        const eligible = clubRoleId && (interaction.member?.roles?.cache?.has(clubRoleId) || interaction.member?.roles?.includes?.(clubRoleId));
        if (!eligible) throw new StreamingError("club_member_required", "Streaming er kun tilgængelig for Club Members.", 403);
      }

      const url = commandName === "streaming_add" || opensChannels || savesChannels ? guideUrl() : null;

      if (opensChannels) {
        const registration = await service.getRegistration(userId);
        if (action === "channels_new" && registration) {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          await showGuide(interaction, url, registration);
        } else if (action === "edit_channels" && !registration) {
          throw new StreamingError("registration_changed", "Din tilmelding er ændret. Start igen med /streaming_add.", 409);
        } else {
          await interaction.showModal(channelModal(userId, registration));
        }
        return true;
      }

      if (!interaction.deferred) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (commandName === "streaming_add") {
        const existing = await service.getRegistration(userId);
        if (existing) await showGuide(interaction, url, existing);
        else await interaction.editReply({ content: "**Tilmeld din streaming til DZR**\n"
          + "Angiv mindst én af dine egne YouTube- eller Twitch-kanaler. Derefter får du din personlige OBS-nøgle og en enkel installationsguide i browseren.\n\n"
          + "Du kan også indsætte et link til en af dine YouTube-videoer; DZR finder kanalen.\n\n"
          + "Opsætningen er kun synlig for dig. Du behøver ikke forbinde din Google- eller Twitch-konto.",
        components: [row(button("channels_new", userId, "Angiv streamingkanaler"))] });
      } else if (savesChannels) {
        const replacing = action === "save_edit";
        const existing = replacing ? null : await service.getRegistration(userId);
        if (existing) await showGuide(interaction, url, existing);
        else {
          try {
            const { registration, token } = await service.enroll(userId, interaction.user.username, {
              youtube: interaction.fields.getTextInputValue("youtube"), twitch: interaction.fields.getTextInputValue("twitch"),
            }, replacing ? { expectedRegistrationId: registrationId } : { createOnly: true });
            await syncStreamerRole(interaction);
            await showGuide(interaction, url, registration, token);
          } catch (error) {
            if (replacing || !(error instanceof StreamingError) || error.code !== "registration_exists") throw error;
            // Another form won the transaction. Never display this attempt's discarded key.
            const registration = await service.getRegistration(userId);
            if (!registration) throw new StreamingError("registration_changed", "Din tilmelding er ændret. Start igen med /streaming_add.", 409);
            await showGuide(interaction, url, registration);
          }
        }
      } else if (commandName === "streaming_remove") {
        await interaction.editReply({ content: "Vil du afmelde din streaming? Din DZR-nøgle spærres, og ventende annonceringer stoppes. Fjern også scriptet fra OBS bagefter.",
          components: [row(button("remove", userId, "Afmeld min streaming", ButtonStyle.Danger), button("cancel", userId, "Behold tilmelding", ButtonStyle.Secondary))] });
      } else if (interaction.isButton() && action === "remove") {
        const removed = await service.remove(userId);
        await syncStreamerRole(interaction);
        await interaction.editReply({ content: removed ? "Du er afmeldt. Din nøgle virker ikke længere. Du kan nu fjerne dzr-stream.lua fra OBS." : "Du er ikke tilmeldt streaming." });
      } else if (interaction.isButton() && action === "cancel") {
        await interaction.editReply({ content: "Din tilmelding er uændret." });
      } else if (interaction.isButton() && action === "status") {
        const registration = await service.getRegistration(userId);
        await interaction.editReply({ content: registration?.lastCallbackAt
          ? `✅ DZR har modtaget et signal fra OBS ${stamp(registration.lastCallbackAt)}. En test sender ingen offentlig Discord-besked.`
          : "Der er endnu ikke modtaget et signal. Kontrollér din DZR key, og tryk Test forbindelse i OBS." });
      } else if (commandName === "streaming_overview") {
        await overview(interaction);
      } else {
        await interaction.editReply({ content: "Start igen med /streaming_add." });
      }
    } catch (error) {
      // In particular, never log Discord payloads: onboarding contains the one-time plaintext key.
      const content = error instanceof StreamingError ? error.userMessage : "DZR Streaming kunne ikke gennemføre handlingen. Prøv igen om lidt.";
      const retryChannels = savesChannels
        && error instanceof StreamingError && ["missing_channels", "invalid_channel", "channel_not_found", "channel_in_use"].includes(error.code);
      try {
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content,
          components: retryChannels ? [row(button(action === "save_edit" ? "edit_channels" : "channels_new",
            interaction.user.id, "Ret kanalerne og prøv igen"))] : [] });
        else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
      } catch { /* An expired interaction contains no recoverable reply path. */ }
    }
    return true;
  }

  return { handle };
}

module.exports = { createStreamingHandlers, isStreamingInteraction };
