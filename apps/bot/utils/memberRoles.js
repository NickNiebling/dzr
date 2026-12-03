async function setMemberRole(guild, userId, roleId, add) {
  try {
    const member = await guild.members.fetch(userId);
    if (add) await member.roles.add(roleId);
    else await member.roles.remove(roleId);
    return true;
  } catch (error) {
    console.warn("Discord member role update failed", { guildId: guild?.id, userId, roleId, add, code: error?.code });
    return false;
  }
}

module.exports = { setMemberRole };
