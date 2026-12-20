const { addPollWatch, stopPollWatch } = require("../services/pollWatcher");

async function handlePollWatch(interaction) {
  const content = await addPollWatch(
    interaction.client,
    interaction.user,
    interaction.guildId,
    interaction.options.getString("link", true),
    interaction.options.getInteger("antal", true)
  );
  await interaction.editReply({ content, allowedMentions: { parse: [] } });
}

async function handlePollUnwatch(interaction) {
  const content = await stopPollWatch(interaction.user.id, interaction.options.getString("link"));
  await interaction.editReply({ content });
}

module.exports = { handlePollWatch, handlePollUnwatch };
