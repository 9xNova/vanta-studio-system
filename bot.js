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
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");

const fs = require("node:fs");
const path = require("node:path");

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;

if (!TOKEN || !CLIENT_ID || !GUILD_ID) {
  console.error("Missing DISCORD_TOKEN, CLIENT_ID, or GUILD_ID.");
  process.exit(1);
}

const DATA_DIR = path.join(__dirname, "data");
const DB_FILE = path.join(DATA_DIR, "database.json");

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadDB() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  } catch {
    return {
      guilds: {},
      cases: [],
      nextCaseId: 1,
      tickets: {},
    };
  }
}

const db = loadDB();

function saveDB() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getConfig(guildId) {
  if (!db.guilds[guildId]) {
    db.guilds[guildId] = {};
  }

  const config = db.guilds[guildId];

  const defaults = {
    staffRoleId: null,
    voidRoleId: null,
    infractionLogChannelId: null,
    promotionLogChannelId: null,
    moderationLogChannelId: null,
    securityLogChannelId: null,
    ticketLogChannelId: null,
    ticketCategoryId: null,
    ticketPanelChannelId: null,
    ticketOptions: [],
    strikeRoles: {
      "strike 1": null,
      "strike 2": null,
      "strike 3": null,
    },
    removalRoleIds: [],
    restorableRoleIds: [],
    terminationRoleIds: [],
  };

  for (const [key, value] of Object.entries(defaults)) {
    if (config[key] === undefined) {
      config[key] = value;
    }
  }

  saveDB();
  return config;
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

  return amount * (
    unit === "m" ? 60000 :
    unit === "h" ? 3600000 :
    86400000
  );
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

  if (channel && channel.isTextBased()) {
    await channel.send({ embeds: [embed] }).catch(() => {});
  }
}

function caseEmbed(record, title = `Case #${record.id}`) {
  return new EmbedBuilder()
    .setColor(record.voided ? 0x777777 : 0x2878d0)
    .setTitle(title)
    .addFields(
      { name: "Type", value: safeText(record.type), inline: true },
      { name: "User", value: `<@${record.userId}>`, inline: true },
      { name: "Moderator", value: `<@${record.moderatorId}>`, inline: true },
      { name: "Reason", value: safeText(record.reason) }
    )
    .setTimestamp(record.createdAt);
}

// =====================================
// TICKET SYSTEM
// =====================================

const priorities = {
  low: {
    emoji: "🔵",
    color: 0x3498db,
    label: "Low",
  },
  normal: {
    emoji: "🟢",
    color: 0x2ecc71,
    label: "Normal",
  },
  high: {
    emoji: "🟡",
    color: 0xf1c40f,
    label: "High",
  },
  urgent: {
    emoji: "🔴",
    color: 0xe74c3c,
    label: "Urgent",
  },
};

function ticketEmbed(ticket) {
  const priority = priorities[ticket.priority || "normal"];

  return new EmbedBuilder()
    .setColor(priority.color)
    .setTitle(`${priority.emoji} ${ticket.optionName} Ticket`)
    .setDescription(
      `Welcome to your support ticket.\n\n` +
      `**Opened by:** <@${ticket.userId}>\n` +
      `**Department:** ${ticket.optionName}\n` +
      `**Priority:** ${priority.label}\n` +
      `**Claimed by:** ${ticket.claimedBy ? `<@${ticket.claimedBy}>` : "Unclaimed"}\n\n` +
      "Please describe your issue below."
    )
    .setTimestamp();
}

function ticketButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("ticket_claim")
      .setLabel("Claim")
      .setEmoji("🙋")
      .setStyle(ButtonStyle.Primary),

    new ButtonBuilder()
      .setCustomId("ticket_close")
      .setLabel("Close")
      .setEmoji("🔒")
      .setStyle(ButtonStyle.Danger)
  );
}

function ticketPanel(config) {
  const options = config.ticketOptions || [];

  const menu = new StringSelectMenuBuilder()
    .setCustomId("ticket_option_select")
    .setPlaceholder("Choose a ticket department")
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(
      options.slice(0, 25).map((option, index) => ({
        label: option.name.slice(0, 100),
        description: (option.description || "Open a ticket").slice(0, 100),
        value: String(index),
      }))
    );

  return new ActionRowBuilder().addComponents(menu);
}

async function createTicket(interaction, option) {
  const config = getConfig(interaction.guildId);

  const existing = Object.values(db.tickets).find(ticket =>
    ticket.guildId === interaction.guildId &&
    ticket.userId === interaction.user.id &&
    ticket.status === "open"
  );

  if (existing) {
    return interaction.reply({
      content: `You already have an open ticket: <#${existing.channelId}>`,
      ephemeral: true,
    });
  }

  const staffRole = await interaction.guild.roles
    .fetch(option.roleId)
    .catch(() => null);

  if (!staffRole) {
    return interaction.reply({
      content: "The staff role for this ticket option no longer exists. Contact an administrator.",
      ephemeral: true,
    });
  }

  const channel = await interaction.guild.channels.create({
    name: `ticket-${option.name}-${interaction.user.username}`
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")
      .slice(0, 90),

    type: ChannelType.GuildText,

    parent: config.ticketCategoryId || undefined,

    permissionOverwrites: [
      {
        id: interaction.guild.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: interaction.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      {
        id: staffRole.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      {
        id: interaction.client.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels,
        ],
      },
    ],
  });

  const ticket = {
    guildId: interaction.guildId,
    channelId: channel.id,
    userId: interaction.user.id,
    staffRoleId: staffRole.id,
    optionName: option.name,
    status: "open",
    claimedBy: null,
    priority: "normal",
    createdAt: Date.now(),
    messageId: null,
  };

  db.tickets[channel.id] = ticket;
  saveDB();

  const message = await channel.send({
    content: `<@${interaction.user.id}> <@&${staffRole.id}>`,
    embeds: [ticketEmbed(ticket)],
    components: [ticketButtons()],
    allowedMentions: {
      users: [interaction.user.id],
      roles: [staffRole.id],
    },
  });

  ticket.messageId = message.id;
  saveDB();

  return interaction.reply({
    content: `Your ticket has been created: ${channel}`,
    ephemeral: true,
  });
}

async function closeTicket(interaction, ticket) {
  const config = getConfig(interaction.guildId);

  if (
    interaction.user.id !== ticket.userId &&
    !isAdmin(interaction.member) &&
    !hasRole(interaction.member, ticket.staffRoleId)
  ) {
    return interaction.reply({
      content: "You cannot close this ticket.",
      ephemeral: true,
    });
  }

  ticket.status = "closed";
  ticket.closedBy = interaction.user.id;
  ticket.closedAt = Date.now();

  saveDB();

  await sendLog(
    interaction.guild,
    config.ticketLogChannelId,
    new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle("Ticket Closed")
      .setDescription(
        `**Ticket:** #${interaction.channel.name}\n` +
        `**Opened by:** <@${ticket.userId}>\n` +
        `**Closed by:** ${interaction.user}`
      )
      .setTimestamp()
  );

  await interaction.reply({
    content: "Ticket closed. This channel will be deleted shortly.",
    ephemeral: true,
  });

  setTimeout(async () => {
    await interaction.channel.delete("Ticket closed").catch(() => {});
    delete db.tickets[ticket.channelId];
    saveDB();
  }, 2000);
}

// =====================================
// SETUP MENU
// =====================================

function setupMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("setup_menu")
      .setPlaceholder("Choose what you want to configure")
      .addOptions(
        {
          label: "Ticket Settings",
          description: "Configure ticket options, roles, and channels",
          value: "tickets",
          emoji: "🎫",
        },
        {
          label: "Staff Roles",
          description: "Configure staff and void permissions",
          value: "roles",
          emoji: "👥",
        },
        {
          label: "Log Channels",
          description: "Configure moderation and activity logs",
          value: "logs",
          emoji: "📋",
        },
        {
          label: "Strike Roles",
          description: "Configure strike 1, 2, and 3 roles",
          value: "strikes",
          emoji: "⚠️",
        }
      )
  );
}

function makeModal(id, title, fields) {
  const modal = new ModalBuilder()
    .setCustomId(id)
    .setTitle(title);

  for (const field of fields) {
    const input = new TextInputBuilder()
      .setCustomId(field.id)
      .setLabel(field.label)
      .setStyle(field.multiline ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(false)
      .setPlaceholder(field.placeholder || "Leave blank to keep the current setting");

    modal.addComponents(
      new ActionRowBuilder().addComponents(input)
    );
  }

  return modal;
}

// =====================================
// COMMANDS
// =====================================

const commands = [
  new SlashCommandBuilder()
    .setName("setup")
    .setDescription("Open the Vanta Systems configuration menu.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName("infraction")
    .setDescription("Issue a staff infraction.")
    .addSubcommand(s =>
      s.setName("issue")
        .setDescription("Issue an infraction.")
        .addUserOption(o =>
          o.setName("user").setDescription("Staff member").setRequired(true)
        )
        .addStringOption(o =>
          o.setName("type")
            .setDescription("Infraction type")
            .setRequired(true)
            .addChoices(
              { name: "Warning", value: "warning" },
              { name: "Strike 1", value: "strike 1" },
              { name: "Strike 2", value: "strike 2" },
              { name: "Strike 3", value: "strike 3" },
              { name: "Suspend", value: "suspend" },
              { name: "Termination", value: "termination" }
            )
        )
        .addStringOption(o =>
          o.setName("reason").setDescription("Reason").setRequired(true)
        )
        .addStringOption(o =>
          o.setName("duration").setDescription("Suspension duration, e.g. 2d or 12h").setRequired(false)
        )
    ),

  new SlashCommandBuilder()
    .setName("moderation")
    .setDescription("Moderation records.")
    .addSubcommand(s =>
      s.setName("history")
        .setDescription("View moderation history.")
        .addUserOption(o =>
          o.setName("user").setDescription("User to look up").setRequired(false)
        )
    ),

  new SlashCommandBuilder()
    .setName("void")
    .setDescription("Void an infraction or promotion.")
    .addIntegerOption(o =>
      o.setName("case-id").setDescription("Case number").setRequired(true).setMinValue(1)
    )
    .addStringOption(o =>
      o.setName("reason").setDescription("Reason for voiding").setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName("promotion")
    .setDescription("Issue a staff promotion.")
    .addSubcommand(s =>
      s.setName("issue")
        .setDescription("Promote a staff member.")
        .addUserOption(o =>
          o.setName("user").setDescription("Staff member").setRequired(true)
        )
        .addRoleOption(o =>
          o.setName("role").setDescription("New role").setRequired(true)
        )
        .addStringOption(o =>
          o.setName("reason").setDescription("Reason").setRequired(true)
        )
    ),

  new SlashCommandBuilder()
    .setName("ban")
    .setDescription("Ban a member.")
    .addUserOption(o =>
      o.setName("user").setDescription("Member").setRequired(true)
    )
    .addStringOption(o =>
      o.setName("reason").setDescription("Reason").setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName("kick")
    .setDescription("Kick a member.")
    .addUserOption(o =>
      o.setName("user").setDescription("Member").setRequired(true)
    )
    .addStringOption(o =>
      o.setName("reason").setDescription("Reason").setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName("timeout")
    .setDescription("Timeout a member.")
    .addUserOption(o =>
      o.setName("user").setDescription("Member").setRequired(true)
    )
    .addStringOption(o =>
      o.setName("duration").setDescription("Examples: 10m, 2h, 1d").setRequired(true)
    )
    .addStringOption(o =>
      o.setName("reason").setDescription("Reason").setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName("untimeout")
    .setDescription("Remove a member timeout.")
    .addUserOption(o =>
      o.setName("user").setDescription("Member").setRequired(true)
    )
    .addStringOption(o =>
      o.setName("reason").setDescription("Reason").setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName("purge")
    .setDescription("Delete recent messages.")
    .addIntegerOption(o =>
      o.setName("amount").setDescription("1–100 messages").setRequired(true).setMinValue(1).setMaxValue(100)
    ),

  new SlashCommandBuilder()
    .setName("lock")
    .setDescription("Lock this channel."),

  new SlashCommandBuilder()
    .setName("unlock")
    .setDescription("Unlock this channel."),

  new SlashCommandBuilder()
    .setName("slowmode")
    .setDescription("Set channel slowmode.")
    .addIntegerOption(o =>
      o.setName("seconds").setDescription("0–21600 seconds").setRequired(true).setMinValue(0).setMaxValue(21600)
    ),

  new SlashCommandBuilder()
    .setName("ticket")
    .setDescription("Ticket system.")

    .addSubcommand(s =>
      s.setName("panel").setDescription("Post the ticket panel.")
    )

    .addSubcommand(s =>
      s.setName("close").setDescription("Close and delete this ticket.")
    )

    .addSubcommand(s =>
      s.setName("claim").setDescription("Claim this ticket.")
    )

    .addSubcommand(s =>
      s.setName("priority")
        .setDescription("Change the ticket priority.")
        .addStringOption(o =>
          o.setName("level")
            .setDescription("Priority level")
            .setRequired(true)
            .addChoices(
              { name: "Low", value: "low" },
              { name: "Normal", value: "normal" },
              { name: "High", value: "high" },
              { name: "Urgent", value: "urgent" }
            )
        )
    )

    .addSubcommand(s =>
      s.setName("add")
        .setDescription("Add a member to this ticket.")
        .addUserOption(o =>
          o.setName("user").setDescription("Member to add").setRequired(true)
        )
    )

    .addSubcommand(s =>
      s.setName("remove")
        .setDescription("Remove a member from this ticket.")
        .addUserOption(o =>
          o.setName("user").setDescription("Member to remove").setRequired(true)
        )
    ),
].map(command => command.toJSON());

// =====================================
// CLIENT
// =====================================

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [
    Partials.Channel,
    Partials.Message,
    Partials.GuildMember,
  ],
});

// =====================================
// READY
// =====================================

client.once("ready", () => {
  console.log(`Vanta Systems logged in as ${client.user.tag}`);

  setInterval(async () => {
    const now = Date.now();

    for (const record of db.cases) {
      if (
        record.guildId &&
        record.type === "suspend" &&
        !record.voided &&
        record.expiresAt &&
        record.expiresAt <= now &&
        !record.expired
      ) {
        const guild = await client.guilds.fetch(record.guildId).catch(() => null);
        const member = guild
          ? await guild.members.fetch(record.userId).catch(() => null)
          : null;

        if (member) {
          const config = getConfig(record.guildId);

          for (const roleId of record.restoreRoleIds || []) {
            if (
              config.restorableRoleIds.includes(roleId) &&
              guild.roles.cache.has(roleId)
            ) {
              await member.roles.add(roleId).catch(() => {});
            }
          }
        }

        record.expired = true;
        saveDB();
      }
    }
  }, 60000);
});

// =====================================
// MEMBER LOGS
// =====================================

client.on("guildMemberAdd", async member => {
  const config = getConfig(member.guild.id);

  await sendLog(
    member.guild,
    config.securityLogChannelId,
    new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle("Member Joined")
      .setDescription(`${member.user.tag} (${member.id})`)
      .setTimestamp()
  );
});

client.on("guildMemberRemove", async member => {
  const config = getConfig(member.guild.id);

  await sendLog(
    member.guild,
    config.securityLogChannelId,
    new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle("Member Left")
      .setDescription(`${member.user.tag} (${member.id})`)
      .setTimestamp()
  );
});

// =====================================
// INTERACTIONS
// =====================================

client.on("interactionCreate", async interaction => {
  if (!interaction.guild) return;

  const config = getConfig(interaction.guildId);

  try {

    // SETUP MENU
    if (interaction.isChatInputCommand() && interaction.commandName === "setup") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({
          content: "Administrator permission required.",
          ephemeral: true,
        });
      }

      return interaction.reply({
        content: "**Vanta Systems Configuration**\nChoose a section below to configure your server.",
        components: [setupMenu()],
        ephemeral: true,
      });
    }

    // SETUP SELECT MENU
    if (interaction.isStringSelectMenu() && interaction.customId === "setup_menu") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({
          content: "Administrator permission required.",
          ephemeral: true,
        });
      }

      const selected = interaction.values[0];

      if (selected === "tickets") {
        return interaction.showModal(makeModal(
          "setup_tickets",
          "Ticket Configuration",
          [
            {
              id: "category",
              label: "Ticket Category ID",
            },
            {
              id: "panel",
              label: "Ticket Panel Channel ID",
            },
            {
              id: "logs",
              label: "Ticket Log Channel ID",
            },
            {
              id: "options",
              label: "Ticket Options",
              multiline: true,
              placeholder: "General | ROLE_ID | General support\nStaff | ROLE_ID | Staff assistance",
            },
          ]
        ));
      }

      if (selected === "roles") {
        return interaction.showModal(makeModal(
          "setup_roles",
          "Staff Role Configuration",
          [
            { id: "staff", label: "Staff Role ID" },
            { id: "void", label: "Void Permission Role ID" },
            { id: "removal", label: "Removal Role IDs (comma separated)" },
            { id: "restorable", label: "Restorable Role IDs (comma separated)" },
            { id: "termination", label: "Termination Role IDs (comma separated)" },
          ]
        ));
      }

      if (selected === "logs") {
        return interaction.showModal(makeModal(
          "setup_logs",
          "Log Channel Configuration",
          [
            { id: "infraction", label: "Infraction Log Channel ID" },
            { id: "promotion", label: "Promotion Log Channel ID" },
            { id: "moderation", label: "Moderation Log Channel ID" },
            { id: "security", label: "Security Log Channel ID" },
          ]
        ));
      }

      if (selected === "strikes") {
        return interaction.showModal(makeModal(
          "setup_strikes",
          "Strike Role Configuration",
          [
            { id: "strike1", label: "Strike 1 Role ID" },
            { id: "strike2", label: "Strike 2 Role ID" },
            { id: "strike3", label: "Strike 3 Role ID" },
          ]
        ));
      }
    }

    // SETUP MODALS
    if (interaction.isModalSubmit()) {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({
          content: "Administrator permission required.",
          ephemeral: true,
        });
      }

      if (interaction.customId === "setup_tickets") {
        const category = interaction.fields.getTextInputValue("category").trim();
        const panel = interaction.fields.getTextInputValue("panel").trim();
        const logs = interaction.fields.getTextInputValue("logs").trim();
        const optionsText = interaction.fields.getTextInputValue("options").trim();

        if (category) config.ticketCategoryId = category;
        if (panel) config.ticketPanelChannelId = panel;
        if (logs) config.ticketLogChannelId = logs;

        if (optionsText) {
          const options = optionsText.split("\n")
            .map(line => line.split("|").map(part => part.trim()))
            .filter(parts => parts.length >= 2 && parts[0] && parts[1])
            .map(parts => ({
              name: parts[0].slice(0, 100),
              roleId: parts[1],
              description: (parts[2] || "Open a support ticket").slice(0, 100),
            }));

          if (options.length > 25) {
            return interaction.reply({
              content: "You can configure a maximum of 25 ticket options.",
              ephemeral: true,
            });
          }

          config.ticketOptions = options;
        }

        saveDB();

        return interaction.reply({
          content:
            "Ticket settings saved.\n\n" +
            "To configure options, use this format, one per line:\n" +
            "`General | STAFF_ROLE_ID | General support`\n" +
            "`Staff | STAFF_ROLE_ID | Staff assistance`\n\n" +
            "Use `/ticket panel` to post your panel.",
          ephemeral: true,
        });
      }

      if (interaction.customId === "setup_roles") {
        const staff = interaction.fields.getTextInputValue("staff").trim();
        const voidRole = interaction.fields.getTextInputValue("void").trim();
        const removal = interaction.fields.getTextInputValue("removal").trim();
        const restorable = interaction.fields.getTextInputValue("restorable").trim();
        const termination = interaction.fields.getTextInputValue("termination").trim();

        if (staff) config.staffRoleId = staff;
        if (voidRole) config.voidRoleId = voidRole;
        if (removal) config.removalRoleIds = removal.split(",").map(x => x.trim()).filter(Boolean);
        if (restorable) config.restorableRoleIds = restorable.split(",").map(x => x.trim()).filter(Boolean);
        if (termination) config.terminationRoleIds = termination.split(",").map(x => x.trim()).filter(Boolean);

        saveDB();

        return interaction.reply({
          content: "Staff role settings saved.",
          ephemeral: true,
        });
      }

      if (interaction.customId === "setup_logs") {
        const fields = {
          infraction: "infractionLogChannelId",
          promotion: "promotionLogChannelId",
          moderation: "moderationLogChannelId",
          security: "securityLogChannelId",
        };

        for (const [field, key] of Object.entries(fields)) {
          const value = interaction.fields.getTextInputValue(field).trim();
          if (value) config[key] = value;
        }

        saveDB();

        return interaction.reply({
          content: "Log channel settings saved.",
          ephemeral: true,
        });
      }

      if (interaction.customId === "setup_strikes") {
        const strike1 = interaction.fields.getTextInputValue("strike1").trim();
        const strike2 = interaction.fields.getTextInputValue("strike2").trim();
        const strike3 = interaction.fields.getTextInputValue("strike3").trim();

        if (strike1) config.strikeRoles["strike 1"] = strike1;
        if (strike2) config.strikeRoles["strike 2"] = strike2;
        if (strike3) config.strikeRoles["strike 3"] = strike3;

        saveDB();

        return interaction.reply({
          content: "Strike role settings saved.",
          ephemeral: true,
        });
      }
    }

    // TICKET OPTION SELECT
    if (interaction.isStringSelectMenu() && interaction.customId === "ticket_option_select") {
      const index = Number(interaction.values[0]);
      const option = config.ticketOptions[index];

      if (!option) {
        return interaction.reply({
          content: "That ticket option is no longer available.",
          ephemeral: true,
        });
      }

      return createTicket(interaction, option);
    }

    // TICKET BUTTONS
    if (interaction.isButton()) {
      const ticket = db.tickets[interaction.channelId];

      if (interaction.customId === "ticket_claim") {
        if (!ticket || ticket.status !== "open") {
          return interaction.reply({
            content: "This is not an open ticket.",
            ephemeral: true,
          });
        }

        if (
          !isAdmin(interaction.member) &&
          !hasRole(interaction.member, ticket.staffRoleId)
        ) {
          return interaction.reply({
            content: "Only this ticket's assigned staff can claim it.",
            ephemeral: true,
          });
        }

        if (ticket.claimedBy) {
          return interaction.reply({
            content: `This ticket has already been claimed by <@${ticket.claimedBy}>.`,
            ephemeral: true,
          });
        }

        ticket.claimedBy = interaction.user.id;
        saveDB();

        await interaction.message.edit({
          embeds: [ticketEmbed(ticket)],
          components: [ticketButtons()],
        });

        return interaction.reply({
          content: `You claimed this ticket.`,
          ephemeral: true,
        });
      }

      if (interaction.customId === "ticket_close") {
        if (!ticket || ticket.status !== "open") {
          return interaction.reply({
            content: "This is not an open ticket.",
            ephemeral: true,
          });
        }

        return closeTicket(interaction, ticket);
      }
    }

    if (!interaction.isChatInputCommand()) return;

    const command = interaction.commandName;

    // SETUP IS HANDLED ABOVE

    if (command === "infraction") {
      if (!isStaff(interaction.member, config)) {
        return interaction.reply({
          content: "You need the configured staff role.",
          ephemeral: true,
        });
      }

      const user = interaction.options.getUser("user");
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);

      if (!member) {
        return interaction.reply({
          content: "That member is not in this server.",
          ephemeral: true,
        });
      }

      const type = interaction.options.getString("type");
      const reason = interaction.options.getString("reason");
      const duration = interaction.options.getString("duration");

      let expiresAt = null;
      let restoreRoleIds = [];

      if (type === "suspend") {
        const ms = durationMs(duration);

        if (!ms) {
          return interaction.reply({
            content: "Suspension duration is required. Use 12h, 2d, or 30m.",
            ephemeral: true,
          });
        }

        expiresAt = Date.now() + ms;

        restoreRoleIds = member.roles.cache
          .filter(role =>
            role.id !== interaction.guild.id &&
            config.restorableRoleIds.includes(role.id)
          )
          .map(role => role.id);

        const removeIds = config.removalRoleIds.filter(id =>
          member.roles.cache.has(id)
        );

        if (removeIds.length) {
          await member.roles.remove(removeIds, `Suspended: ${reason}`);
        }
      }

      if (type === "termination") {
        const removeIds = [
          ...new Set([
            ...config.removalRoleIds,
            ...config.terminationRoleIds,
          ]),
        ].filter(id => member.roles.cache.has(id));

        if (removeIds.length) {
          await member.roles.remove(removeIds, `Terminated: ${reason}`);
        }
      }

      if (type.startsWith("strike")) {
        const strikeRole = config.strikeRoles[type];

        if (strikeRole) {
          await member.roles.add(strikeRole, `Issued ${type}: ${reason}`).catch(() => {});
        }
      }

      const record = makeCase(
        interaction.guildId,
        type,
        user.id,
        interaction.user.id,
        reason,
        {
          expiresAt,
          restoreRoleIds,
          duration: duration || null,
        }
      );

      await sendLog(
        interaction.guild,
        config.infractionLogChannelId,
        caseEmbed(record, "Infraction Issued")
      );

      return interaction.reply({
        content: `Issued **${type}** to ${user}. Case #${record.id}.`,
      });
    }

    if (command === "moderation") {
      if (!isStaff(interaction.member, config)) {
        return interaction.reply({
          content: "You need the configured staff role.",
          ephemeral: true,
        });
      }

      const user = interaction.options.getUser("user");

      const records = db.cases
        .filter(record =>
          record.guildId === interaction.guildId &&
          (!user || record.userId === user.id)
        )
        .slice(-15)
        .reverse();

      if (!records.length) {
        return interaction.reply({
          content: "No records found.",
          ephemeral: true,
        });
      }

      const embed = new EmbedBuilder()
        .setTitle("Moderation History")
        .setColor(0x2878d0)
        .setDescription(
          records.map(record =>
            `**#${record.id}** • ${record.voided ? "VOIDED • " : ""}${record.type} • <@${record.userId}>\n${safeText(record.reason, 180)}`
          ).join("\n\n")
        );

      return interaction.reply({
        embeds: [embed],
        ephemeral: true,
      });
    }

    if (command === "void") {
      if (!canVoid(interaction.member, config)) {
        return interaction.reply({
          content: "You are not allowed to void cases.",
          ephemeral: true,
        });
      }

      const id = interaction.options.getInteger("case-id");
      const reason = interaction.options.getString("reason");

      const record = db.cases.find(caseRecord =>
        caseRecord.id === id &&
        caseRecord.guildId === interaction.guildId
      );

      if (!record) {
        return interaction.reply({
          content: "Case not found.",
          ephemeral: true,
        });
      }

      if (record.voided) {
        return interaction.reply({
          content: "That case is already voided.",
          ephemeral: true,
        });
      }

      record.voided = true;
      record.voidReason = reason;
      record.voidedBy = interaction.user.id;

      if (record.type === "suspend" || record.type === "termination") {
        const member = await interaction.guild.members
          .fetch(record.userId)
          .catch(() => null);

        if (member) {
          for (const roleId of record.restoreRoleIds || []) {
            if (
              config.restorableRoleIds.includes(roleId) &&
              interaction.guild.roles.cache.has(roleId)
            ) {
              await member.roles.add(roleId).catch(() => {});
            }
          }
        }
      }

      if (record.type.startsWith("strike")) {
        const another = db.cases.some(caseRecord =>
          caseRecord.guildId === interaction.guildId &&
          caseRecord.userId === record.userId &&
          caseRecord.type === record.type &&
          caseRecord.id !== record.id &&
          !caseRecord.voided
        );

        const roleId = config.strikeRoles[record.type];

        if (!another && roleId) {
          const member = await interaction.guild.members
            .fetch(record.userId)
            .catch(() => null);

          if (member) {
            await member.roles.remove(roleId).catch(() => {});
          }
        }
      }

      saveDB();

      await sendLog(
        interaction.guild,
        config.infractionLogChannelId,
        new EmbedBuilder()
          .setTitle(`Case #${id} Voided`)
          .setColor(0x777777)
          .setDescription(`Voided by ${interaction.user}\nReason: ${safeText(reason)}`)
          .setTimestamp()
      );

      return interaction.reply({
        content: `Case #${id} has been voided.`,
      });
    }

    if (command === "promotion") {
      if (!isStaff(interaction.member, config)) {
        return interaction.reply({
          content: "You need the configured staff role.",
          ephemeral: true,
        });
      }

      const user = interaction.options.getUser("user");
      const role = interaction.options.getRole("role");
      const reason = interaction.options.getString("reason");

      const member = await interaction.guild.members
        .fetch(user.id)
        .catch(() => null);

      if (!member) {
        return interaction.reply({
          content: "That member is not in this server.",
          ephemeral: true,
        });
      }

      await member.roles.add(role, `Promotion: ${reason}`);

      const record = makeCase(
        interaction.guildId,
        "promotion",
        user.id,
        interaction.user.id,
        reason,
        { roleId: role.id }
      );

      await sendLog(
        interaction.guild,
        config.promotionLogChannelId,
        caseEmbed(record, "Promotion Issued")
      );

      return interaction.reply({
        content: `Promoted ${user} with ${role}. Case #${record.id}.`,
      });
    }

    // MODERATION COMMANDS
    const moderationCommands = [
      "ban",
      "kick",
      "timeout",
      "untimeout",
      "purge",
      "lock",
      "unlock",
      "slowmode",
    ];

    if (moderationCommands.includes(command)) {
      if (
        !interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers) &&
        !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
      ) {
        return interaction.reply({
          content: "You need moderation permissions to use this command.",
          ephemeral: true,
        });
      }

      let description = `${interaction.user} used /${command}`;

      const user = interaction.options.getUser("user");
      const reason = interaction.options.getString("reason") || "No reason provided.";

      if (["ban", "kick", "timeout", "untimeout"].includes(command)) {
        const member = await interaction.guild.members
          .fetch(user.id)
          .catch(() => null);

        if (!member) {
          return interaction.reply({
            content: "Member not found in this server.",
            ephemeral: true,
          });
        }

        if (command === "ban") await member.ban({ reason });
        if (command === "kick") await member.kick(reason);

        if (command === "timeout") {
          const ms = durationMs(interaction.options.getString("duration"));

          if (!ms || ms > 28 * 86400000) {
            return interaction.reply({
              content: "Use a valid duration up to 28 days.",
              ephemeral: true,
            });
          }

          await member.timeout(ms, reason);
        }

        if (command === "untimeout") {
          await member.timeout(null, reason);
        }

        description += `\nTarget: ${user}\nReason: ${reason}`;
      }

      if (command === "purge") {
        const amount = interaction.options.getInteger("amount");
        const deleted = await interaction.channel.bulkDelete(amount, true);

        return interaction.reply({
          content: `Deleted ${deleted.size} messages.`,
          ephemeral: true,
        });
      }

      if (command === "lock" || command === "unlock") {
        const everyone = interaction.guild.roles.everyone;

        await interaction.channel.permissionOverwrites.edit(everyone, {
          SendMessages: command === "unlock" ? null : false,
        });

        description += `\nChannel: ${interaction.channel}`;
      }

      if (command === "slowmode") {
        const seconds = interaction.options.getInteger("seconds");

        await interaction.channel.setRateLimitPerUser(seconds);
        description += `\nSlowmode: ${seconds} seconds`;
      }

      await sendLog(
        interaction.guild,
        config.moderationLogChannelId,
        new EmbedBuilder()
          .setTitle("Moderation Action")
          .setDescription(description)
          .setColor(0x2878d0)
          .setTimestamp()
      );

      return interaction.reply({
        content: `Successfully ran /${command}.`,
        ephemeral: true,
      });
    }

    // TICKET COMMANDS
    if (command === "ticket") {
      const sub = interaction.options.getSubcommand();

      if (sub === "panel") {
        if (!isStaff(interaction.member, config)) {
          return interaction.reply({
            content: "You need the configured staff role.",
            ephemeral: true,
          });
        }

        if (!config.ticketOptions.length) {
          return interaction.reply({
            content: "Configure your ticket options first using `/setup`.",
            ephemeral: true,
          });
        }

        const panelChannel = config.ticketPanelChannelId
          ? await interaction.guild.channels.fetch(config.ticketPanelChannelId).catch(() => null)
          : interaction.channel;

        if (!panelChannel || !panelChannel.isTextBased()) {
          return interaction.reply({
            content: "Your configured ticket panel channel could not be found.",
            ephemeral: true,
          });
        }

        await panelChannel.send({
          embeds: [
            new EmbedBuilder()
              .setTitle("Vanta Systems | Support")
              .setDescription("Select a department below to open a support ticket.")
              .setColor(0x2878d0),
          ],
          components: [ticketPanel(config)],
        });

        return interaction.reply({
          content: `Ticket panel posted in ${panelChannel}.`,
          ephemeral: true,
        });
      }

      const ticket = db.tickets[interaction.channelId];

      if (!ticket || ticket.status !== "open") {
        return interaction.reply({
          content: "This command must be used in an open ticket.",
          ephemeral: true,
        });
      }

      const isTicketStaff =
        isAdmin(interaction.member) ||
        hasRole(interaction.member, ticket.staffRoleId);

      if (sub === "close") {
        return closeTicket(interaction, ticket);
      }

      if (!isTicketStaff) {
        return interaction.reply({
          content: "Only this ticket's assigned staff can use this command.",
          ephemeral: true,
        });
      }

      if (sub === "claim") {
        if (ticket.claimedBy) {
          return interaction.reply({
            content: `This ticket is already claimed by <@${ticket.claimedBy}>.`,
            ephemeral: true,
          });
        }

        ticket.claimedBy = interaction.user.id;
        saveDB();

        const message = await interaction.channel.messages
          .fetch(ticket.messageId)
          .catch(() => null);

        if (message) {
          await message.edit({
            embeds: [ticketEmbed(ticket)],
            components: [ticketButtons()],
          });
        }

        return interaction.reply({
          content: "You claimed this ticket.",
        });
      }

      if (sub === "priority") {
        const level = interaction.options.getString("level");

        ticket.priority = level;
        saveDB();

        const message = await interaction.channel.messages
          .fetch(ticket.messageId)
          .catch(() => null);

        if (message) {
          await message.edit({
            embeds: [ticketEmbed(ticket)],
            components: [ticketButtons()],
          });
        }

        return interaction.reply({
          content: `Ticket priority changed to ${priorities[level].emoji} **${priorities[level].label}**.`,
        });
      }

      const target = interaction.options.getUser("user");

      if (sub === "add") {
        await interaction.channel.permissionOverwrites.edit(target.id, {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
        });

        return interaction.reply({
          content: `Added ${target} to the ticket.`,
        });
      }

      if (sub === "remove") {
        if (target.id === ticket.userId) {
          return interaction.reply({
            content: "You cannot remove the ticket creator.",
            ephemeral: true,
          });
        }

        await interaction.channel.permissionOverwrites.delete(target.id).catch(() => {});

        return interaction.reply({
          content: `Removed ${target} from the ticket.`,
        });
      }
    }

  } catch (error) {
    console.error(error);

    const response = {
      content: `Something went wrong: ${safeText(error.message, 300)}`,
      ephemeral: true,
    };

    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(response).catch(() => {});
    } else {
      await interaction.reply(response).catch(() => {});
    }
  }
});

// =====================================
// REGISTER COMMANDS AND LOGIN
// =====================================

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(TOKEN);

  await rest.put(
    Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID),
    { body: commands }
  );

  console.log("Vanta Systems slash commands registered.");
}

client.on("error", console.error);

console.log(
  "Attempting Discord login...",
  TOKEN ? "Token found" : "Token missing"
);

client.login(TOKEN).catch(error => {
  console.error("Discord login failed:", error);
});

registerCommands().catch(error => {
  console.error("Slash command registration failed:", error);
});
