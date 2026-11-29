require("dotenv").config();

const {
  Client,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require("discord.js");
const fs = require("node:fs");
const path = require("node:path");

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;

if (!TOKEN || !CLIENT_ID || !GUILD_ID) {
  console.error("Missing DISCORD_TOKEN, CLIENT_ID, or GUILD_ID in environment variables.");
  process.exit(1);
}

const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "database.json");
fs.mkdirSync(DATA_DIR, { recursive: true });

function loadDB() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  } catch {
    return { guilds: {}, cases: [], nextCaseId: 1, tickets: {} };
  }
}
const db = loadDB();

function saveDB() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getConfig(guildId) {
  if (!db.guilds[guildId]) {
    db.guilds[guildId] = {
      staffRoleId: null,
      voidRoleId: null,
      infractionLogChannelId: null,
      promotionLogChannelId: null,
      moderationLogChannelId: null,
      securityLogChannelId: null,
      ticketLogChannelId: null,
      ticketCategoryId: null,
      ticketStaffRoleId: null,
      strikeRoles: { "strike 1": null, "strike 2": null, "strike 3": null },
      removalRoleIds: [],
      restorableRoleIds: [],
      terminationRoleIds: [],
    };
    saveDB();
  }
  return db.guilds[guildId];
}

function isAdmin(member) {
  return member.permissions.has(PermissionFlagsBits.Administrator);
}
function hasRole(member, roleId) {
  return Boolean(roleId && member.roles.cache.has(roleId));
}
function isStaff(member, config) {
  return isAdmin(member) || hasRole(member, config.staffRoleId);
}
function canVoid(member, config) {
  return isAdmin(member) || hasRole(member, config.voidRoleId);
}
function safeText(value, max = 900) {
  return String(value ?? "None").slice(0, max);
}
function durationMs(input) {
  if (!input) return null;
  const match = /^(\d+)(m|h|d)$/i.exec(input.trim());
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  return amount * (unit === "m" ? 60000 : unit === "h" ? 3600000 : 86400000);
}
function makeCase(guildId, type, userId, moderatorId, reason, extra = {}) {
  const record = {
    id: db.nextCaseId++,
    guildId,
    type,
    userId,
    moderatorId,
    reason,
    createdAt: Date.now(),
    voided: false,
    ...extra,
  };
  db.cases.push(record);
  saveDB();
  return record;
}
async function sendLog(guild, channelId, embed) {
  if (!channelId) return;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (channel && channel.isTextBased()) await channel.send({ embeds: [embed] }).catch(() => {});
}
function caseEmbed(record, title = `Case #${record.id}`) {
  return new EmbedBuilder()
    .setColor(record.voided ? 0x777777 : 0x2878d0)
    .setTitle(title)
    .addFields(
      { name: "Type", value: safeText(record.type), inline: true },
      { name: "User", value: `<@${record.userId}>`, inline: true },
      { name: "Moderator", value: `<@${record.moderatorId}>`, inline: true },
      { name: "Reason", value: safeText(record.reason) },
    )
    .setTimestamp(record.createdAt);
}
function optionRole(name, description, required = true) {
  return option => option.setName(name).setDescription(description).setRequired(required);
}

const commands = [
  new SlashCommandBuilder()
    .setName("setup").setDescription("Configure Bad Games Systems.")
    .addSubcommand(s => s.setName("staff-role").setDescription("Set the staff role.")
      .addRoleOption(o => o.setName("role").setDescription("Staff role").setRequired(true)))
    .addSubcommand(s => s.setName("void-role").setDescription("Set who can void cases.")
      .addRoleOption(o => o.setName("role").setDescription("Void permission role").setRequired(true)))
    .addSubcommand(s => s.setName("infraction-logs").setDescription("Set the infraction log channel.")
      .addChannelOption(o => o.setName("channel").setDescription("Log channel").addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName("promotion-logs").setDescription("Set the promotion log channel.")
      .addChannelOption(o => o.setName("channel").setDescription("Log channel").addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName("moderation-logs").setDescription("Set the moderation log channel.")
      .addChannelOption(o => o.setName("channel").setDescription("Log channel").addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName("security-logs").setDescription("Set the security log channel.")
      .addChannelOption(o => o.setName("channel").setDescription("Log channel").addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName("ticket-logs").setDescription("Set the ticket log channel.")
      .addChannelOption(o => o.setName("channel").setDescription("Log channel").addChannelTypes(ChannelType.GuildText).setRequired(true)))
    .addSubcommand(s => s.setName("ticket-category").setDescription("Set the ticket category.")
      .addChannelOption(o => o.setName("channel").setDescription("Category").addChannelTypes(ChannelType.GuildCategory).setRequired(true)))
    .addSubcommand(s => s.setName("ticket-staff-role").setDescription("Set the ticket staff role.")
      .addRoleOption(o => o.setName("role").setDescription("Ticket staff role").setRequired(true)))
    .addSubcommand(s => s.setName("strike-role").setDescription("Set a strike role.")
      .addStringOption(o => o.setName("strike").setDescription("Strike level").setRequired(true)
        .addChoices(
          { name: "Strike 1", value: "strike 1" },
          { name: "Strike 2", value: "strike 2" },
          { name: "Strike 3", value: "strike 3" },
        ))
      .addRoleOption(o => o.setName("role").setDescription("Role to assign").setRequired(true)))
    .addSubcommand(s => s.setName("removal-role").setDescription("Add a role removed during suspension/termination.")
      .addRoleOption(o => o.setName("role").setDescription("Role to remove").setRequired(true)))
    .addSubcommand(s => s.setName("restorable-role").setDescription("Allow a removed role to be restored.")
      .addRoleOption(o => o.setName("role").setDescription("Role that can be restored").setRequired(true)))
    .addSubcommand(s => s.setName("termination-role").setDescription("Add a role removed on termination.")
      .addRoleOption(o => o.setName("role").setDescription("Role to remove on termination").setRequired(true)))
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder().setName("infraction").setDescription("Issue a staff infraction.")
    .addSubcommand(s => s.setName("issue").setDescription("Issue an infraction.")
      .addUserOption(o => o.setName("user").setDescription("Staff member").setRequired(true))
      .addStringOption(o => o.setName("type").setDescription("Infraction type").setRequired(true)
        .addChoices(
          { name: "Warning", value: "warning" },
          { name: "Strike 1", value: "strike 1" },
          { name: "Strike 2", value: "strike 2" },
          { name: "Strike 3", value: "strike 3" },
          { name: "Suspend", value: "suspend" },
          { name: "Termination", value: "termination" },
        ))
      .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(true))
      .addStringOption(o => o.setName("duration").setDescription("Suspension duration, e.g. 2d or 12h").setRequired(false))),

  new SlashCommandBuilder().setName("moderation").setDescription("Moderation records.")
    .addSubcommand(s => s.setName("history").setDescription("View moderation history.")
      .addUserOption(o => o.setName("user").setDescription("User to look up").setRequired(false))),

  new SlashCommandBuilder().setName("void").setDescription("Void an infraction or promotion.")
    .addIntegerOption(o => o.setName("case-id").setDescription("Case number").setRequired(true).setMinValue(1))
    .addStringOption(o => o.setName("reason").setDescription("Reason for voiding").setRequired(true)),

  new SlashCommandBuilder().setName("promotion").setDescription("Issue a staff promotion.")
    .addSubcommand(s => s.setName("issue").setDescription("Promote a staff member.")
      .addUserOption(o => o.setName("user").setDescription("Staff member").setRequired(true))
      .addRoleOption(o => o.setName("role").setDescription("New role").setRequired(true))
      .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(true))),

  new SlashCommandBuilder().setName("ban").setDescription("Ban a member.")
    .addUserOption(o => o.setName("user").setDescription("Member").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(false)),
  new SlashCommandBuilder().setName("kick").setDescription("Kick a member.")
    .addUserOption(o => o.setName("user").setDescription("Member").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(false)),
  new SlashCommandBuilder().setName("timeout").setDescription("Timeout a member.")
    .addUserOption(o => o.setName("user").setDescription("Member").setRequired(true))
    .addStringOption(o => o.setName("duration").setDescription("Examples: 10m, 2h, 1d").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(false)),
  new SlashCommandBuilder().setName("untimeout").setDescription("Remove a member timeout.")
    .addUserOption(o => o.setName("user").setDescription("Member").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(false)),
  new SlashCommandBuilder().setName("purge").setDescription("Delete recent messages.")
    .addIntegerOption(o => o.setName("amount").setDescription("1–100 messages").setRequired(true).setMinValue(1).setMaxValue(100)),
  new SlashCommandBuilder().setName("lock").setDescription("Lock this channel."),
  new SlashCommandBuilder().setName("unlock").setDescription("Unlock this channel."),
  new SlashCommandBuilder().setName("slowmode").setDescription("Set channel slowmode.")
    .addIntegerOption(o => o.setName("seconds").setDescription("0–21600 seconds").setRequired(true).setMinValue(0).setMaxValue(21600)),

  new SlashCommandBuilder().setName("ticket").setDescription("Ticket system.")
    .addSubcommand(s => s.setName("panel").setDescription("Post the ticket panel."))
    .addSubcommand(s => s.setName("close").setDescription("Close this ticket."))
    .addSubcommand(s => s.setName("claim").setDescription("Claim this ticket."))
    .addSubcommand(s => s.setName("add").setDescription("Add a member to this ticket.")
      .addUserOption(o => o.setName("user").setDescription("Member to add").setRequired(true)))
    .addSubcommand(s => s.setName("remove").setDescription("Remove a member from this ticket.")
      .addUserOption(o => o.setName("user").setDescription("Member to remove").setRequired(true))),
].map(command => command.toJSON());

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember],
});

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(TOKEN);
  await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
  console.log("Registered slash commands.");
}

client.once("ready", () => {
  console.log(`Logged in as ${client.user.tag}`);
  setInterval(async () => {
    const now = Date.now();
    for (const record of db.cases) {
      if (record.guildId && record.type === "suspend" && !record.voided &&
          record.expiresAt && record.expiresAt <= now && !record.expired) {
        const guild = await client.guilds.fetch(record.guildId).catch(() => null);
        const member = guild ? await guild.members.fetch(record.userId).catch(() => null) : null;
        if (member) {
          const config = getConfig(record.guildId);
          for (const roleId of (record.restoreRoleIds || [])) {
            if (config.restorableRoleIds.includes(roleId) && guild.roles.cache.has(roleId)) {
              await member.roles.add(roleId).catch(() => {});
            }
          }
        }
        record.expired = true;
        saveDB();
      }
    }
  }, 60_000);
});

client.on("guildMemberAdd", async member => {
  const config = getConfig(member.guild.id);
  await sendLog(member.guild, config.securityLogChannelId,
    new EmbedBuilder().setColor(0x2ecc71).setTitle("Member Joined")
      .setDescription(`${member.user.tag} (${member.id})`).setTimestamp());
});
client.on("guildMemberRemove", async member => {
  const config = getConfig(member.guild.id);
  await sendLog(member.guild, config.securityLogChannelId,
    new EmbedBuilder().setColor(0xe74c3c).setTitle("Member Left")
      .setDescription(`${member.user.tag} (${member.id})`).setTimestamp());
});

client.on("interactionCreate", async interaction => {
  if (interaction.isButton()) {
    const config = getConfig(interaction.guildId);
    if (interaction.customId === "bgs_ticket_create") {
      const existing = Object.values(db.tickets).find(t => t.guildId === interaction.guildId &&
        t.userId === interaction.user.id && t.status === "open");
      if (existing) return interaction.reply({ content: `You already have an open ticket: <#${existing.channelId}>`, ephemeral: true });
      const overwrites = [
        { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
      ];
      if (config.ticketStaffRoleId) overwrites.push({
        id: config.ticketStaffRoleId,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory],
      });
      const channel = await interaction.guild.channels.create({
        name: `ticket-${interaction.user.username}`.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 90),
        type: ChannelType.GuildText,
        parent: config.ticketCategoryId || undefined,
        permissionOverwrites: overwrites,
      });
      db.tickets[channel.id] = { guildId: interaction.guildId, channelId: channel.id, userId: interaction.user.id, status: "open", claimedBy: null };
      saveDB();
      await channel.send({ content: `<@${interaction.user.id}> ${config.ticketStaffRoleId ? `<@&${config.ticketStaffRoleId}>` : ""}\nPlease describe your issue.` });
      return interaction.reply({ content: `Your ticket has been created: ${channel}`, ephemeral: true });
    }
    if (interaction.customId === "bgs_ticket_close") {
      const ticket = db.tickets[interaction.channelId];
      if (!ticket || ticket.status !== "open") return interaction.reply({ content: "This is not an open ticket.", ephemeral: true });
      if (interaction.user.id !== ticket.userId && !isStaff(interaction.member, config) && !hasRole(interaction.member, config.ticketStaffRoleId)) {
        return interaction.reply({ content: "You cannot close this ticket.", ephemeral: true });
      }
      ticket.status = "closed";
      saveDB();
      await interaction.channel.permissionOverwrites.edit(ticket.userId, { ViewChannel: false }).catch(() => {});
      await interaction.channel.setName(`closed-${interaction.channel.name}`.slice(0, 100)).catch(() => {});
      await interaction.reply({ content: "Ticket closed." });
      await sendLog(interaction.guild, config.ticketLogChannelId,
        new EmbedBuilder().setTitle("Ticket Closed").setDescription(`Ticket: ${interaction.channel}\nClosed by: ${interaction.user}`).setTimestamp());
      return;
    }
  }

  if (!interaction.isChatInputCommand() || !interaction.guild) return;
  const config = getConfig(interaction.guildId);
  const command = interaction.commandName;

  try {
    if (command === "setup") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const sub = interaction.options.getSubcommand();
      const role = interaction.options.getRole("role");
      const channel = interaction.options.getChannel("channel");
      const configMap = {
        "staff-role": "staffRoleId",
        "void-role": "voidRoleId",
        "infraction-logs": "infractionLogChannelId",
        "promotion-logs": "promotionLogChannelId",
        "moderation-logs": "moderationLogChannelId",
        "security-logs": "securityLogChannelId",
        "ticket-logs": "ticketLogChannelId",
        "ticket-category": "ticketCategoryId",
        "ticket-staff-role": "ticketStaffRoleId",
      };
      if (sub === "strike-role") {
        config.strikeRoles[interaction.options.getString("strike")] = role.id;
      } else if (sub === "removal-role") {
        if (!config.removalRoleIds.includes(role.id)) config.removalRoleIds.push(role.id);
      } else if (sub === "restorable-role") {
        if (!config.restorableRoleIds.includes(role.id)) config.restorableRoleIds.push(role.id);
      } else if (sub === "termination-role") {
        if (!config.terminationRoleIds.includes(role.id)) config.terminationRoleIds.push(role.id);
      } else {
        config[configMap[sub]] = role?.id || channel?.id;
      }
      saveDB();
      return interaction.reply({ content: `Setup updated: **${sub}**.`, ephemeral: true });
    }

    if (command === "infraction") {
      if (!isStaff(interaction.member, config)) return interaction.reply({ content: "You need the configured staff role.", ephemeral: true });
      const user = interaction.options.getUser("user");
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member) return interaction.reply({ content: "That member is not in this server.", ephemeral: true });
      const type = interaction.options.getString("type");
      const reason = interaction.options.getString("reason");
      const duration = interaction.options.getString("duration");
      let expiresAt = null;
      let restoreRoleIds = [];
      if (type === "suspend") {
        const ms = durationMs(duration);
        if (!ms) return interaction.reply({ content: "Suspension duration is required. Use a format like `12h`, `2d`, or `30m`.", ephemeral: true });
        expiresAt = Date.now() + ms;
        restoreRoleIds = member.roles.cache.filter(r => r.id !== interaction.guild.id && config.restorableRoleIds.includes(r.id)).map(r => r.id);
        const removeIds = config.removalRoleIds.filter(id => member.roles.cache.has(id));
        if (removeIds.length) await member.roles.remove(removeIds, `Suspended: ${reason}`);
      } else if (type === "termination") {
        const removeIds = [...new Set([...config.removalRoleIds, ...config.terminationRoleIds])].filter(id => member.roles.cache.has(id));
        if (removeIds.length) await member.roles.remove(removeIds, `Terminated: ${reason}`);
      } else if (type.startsWith("strike")) {
        const strikeRole = config.strikeRoles[type];
        if (strikeRole) await member.roles.add(strikeRole, `Issued ${type}: ${reason}`).catch(() => {});
      }
      const record = makeCase(interaction.guildId, type, user.id, interaction.user.id, reason, {
        expiresAt, restoreRoleIds, duration: duration || null,
      });
      await sendLog(interaction.guild, config.infractionLogChannelId, caseEmbed(record, "Infraction Issued"));
      return interaction.reply({ content: `Issued **${type}** to ${user}. Case #${record.id}.`, ephemeral: false });
    }

    if (command === "moderation") {
      if (!isStaff(interaction.member, config)) return interaction.reply({ content: "You need the configured staff role.", ephemeral: true });
      const user = interaction.options.getUser("user");
      const records = db.cases.filter(c => c.guildId === interaction.guildId && (!user || c.userId === user.id)).slice(-15).reverse();
      if (!records.length) return interaction.reply({ content: "No records found.", ephemeral: true });
      const embed = new EmbedBuilder().setTitle("Moderation History").setColor(0x2878d0)
        .setDescription(records.map(c => `**#${c.id}** • ${c.voided ? "VOIDED • " : ""}${c.type} • <@${c.userId}>\n${safeText(c.reason, 180)}`).join("\n\n"));
      return interaction.reply({ embeds: [embed], ephemeral: true });
    }

    if (command === "void") {
      if (!canVoid(interaction.member, config)) return interaction.reply({ content: "You are not allowed to void cases.", ephemeral: true });
      const id = interaction.options.getInteger("case-id");
      const reason = interaction.options.getString("reason");
      const record = db.cases.find(c => c.id === id && c.guildId === interaction.guildId);
      if (!record) return interaction.reply({ content: "Case not found.", ephemeral: true });
      if (record.voided) return interaction.reply({ content: "That case is already voided.", ephemeral: true });
      record.voided = true;
      record.voidReason = reason;
      record.voidedBy = interaction.user.id;
      if (record.type === "suspend" || record.type === "termination") {
        const member = await interaction.guild.members.fetch(record.userId).catch(() => null);
        if (member) for (const roleId of (record.restoreRoleIds || [])) {
          if (config.restorableRoleIds.includes(roleId) && interaction.guild.roles.cache.has(roleId)) {
            await member.roles.add(roleId).catch(() => {});
          }
        }
      }
      if (record.type.startsWith("strike")) {
        const another = db.cases.some(c => c.guildId === interaction.guildId && c.userId === record.userId &&
          c.type === record.type && c.id !== record.id && !c.voided);
        const roleId = config.strikeRoles[record.type];
        if (!another && roleId) {
          const member = await interaction.guild.members.fetch(record.userId).catch(() => null);
          if (member) await member.roles.remove(roleId).catch(() => {});
        }
      }
      saveDB();
      await sendLog(interaction.guild, config.infractionLogChannelId,
        new EmbedBuilder().setTitle(`Case #${id} Voided`).setColor(0x777777)
          .setDescription(`Voided by ${interaction.user}\nReason: ${safeText(reason)}`).setTimestamp());
      return interaction.reply({ content: `Case #${id} has been voided.`, ephemeral: false });
    }

    if (command === "promotion") {
      if (!isStaff(interaction.member, config)) return interaction.reply({ content: "You need the configured staff role.", ephemeral: true });
      const user = interaction.options.getUser("user");
      const role = interaction.options.getRole("role");
      const reason = interaction.options.getString("reason");
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member) return interaction.reply({ content: "That member is not in this server.", ephemeral: true });
      await member.roles.add(role, `Promotion: ${reason}`);
      const record = makeCase(interaction.guildId, "promotion", user.id, interaction.user.id, reason, { roleId: role.id });
      await sendLog(interaction.guild, config.promotionLogChannelId, caseEmbed(record, "Promotion Issued"));
      return interaction.reply({ content: `Promoted ${user} with ${role}. Case #${record.id}.` });
    }

    const moderationCommands = ["ban", "kick", "timeout", "untimeout", "purge", "lock", "unlock", "slowmode"];
    if (moderationCommands.includes(command)) {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers) &&
          !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        return interaction.reply({ content: "You need moderation permissions to use this command.", ephemeral: true });
      }
      let description = `${interaction.user} used /${command}`;
      const user = interaction.options.getUser("user");
      const reason = interaction.options.getString("reason") || "No reason provided.";
      if (command === "ban" || command === "kick" || command === "timeout" || command === "untimeout") {
        const member = await interaction.guild.members.fetch(user.id).catch(() => null);
        if (!member) return interaction.reply({ content: "Member not found in this server.", ephemeral: true });
        if (command === "ban") await member.ban({ reason });
        if (command === "kick") await member.kick(reason);
        if (command === "timeout") {
          const ms = durationMs(interaction.options.getString("duration"));
          if (!ms || ms > 28 * 86400000) return interaction.reply({ content: "Use a valid duration up to 28 days (e.g. 10m, 2h, 1d).", ephemeral: true });
          await member.timeout(ms, reason);
        }
        if (command === "untimeout") await member.timeout(null, reason);
        description += `\nTarget: ${user}\nReason: ${reason}`;
      } else if (command === "purge") {
        const amount = interaction.options.getInteger("amount");
        const deleted = await interaction.channel.bulkDelete(amount, true);
        return interaction.reply({ content: `Deleted ${deleted.size} messages.`, ephemeral: true });
      } else if (command === "lock" || command === "unlock") {
        const everyone = interaction.guild.roles.everyone;
        await interaction.channel.permissionOverwrites.edit(everyone, {
          SendMessages: command === "unlock" ? null : false,
        });
        description += `\nChannel: ${interaction.channel}`;
      } else if (command === "slowmode") {
        const seconds = interaction.options.getInteger("seconds");
        await interaction.channel.setRateLimitPerUser(seconds);
        description += `\nSlowmode: ${seconds} seconds`;
      }
      await sendLog(interaction.guild, config.moderationLogChannelId,
        new EmbedBuilder().setTitle("Moderation Action").setDescription(description).setColor(0x2878d0).setTimestamp());
      return interaction.reply({ content: `Successfully ran /${command}.`, ephemeral: true });
    }

    if (command === "ticket") {
      const sub = interaction.options.getSubcommand();
      if (sub === "panel") {
        if (!isStaff(interaction.member, config)) return interaction.reply({ content: "You need the configured staff role.", ephemeral: true });
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId("bgs_ticket_create").setLabel("Create Ticket").setStyle(ButtonStyle.Primary)
        );
        return interaction.reply({ content: "Ticket panel posted.", ephemeral: true })
          .then(() => interaction.channel.send({
            embeds: [new EmbedBuilder().setTitle("Support Tickets").setDescription("Press the button below to open a support ticket.").setColor(0x2878d0)],
            components: [row],
          }));
      }
      const ticket = db.tickets[interaction.channelId];
      if (!ticket || ticket.status !== "open") return interaction.reply({ content: "This command must be used in an open ticket.", ephemeral: true });
      const isTicketStaff = isStaff(interaction.member, config) || hasRole(interaction.member, config.ticketStaffRoleId);
      if (sub === "close") {
        if (interaction.user.id !== ticket.userId && !isTicketStaff) return interaction.reply({ content: "You cannot close this ticket.", ephemeral: true });
        ticket.status = "closed";
        saveDB();
        await interaction.channel.permissionOverwrites.edit(ticket.userId, { ViewChannel: false }).catch(() => {});
        await interaction.channel.setName(`closed-${interaction.channel.name}`.slice(0, 100)).catch(() => {});
        return interaction.reply({ content: "Ticket closed." });
      }
      if (!isTicketStaff) return interaction.reply({ content: "Ticket staff only.", ephemeral: true });
      if (sub === "claim") {
        ticket.claimedBy = interaction.user.id;
        saveDB();
        return interaction.reply({ content: `Ticket claimed by ${interaction.user}.` });
      }
      const target = interaction.options.getUser("user");
      if (sub === "add") {
        await interaction.channel.permissionOverwrites.edit(target.id, {
          ViewChannel: true, SendMessages: true, ReadMessageHistory: true,
        });
        return interaction.reply({ content: `Added ${target} to the ticket.` });
      }
      if (sub === "remove") {
        await interaction.channel.permissionOverwrites.delete(target.id).catch(() => {});
        return interaction.reply({ content: `Removed ${target} from the ticket.` });
      }
    }
  } catch (error) {
    console.error(error);
    const response = { content: `Something went wrong: ${safeText(error.message, 300)}`, ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.followUp(response).catch(() => {});
    else await interaction.reply(response).catch(() => {});
  }
});

registerCommands().catch(error => {
  console.error("Slash command registration failed:", error);
  process.exit(1);
});
client.on("error", console.error);
console.log("Attempting Discord login...", TOKEN ? "Token found" : "Token missing");
client.login(TOKEN).catch(error => {
  console.error("Discord login failed:", error);
});
