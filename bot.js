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
  RoleSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder,
  AuditLogEvent,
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
      orders: {},
    };
  }
}

const db = loadDB();
db.orders ||= {};
db.applicationSubmissions ||= {};
const applicationSessions = new Map();
const pendingTicketOptions = new Map();
const selectedTicketOptions = new Map();
const pendingDashboardLinks = new Map();
const selectedDashboardLinks = new Map();
const pendingShopProducts = new Map();
const spamBuckets = new Map();
const dashboardMessageIds = new Map();

function saveDB() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getConfig(guildId) {
  if (!db.guilds[guildId]) db.guilds[guildId] = {};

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
    shopOrderChannelId: null,
    shopManagerRoleId: null,
    reviewChannelId: null,
    autoRoleId: null,
    verifiedRoleId: null,
    unverifiedRoleId: null,
    securitySuspendRoleId: null,
    securitySuspendedMembers: {},
    authorizedBotAdderRoleId: null,
    verificationChannelId: null,
    applicationPanelChannelId: null,
    applicationReviewChannelId: null,
    applicationAcceptedRoleId: null,
    applications: [],
    selectedApplicationId: null,
    selectedApplicationQuestionIndex: 0,
    shopProducts: [],
    dashboardChannelId: null,
    dashboardTitle: "Welcome to Our Community",
    dashboardDescription: "Welcome! Use the buttons below to explore our community and find the information you need.",
    dashboardBannerUrl: "",
    dashboardFooter: "Nexora Systems",
    dashboardColor: "5865F2",
    dashboardButtons: [],
    dashboardPanels: [],
    dashboardStatsEnabled: true,
    automod: {
      enabled: true,
      spam: true,
      repeated: true,
      caps: true,
      blockedWords: [],
      filterLinks: false,
      filterInvites: true,
      mentionSpam: true,
      logChannelId: null,
      exemptRoleIds: [],
      exemptChannelIds: [],
      spamLimit: 6,
      spamWindowMs: 5000,
      mentionLimit: 5,
      capsPercent: 75,
      minCapsLength: 12,
    },
    nextOrderId: 1,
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
      config[key] = Array.isArray(value) ? [] :
        value && typeof value === "object" ? { ...value } : value;
    }
  }

  config.strikeRoles ||= {};
  config.strikeRoles["strike 1"] ??= null;
  config.strikeRoles["strike 2"] ??= null;
  config.strikeRoles["strike 3"] ??= null;
  config.ticketOptions ||= [];
  config.shopProducts ||= [];
  config.applications ||= [];
  config.automod ||= {};
  const automodDefaults = {
    enabled: true, spam: true, repeated: true, caps: true,
    blockedWords: [], filterLinks: false, filterInvites: true,
    mentionSpam: true, logChannelId: null, exemptRoleIds: [],
    exemptChannelIds: [], spamLimit: 6, spamWindowMs: 5000,
    mentionLimit: 5, capsPercent: 75, minCapsLength: 12,
  };
  for (const [key, value] of Object.entries(automodDefaults)) {
    if (config.automod[key] === undefined) config.automod[key] = Array.isArray(value) ? [] : value;
  }
  config.automod.blockedWords ||= [];
  config.automod.exemptRoleIds ||= [];
  config.automod.exemptChannelIds ||= [];
  config.nextOrderId ??= 1;
  config.removalRoleIds ||= [];
  config.restorableRoleIds ||= [];
  config.terminationRoleIds ||= [];

  return config;
}

function isAdmin(member) {
  return member.permissions.has(PermissionFlagsBits.Administrator);
}

function hasRole(member, roleId) {
  return Boolean(roleId && member.roles.cache.has(roleId));
}

// Security suspension snapshots removable roles before quarantining a member.
// Snapshots are persisted so they survive bot restarts.
async function applySecuritySuspend(member, config, reason = "Security suspended") {
  if (!member || !config.securitySuspendRoleId) throw new Error("Security Suspend role is not configured.");
  config.securitySuspendedMembers ||= {};
  const existing = config.securitySuspendedMembers[member.id];
  if (existing) {
    if (!hasRole(member, config.securitySuspendRoleId)) {
      await member.roles.add(config.securitySuspendRoleId, reason);
    }
    return false;
  }

  const roleIds = member.roles.cache
    .filter(role => role.id !== member.guild.id && role.id !== config.securitySuspendRoleId && !role.managed && role.editable)
    .map(role => role.id);
  // Save first so role restoration remains possible if the process stops mid-action.
  config.securitySuspendedMembers[member.id] = { roleIds, suspendedAt: Date.now() };
  saveDB();

  try {
    if (roleIds.length) await member.roles.remove(roleIds, reason);
    await member.roles.add(config.securitySuspendRoleId, reason);
    saveDB();
    return true;
  } catch (error) {
    // Best-effort rollback if quarantine could not be completed.
    const restorable = roleIds.filter(id => member.guild.roles.cache.get(id)?.editable);
    if (restorable.length) await member.roles.add(restorable, "Rollback after failed security suspension").catch(() => {});
    delete config.securitySuspendedMembers[member.id];
    saveDB();
    throw error;
  }
}

async function removeSecuritySuspend(member, config, reason = "Security unsuspended") {
  if (!member || !config.securitySuspendRoleId) throw new Error("Security Suspend role is not configured.");
  const snapshot = config.securitySuspendedMembers?.[member.id];
  if (hasRole(member, config.securitySuspendRoleId)) {
    await member.roles.remove(config.securitySuspendRoleId, reason);
  }
  if (!snapshot) return false;
  const roleIds = (snapshot.roleIds || []).filter(id => {
    const role = member.guild.roles.cache.get(id);
    return role && role.id !== member.guild.id && !role.managed && role.editable;
  });
  if (roleIds.length) await member.roles.add(roleIds, "Restore roles after Security Suspend");
  delete config.securitySuspendedMembers[member.id];
  saveDB();
  return true;
}

function isStaff(member, config) {
  return isAdmin(member) || hasRole(member, config.staffRoleId);
}

function canVoid(member, config) {
  return isAdmin(member) || hasRole(member, config.voidRoleId);
}

function safeText(value, max = 900) {
  // Normalize escaped newline text that may have been saved in settings/questions.
  // This prevents users from seeing literal "\\n" or "/n" in Discord messages.
  return String(value ?? "None")
    .replace(/\\n/g, "\n")
    .replace(/\/n/g, "\n")
    .slice(0, max);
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

async function sendLog(guild, channelId, embed, attachment = null) {
  if (!channelId) return;

  const channel = await guild.channels.fetch(channelId).catch(() => null);

  if (channel && channel.isTextBased()) {
    return await channel.send({ embeds: [embed], ...(attachment ? { files: [attachment] } : {}) }).catch(() => null);
  }
  return null;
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
// CASE NOTIFICATION DMS
// =====================================

async function sendCaseDM(guild, userId, record, action = "issued") {
  const user = await client.users.fetch(userId).catch(() => null);

  if (!user) {
    console.log(`Could not find user ${userId} for case #${record.id}.`);
    return;
  }

  const isVoid = action === "voided";
  const isPromotion = record.type === "Promotion";

  const title = isVoid
    ? `${isPromotion ? "Promotion" : "Infraction"} Voided`
    : isPromotion
      ? "You've Been Promoted!"
      : "Staff Infraction Issued";

  const description = isVoid
    ? `Your ${isPromotion ? "promotion" : "infraction"} has been voided in **${guild.name}**.`
    : isPromotion
      ? `Congratulations! You have received a promotion in **${guild.name}**.`
      : `A staff infraction has been issued to you in **${guild.name}**.`;

  const embed = new EmbedBuilder()
    .setColor(isVoid ? 0x777777 : isPromotion ? 0x2ecc71 : 0xe74c3c)
    .setTitle(title)
    .setDescription(description)
    .addFields(
      { name: "Case ID", value: `#${record.id}`, inline: true },
      { name: "Type", value: safeText(record.type), inline: true },
      { name: "Reason", value: safeText(record.reason) },
      {
        name: isVoid ? "Voided By" : "Issued By",
        value: `<@${isVoid ? record.voidedBy : record.moderatorId}>`,
        inline: true,
      }
    )
    .setTimestamp();

  if (isPromotion && record.roleId) {
    embed.addFields({
      name: "Promotion Role",
      value: `<@&${record.roleId}>`,
      inline: true,
    });
  }

  if (isVoid) {
    embed.addFields({
      name: "Void Reason",
      value: safeText(record.voidReason),
    });
  }

  if (record.duration) {
    embed.addFields({
      name: "Duration",
      value: safeText(record.duration),
      inline: true,
    });
  }

  try {
    await user.send({ embeds: [embed] });
    console.log(`Sent ${action} DM to ${user.tag} for case #${record.id}.`);
  } catch {
    console.log(`Could not DM ${user.tag} about case #${record.id}.`);
  }
}

// =====================================
// TICKET SYSTEM
// =====================================

const priorities = {
  low: { emoji: "🔵", color: 0x3498db, label: "Low" },
  normal: { emoji: "🟢", color: 0x2ecc71, label: "Normal" },
  high: { emoji: "🟡", color: 0xf1c40f, label: "High" },
  urgent: { emoji: "🔴", color: 0xe74c3c, label: "Urgent" },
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
    .setCustomId("ticket_panel_option_select")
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

  const staffRole = await interaction.guild.roles.fetch(option.roleId).catch(() => null);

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
    lastActivityAt: Date.now(),
    lastMessageCount: 0,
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

async function createTicketTranscript(channel) {
  const transcriptLines = [];
  let before;
  // Fetch the full channel history in pages so long tickets are not truncated at 100 messages.
  while (true) {
    const page = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    if (!page?.size) break;
    for (const msg of [...page.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp)) {
      const body = (msg.content || "").replace(/\n/g, " ");
      transcriptLines.push(`[${new Date(msg.createdTimestamp).toISOString()}] ${msg.author?.tag || "Unknown"}: ${body}${msg.attachments.size ? ` [Attachments: ${[...msg.attachments.values()].map(a => a.url).join(", ")}]` : ""}`);
    }
    if (page.size < 100) break;
    before = page.last()?.id;
    if (!before) break;
  }
  return new AttachmentBuilder(Buffer.from(transcriptLines.join("\n") || "No messages recorded.", "utf8"), { name: `ticket-${channel.id}-transcript.txt` });
}

async function closeTicket(interaction, ticket) {
  const config = getConfig(interaction.guildId);
  const ticketChannel = interaction.channel;

  if (interaction.user.id !== ticket.userId && !isAdmin(interaction.member) && !hasRole(interaction.member, ticket.staffRoleId)) {
    return interaction.reply({ content: "You cannot close this ticket.", ephemeral: true });
  }

  if (!config.ticketLogChannelId) {
    return interaction.reply({ content: "Ticket transcript channel is not configured. Set it in `/setup` → Ticket Settings before closing tickets.", ephemeral: true });
  }

  await interaction.deferReply({ ephemeral: true });
  const transcript = await createTicketTranscript(ticketChannel);
  ticket.status = "closed";
  ticket.closedBy = interaction.user.id;
  ticket.closedAt = Date.now();
  ticket.lastActivityAt = Date.now();
  ticket.closedChannelName = ticketChannel.name;
  saveDB();

  const reopenRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ticket_reopen:${ticketChannel.id}`).setLabel("Reopen Ticket").setEmoji("🔓").setStyle(ButtonStyle.Success)
  );
  const logMessage = await sendLog(interaction.guild, config.ticketLogChannelId,
    new EmbedBuilder().setColor(0xe74c3c).setTitle("Ticket Closed")
      .setDescription(`**Ticket:** #${ticketChannel.name}
**Opened by:** <@${ticket.userId}>
**Closed by:** ${interaction.user}
**Department:** ${safeText(ticket.optionName || "Support", 100)}

Use the button below to reopen this ticket.`)
      .setTimestamp(), transcript);

  if (logMessage) {
    await logMessage.edit({ components: [reopenRow] }).catch(() => {});
    ticket.transcriptChannelId = config.ticketLogChannelId;
    ticket.transcriptMessageId = logMessage.id;
    saveDB();
    await ticketChannel.delete(`Ticket closed by ${interaction.user.tag}; transcript saved to ${config.ticketLogChannelId}`).catch(err => console.warn("Could not delete closed ticket channel:", err.message));
    return interaction.editReply({ content: `Ticket closed. Its transcript was saved in <#${config.ticketLogChannelId}> with a Reopen Ticket button, and the original channel was deleted.` });
  }

  // Keep the ticket channel if the transcript could not be delivered, so its history is not lost.
  ticket.status = "open";
  ticket.closedAt = null;
  ticket.closedBy = null;
  saveDB();
  return interaction.editReply({ content: "I couldn't send the transcript to the configured log channel, so I left the ticket open and did not delete it. Check my View Channel, Send Messages, and Attach Files permissions there." });
}

// =====================================
// SETUP MENU AND SELECTORS
// =====================================

function setupMenu() {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("setup_menu")
      .setPlaceholder("Choose what you want to configure")
      .addOptions(
        { label: "Ticket Settings", description: "Configure ticket options and channels", value: "tickets", emoji: "🎫" },
        { label: "Staff Roles", description: "Configure staff and authorization roles", value: "roles", emoji: "👥" },
        { label: "Log Channels", description: "Configure log channels", value: "logs", emoji: "📋" },
        { label: "Strike Roles", description: "Configure strike roles", value: "strikes", emoji: "⚠️" },
        { label: "Shop Settings", description: "Manage products and order delivery", value: "shop", emoji: "🛒" },
        { label: "Dashboard Settings", description: "Customize your welcome and information panel", value: "dashboard", emoji: "🖥️" },
        { label: "Advanced Automod", description: "Configure automatic message protections", value: "automod", emoji: "🛡️" },
        { label: "Applications", description: "Create applications, questions, and review settings", value: "applications", emoji: "📝" }
      )
  );
}

function backButton() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("setup_back")
      .setLabel("Back to Setup")
      .setStyle(ButtonStyle.Secondary)
  );
}

function rolePicker(customId, placeholder, multiple = false) {
  return new ActionRowBuilder().addComponents(
    new RoleSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setMinValues(1)
      .setMaxValues(multiple ? 25 : 1)
  );
}

function channelPicker(customId, placeholder, category = false) {
  return new ActionRowBuilder().addComponents(
    new ChannelSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder)
      .setMinValues(1)
      .setMaxValues(1)
      .setChannelTypes(
        category ? [ChannelType.GuildCategory] : [ChannelType.GuildText]
      )
  );
}
function ticketSetupComponents(config) {
  const components = [
    channelPicker("setup_ticket_category", "Select ticket category", true),
    channelPicker("setup_ticket_panel", "Select ticket panel channel"),
    channelPicker("setup_ticket_logs", "Select ticket log channel"),
  ];
  if (config.ticketOptions.length) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId("ticket_option_select")
      .setPlaceholder("Choose a ticket option to edit or remove")
      .addOptions(config.ticketOptions.slice(0, 25).map((option, index) => ({
        label: safeText(option.name, 100),
        description: safeText(option.description || "Ticket option", 100),
        value: String(index),
        default: selectedTicketOptions.get(config._guildId) === index,
      })));
    components.push(new ActionRowBuilder().addComponents(menu));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("ticket_option_add").setLabel("Add option").setEmoji("➕").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("ticket_option_edit").setLabel("Edit selected").setEmoji("✏️").setStyle(ButtonStyle.Primary).setDisabled(!config.ticketOptions.length),
    new ButtonBuilder().setCustomId("ticket_option_remove").setLabel("Remove selected").setEmoji("🗑️").setStyle(ButtonStyle.Danger).setDisabled(!config.ticketOptions.length),
    new ButtonBuilder().setCustomId("setup_back").setLabel("Back").setStyle(ButtonStyle.Secondary)
  ));
  return components;
}

function ticketOptionsDescription(config) {
  if (!config.ticketOptions.length) {
    return "No ticket options yet. Click **Add option** to create one.";
  }

  return config.ticketOptions.map((option, index) =>
    `**${index + 1}. ${option.name}**\n${option.description}\nStaff role: <@&${option.roleId}>`
  ).join("\n\n");
}

function shopProductsDescription(config) {
  if (!config.shopProducts.length) return "No products have been added yet. Click **Add Product** to create one.";
  return config.shopProducts.map((product, index) =>
    `**${index + 1}. ${safeText(product.name, 80)}** — ${safeText(product.price, 40)}\n${safeText(product.description, 120)}`
  ).join("\n\n");
}

function shopSetupComponents(config) {
  const components = [
    channelPicker("setup_shop_orders", "Select order destination channel"),
    channelPicker("setup_shop_reviews", "Select customer review channel"),
    rolePicker("setup_shop_manager_role", "Select order management role"),
  ];

  if (config.shopProducts.length) {
    const deleteMenu = new StringSelectMenuBuilder()
      .setCustomId("shop_product_delete_select")
      .setPlaceholder("Select a product to delete")
      .addOptions(config.shopProducts.slice(0, 25).map((product, index) => ({
        label: safeText(product.name, 100),
        description: safeText(product.price || "", 100) || "Shop product",
        value: String(index),
      })));
    components.push(new ActionRowBuilder().addComponents(deleteMenu));
  }

  components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("shop_product_add")
        .setLabel("Add Product")
        .setEmoji("➕")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("setup_back")
        .setLabel("Back to Setup")
        .setStyle(ButtonStyle.Secondary)
    ));

  return components;
}

function addShopProductModal() {
  return new ModalBuilder()
    .setCustomId("shop_product_modal")
    .setTitle("Add Shop Product")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("product_name").setLabel("Product name")
          .setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("product_description").setLabel("Description")
          .setStyle(TextInputStyle.Paragraph).setMaxLength(200).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("product_price").setLabel("Price (include currency, e.g. $5)")
          .setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true)
      )
    );
}

function shopOrderModal(productIndex) {
  return new ModalBuilder()
    .setCustomId(`shop_order_modal:${productIndex}`)
    .setTitle("Place Shop Order")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("order_quantity").setLabel("Quantity (1–99)")
          .setStyle(TextInputStyle.Short).setMaxLength(2).setRequired(true)
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("order_notes").setLabel("Notes (optional)")
          .setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(false)
      )
    );
}

function shopOrderButtons(orderId, decisionMade = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`shop_order_accept:${orderId}`).setLabel("Accept")
      .setEmoji("✅").setStyle(ButtonStyle.Success).setDisabled(decisionMade),
    new ButtonBuilder().setCustomId(`shop_order_decline:${orderId}`).setLabel("Decline")
      .setEmoji("❌").setStyle(ButtonStyle.Danger).setDisabled(decisionMade),
    new ButtonBuilder().setCustomId(`shop_order_dm:${orderId}`).setLabel("DM User")
      .setEmoji("✉️").setStyle(ButtonStyle.Primary)
  );
}

function reviewModal() {
  return new ModalBuilder()
    .setCustomId("customer_review_modal")
    .setTitle("Leave a Nexora Studio Review")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("review_rating").setLabel("Rating (1 to 5 stars)")
          .setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(1).setRequired(true)
          .setPlaceholder("5")
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder().setCustomId("review_text").setLabel("Your review")
          .setStyle(TextInputStyle.Paragraph).setMinLength(5).setMaxLength(1500).setRequired(true)
          .setPlaceholder("Tell us about your experience with Nexora Studio.")
      )
    );
}

function shopOrderDMModal(orderId) {
  return new ModalBuilder()
    .setCustomId(`shop_order_dm_modal:${orderId}`)
    .setTitle("Message Order Customer")
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder().setCustomId("dm_message").setLabel("Message to customer")
        .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true)
    ));
}

function dashboardSetupComponents(config) {
  return [
    channelPicker("setup_dashboard_channel", "Select dashboard post channel"),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId("dashboard_edit_content").setLabel("Edit Panel Content").setEmoji("📝").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("dashboard_edit_buttons").setLabel("Edit Buttons").setEmoji("🔗").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("setup_back").setLabel("Back to Setup").setStyle(ButtonStyle.Secondary)
    ),
  ];
}

function dashboardContentModal(config) {
  const bannerInput = new TextInputBuilder().setCustomId("dashboard_banner").setLabel("Banner image URL (optional)").setStyle(TextInputStyle.Short).setMaxLength(500).setRequired(false);
  const footerInput = new TextInputBuilder().setCustomId("dashboard_footer").setLabel("Footer text (optional)").setStyle(TextInputStyle.Short).setMaxLength(2048).setRequired(false);
  if (config.dashboardBannerUrl) bannerInput.setValue(config.dashboardBannerUrl);
  if (config.dashboardFooter) footerInput.setValue(config.dashboardFooter);

  return new ModalBuilder().setCustomId("dashboard_content_modal").setTitle("Edit Dashboard Panel")
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("dashboard_title").setLabel("Panel title").setStyle(TextInputStyle.Short).setMaxLength(256).setRequired(true).setValue(config.dashboardTitle || "Welcome to Our Community")),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("dashboard_description").setLabel("Welcome description").setStyle(TextInputStyle.Paragraph).setMaxLength(3500).setRequired(true).setValue(config.dashboardDescription || "Welcome to our community!")),
      new ActionRowBuilder().addComponents(bannerInput),
      new ActionRowBuilder().addComponents(footerInput),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("dashboard_color").setLabel("Embed color (HEX, e.g. 5865F2)").setStyle(TextInputStyle.Short).setMaxLength(7).setRequired(true).setValue(config.dashboardColor || "5865F2"))
    );
}

function dashboardLinkModal(link = null, index = null) {
  const label = new TextInputBuilder().setCustomId("dashboard_link_label").setLabel("Button text").setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true);
  const url = new TextInputBuilder().setCustomId("dashboard_link_url").setLabel("Website URL (optional)").setPlaceholder("https://example.com — leave blank for a private reply").setStyle(TextInputStyle.Short).setMaxLength(500).setRequired(false);
  const response = new TextInputBuilder().setCustomId("dashboard_button_response").setLabel("Private response (optional)").setPlaceholder("Shown only to the person who clicks this button").setStyle(TextInputStyle.Paragraph).setMaxLength(1500).setRequired(false);
  const emoji = new TextInputBuilder().setCustomId("dashboard_link_emoji").setLabel("Emoji or icon (optional)").setStyle(TextInputStyle.Short).setMaxLength(32).setRequired(false);
  if (link) {
    label.setValue(link.label);
    if (link.url) url.setValue(link.url);
    if (link.response) response.setValue(link.response);
    if (link.emoji) emoji.setValue(link.emoji);
  }
  return new ModalBuilder().setCustomId(index === null ? "dashboard_link_add_modal" : `dashboard_link_edit_modal:${index}`).setTitle(index === null ? "Add Dashboard Button" : "Edit Dashboard Button")
    .addComponents(new ActionRowBuilder().addComponents(label), new ActionRowBuilder().addComponents(url), new ActionRowBuilder().addComponents(response), new ActionRowBuilder().addComponents(emoji));
}

function dashboardButtonRows(config) {
  const buttons = (config.dashboardButtons || []).filter(button =>
    button?.label && (String(button.response || "").trim() || /^https?:\/\//i.test(button.url || ""))
  ).slice(0, 25);
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) {
    const row = new ActionRowBuilder();
    for (let j = i; j < Math.min(i + 5, buttons.length); j++) {
      const buttonData = buttons[j];
      const originalIndex = config.dashboardButtons.indexOf(buttonData);
      const button = new ButtonBuilder().setLabel(safeText(buttonData.label, 80));
      if (buttonData.emoji) button.setEmoji(safeText(buttonData.emoji, 32));
      if (String(buttonData.response || "").trim()) {
        button.setCustomId(`dashboard_response:${originalIndex}`).setStyle(ButtonStyle.Primary);
      } else {
        button.setURL(buttonData.url).setStyle(ButtonStyle.Link);
      }
      row.addComponents(button);
    }
    rows.push(row);
  }
  return rows;
}

function dashboardSetupComponents(config) {
  const rows = [channelPicker("setup_dashboard_channel", "Select dashboard post channel")];
  if (config.dashboardButtons.length) {
    const menu = new StringSelectMenuBuilder().setCustomId("dashboard_link_select").setPlaceholder("Choose a dashboard link to edit or remove")
      .addOptions(config.dashboardButtons.slice(0, 25).map((link, index) => {
        const label = safeText(link.label || `Dashboard button ${index + 1}`, 100).trim() || `Dashboard button ${index + 1}`;
        const description = safeText(link.url || (link.response ? "Private response" : "No action configured"), 100).trim();
        return {
          label,
          ...(description ? { description } : {}),
          value: String(index),
          default: selectedDashboardLinks.get(config._guildId) === index,
        };
      }));
    rows.push(new ActionRowBuilder().addComponents(menu));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("dashboard_link_add").setLabel("Add link").setEmoji("➕").setStyle(ButtonStyle.Success).setDisabled(config.dashboardButtons.length >= 25),
    new ButtonBuilder().setCustomId("dashboard_link_edit").setLabel("Edit selected").setEmoji("✏️").setStyle(ButtonStyle.Primary).setDisabled(!config.dashboardButtons.length),
    new ButtonBuilder().setCustomId("dashboard_link_remove").setLabel("Remove selected").setEmoji("🗑️").setStyle(ButtonStyle.Danger).setDisabled(!config.dashboardButtons.length),
  ));
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("dashboard_edit_content").setLabel("Edit Panel Content").setEmoji("📝").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("setup_back").setLabel("Back to Setup").setStyle(ButtonStyle.Secondary)
  ));
  return rows;
}

function dashboardEmbed(config) {
  const rawColor = String(config.dashboardColor || "5865F2").replace(/^#/, "");
  const color = /^[0-9a-fA-F]{6}$/.test(rawColor) ? parseInt(rawColor, 16) : 0x5865F2;
  const linkLines = (config.dashboardButtons || []).filter(link => link?.label && /^https?:\/\//i.test(link.url || ""))
    .map(link => `• ${link.emoji ? `${safeText(link.emoji, 32)} ` : ""}[${safeText(link.label, 80)}](${link.url})`).join("\n");
  const stats = config._guildId && config.dashboardStatsEnabled !== false ? `\n\n**Live Server Statistics**\nMembers: ${config._memberCount ?? "—"}\nRoles: ${config._roleCount ?? "—"}\nChannels: ${config._channelCount ?? "—"}` : "";
  const description = safeText(config.dashboardDescription || "Welcome to our community!", 2600) + stats +
    (linkLines ? `\n\n**Quick Links**\n${linkLines}` : "");
  const embed = new EmbedBuilder().setColor(color)
    .setTitle(safeText(config.dashboardTitle || "Welcome", 256))
    .setDescription(description.slice(0, 4096))
    .setTimestamp();
  if (config.dashboardFooter) embed.setFooter({ text: safeText(config.dashboardFooter, 2048) });
  if (config.dashboardBannerUrl && /^https?:\/\//i.test(config.dashboardBannerUrl)) embed.setImage(config.dashboardBannerUrl);
  return embed;
}

function selectedApplication(config) {
  return (config.applications || []).find(app => app.id === config.selectedApplicationId) || config.applications[0] || null;
}

function applicationSetupComponents(config) {
  const apps = config.applications || [];
  const selected = selectedApplication(config);
  const rows = [
    channelPicker("setup_application_panel_channel", "Select application panel channel"),
    channelPicker("setup_application_review_channel", "Select application review channel"),
    rolePicker("setup_application_accepted_role", "Select role given when accepted"),
  ];
  if (apps.length) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId("application_select")
      .setPlaceholder("Choose an application to manage")
      .addOptions(apps.slice(0, 25).map(app => ({
        label: safeText(app.name, 100),
        description: safeText(`${app.questions.length} question(s)`, 100),
        value: app.id,
        default: selected?.id === app.id,
      })));
    rows.push(new ActionRowBuilder().addComponents(menu));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("application_add").setLabel("Add Application").setEmoji("➕").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("application_edit").setLabel("Edit Selected").setEmoji("✏️").setStyle(ButtonStyle.Primary).setDisabled(!selected),
    new ButtonBuilder().setCustomId("application_remove").setLabel("Remove Selected").setEmoji("🗑️").setStyle(ButtonStyle.Danger).setDisabled(!selected),
    new ButtonBuilder().setCustomId("application_questions").setLabel("Manage Questions").setEmoji("❓").setStyle(ButtonStyle.Secondary).setDisabled(!selected),
    new ButtonBuilder().setCustomId("application_post").setLabel("Post Panel").setEmoji("📨").setStyle(ButtonStyle.Primary).setDisabled(!selected)
  ));
  return rows;
}

function applicationQuestionsComponents(config, app) {
  const rows = [];
  if (app.questions.length) {
    const index = Math.min(config.selectedApplicationQuestionIndex || 0, app.questions.length - 1);
    const menu = new StringSelectMenuBuilder()
      .setCustomId("application_question_select")
      .setPlaceholder("Choose a question to edit or remove")
      .addOptions(app.questions.slice(0, 25).map((question, i) => ({
        label: `Question ${i + 1}`,
        description: safeText(question, 90),
        value: String(i),
        default: i === index,
      })));
    rows.push(new ActionRowBuilder().addComponents(menu));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("application_question_add").setLabel("Add Question").setEmoji("➕").setStyle(ButtonStyle.Success).setDisabled(app.questions.length >= 10),
    new ButtonBuilder().setCustomId("application_question_edit").setLabel("Edit Selected").setEmoji("✏️").setStyle(ButtonStyle.Primary).setDisabled(!app.questions.length),
    new ButtonBuilder().setCustomId("application_question_remove").setLabel("Remove Selected").setEmoji("🗑️").setStyle(ButtonStyle.Danger).setDisabled(!app.questions.length),
    new ButtonBuilder().setCustomId("application_questions_back").setLabel("Back").setStyle(ButtonStyle.Secondary)
  ));
  return rows;
}

function applicationEmbed(app) {
  return new EmbedBuilder()
    .setColor(0x7c3aed)
    .setTitle(`Nexora Studio | ${safeText(app.name, 200)}`)
    .setDescription(safeText(app.description || "Click the button below to apply.", 3500))
    .setFooter({ text: `${app.questions.length} application question(s)` });
}

function applicationPanelButton(guildId, appId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`application_apply:${guildId}:${appId}`).setLabel("Apply Now").setEmoji("📝").setStyle(ButtonStyle.Success)
  );
}

function applicationReviewButtons(guildId, submissionId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`application_decision:accept:${guildId}:${submissionId}`).setLabel("Accept").setEmoji("✅").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`application_decision:decline:${guildId}:${submissionId}`).setLabel("Decline").setEmoji("❌").setStyle(ButtonStyle.Danger)
  );
}

function applicationEditorModal(app = null) {
  const name = new TextInputBuilder().setCustomId("application_name").setLabel("Application name")
    .setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true);
  const description = new TextInputBuilder().setCustomId("application_description").setLabel("Description shown on the panel")
    .setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true);
  if (app) { name.setValue(app.name); description.setValue(app.description || ""); }
  return new ModalBuilder().setCustomId(app ? `application_edit_modal:${app.id}` : "application_add_modal")
    .setTitle(app ? "Edit Application" : "Create Application")
    .addComponents(new ActionRowBuilder().addComponents(name), new ActionRowBuilder().addComponents(description));
}

function applicationQuestionModal(app, index = null) {
  const question = new TextInputBuilder().setCustomId("application_question_text").setLabel("Question")
    .setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(true);
  if (index !== null) question.setValue(app.questions[index]);
  return new ModalBuilder().setCustomId(index === null ? "application_question_add_modal" : `application_question_edit_modal:${index}`)
    .setTitle(index === null ? "Add Application Question" : "Edit Application Question")
    .addComponents(new ActionRowBuilder().addComponents(question));
}

function automodSetupComponents(config) {
  const a = config.automod;
  const toggle = (id, label, enabled) => new ButtonBuilder()
    .setCustomId(`automod_toggle:${id}`)
    .setLabel(`${enabled ? "ON" : "OFF"} • ${label}`)
    .setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
  const rows = [
    channelPicker("setup_automod_logs", "Select automod log channel"),
    rolePicker("setup_automod_exempt_roles", "Select exempt roles", true),
    new ActionRowBuilder().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId("setup_automod_exempt_channels")
        .setPlaceholder("Select exempt channels")
        .setMinValues(1)
        .setMaxValues(25)
        .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement])
    ),
    new ActionRowBuilder().addComponents(
      toggle("enabled", "Automod", a.enabled),
      toggle("spam", "Spam", a.spam),
      toggle("repeated", "Repeated messages", a.repeated),
      toggle("caps", "Excessive caps", a.caps),
      toggle("mentionSpam", "Mention spam", a.mentionSpam)
    ),
    new ActionRowBuilder().addComponents(
      toggle("filterLinks", "All links", a.filterLinks),
      toggle("filterInvites", "Invite links", a.filterInvites),
      new ButtonBuilder().setCustomId("automod_words_edit").setLabel("Edit blocked words").setEmoji("📝").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId("automod_thresholds_edit").setLabel("Thresholds").setEmoji("⚙️").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("setup_back").setLabel("Back").setStyle(ButtonStyle.Secondary)
    ),
  ];
  return rows;
}

function automodWordsModal(config) {
  const input = new TextInputBuilder()
    .setCustomId("automod_blocked_words")
    .setLabel("Blocked words, separated by commas")
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1800)
    .setRequired(false);
  if (config.automod.blockedWords.length) input.setValue(config.automod.blockedWords.join(", ").slice(0, 1800));
  return new ModalBuilder()
    .setCustomId("automod_words_modal")
    .setTitle("Configure Blocked Words")
    .addComponents(new ActionRowBuilder().addComponents(input));
}

function automodThresholdsModal(config) {
  const a = config.automod;
  return new ModalBuilder()
    .setCustomId("automod_thresholds_modal")
    .setTitle("Automod Thresholds")
    .addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("spam_limit").setLabel("Messages before spam action (2–20)").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(a.spamLimit || 6))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("spam_window").setLabel("Spam time window in seconds (2–30)").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(Math.round((a.spamWindowMs || 5000) / 1000)))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("caps_percent").setLabel("Caps percentage (50–100)").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(a.capsPercent || 75))),
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("mention_limit").setLabel("Mention limit (2–20)").setStyle(TextInputStyle.Short).setRequired(true).setValue(String(a.mentionLimit || 5)))
    );
}

function setupSectionMessage(section, config) {
  if (section === "tickets") {
    return {
      content:
        "**Nexora Systems — Ticket Configuration**\n" +
        `Category: ${config.ticketCategoryId ? `<#${config.ticketCategoryId}>` : "Not set"}\n` +
        `Panel channel: ${config.ticketPanelChannelId ? `<#${config.ticketPanelChannelId}>` : "Not set"}\n` +
        `Log channel: ${config.ticketLogChannelId ? `<#${config.ticketLogChannelId}>` : "Not set"}\n\n` +
        `**Ticket Options**\n${ticketOptionsDescription(config)}\n\n` +
        "Use the selectors to choose channels, or click **Add option** to create a ticket department.",
      components: ticketSetupComponents(config),
    };
  }

  if (section === "roles") {
    return {
      content:
        "**Nexora Systems — Staff Roles**\n" +
        `Staff role: ${config.staffRoleId ? `<@&${config.staffRoleId}>` : "Not set"}\n` +
        `Void authorization: ${config.voidRoleId ? `<@&${config.voidRoleId}>` : "Not set"}\n\n` +
        `Suspension removal roles: ${config.removalRoleIds.map(id => `<@&${id}>`).join(", ") || "None"}\n` +
        `Restorable roles: ${config.restorableRoleIds.map(id => `<@&${id}>`).join(", ") || "None"}\n` +
        `Termination roles: ${config.terminationRoleIds.map(id => `<@&${id}>`).join(", ") || "None"}\n\n` +
        "Choose a selector below to configure each setting.",
      components: [
        rolePicker("setup_role_staff", "Select staff role"),
        rolePicker("setup_role_void", "Select void authorization role"),
        rolePicker("setup_role_removal", "Select suspension removal roles", true),
        rolePicker("setup_role_restorable", "Select restorable roles", true),
        rolePicker("setup_role_termination", "Select termination roles", true),
      ],
    };
  }

  if (section === "logs") {
    return {
      content:
        "**Nexora Systems — Log Channels**\n" +
        `Infraction logs: ${config.infractionLogChannelId ? `<#${config.infractionLogChannelId}>` : "Not set"}\n` +
        `Promotion logs: ${config.promotionLogChannelId ? `<#${config.promotionLogChannelId}>` : "Not set"}\n` +
        `Moderation logs: ${config.moderationLogChannelId ? `<#${config.moderationLogChannelId}>` : "Not set"}\n` +
        `Security logs: ${config.securityLogChannelId ? `<#${config.securityLogChannelId}>` : "Not set"}\n\n` +
        "Select a channel below to configure it.",
      components: [
        channelPicker("setup_channel_infraction", "Select infraction log channel"),
        channelPicker("setup_channel_promotion", "Select promotion log channel"),
        channelPicker("setup_channel_moderation", "Select moderation log channel"),
        channelPicker("setup_channel_security", "Select security log channel"),
        backButton(),
      ],
    };
  }

  if (section === "shop") {
    return {
      content:
        "**Nexora Systems — Shop Settings**\n" +
        `Order destination: ${config.shopOrderChannelId ? `<#${config.shopOrderChannelId}>` : "Not set"}\n` +
        `Review channel: ${config.reviewChannelId ? `<#${config.reviewChannelId}>` : "Not set"}\n` +
        `Order management role: ${config.shopManagerRoleId ? `<@&${config.shopManagerRoleId}>` : "Not set"}\n\n` +
        `**Products**\n${shopProductsDescription(config)}\n\n` +
        "Choose the order channel and staff role, then add products.",
      components: shopSetupComponents(config),
    };
  }

  if (section === "applications") {
    const selected = selectedApplication(config);
    const questionSummary = selected?.questions?.length
      ? selected.questions.map((q, i) => `**${i + 1}.** ${safeText(q, 180)}`).join("\n")
      : "No questions configured yet.";
    return {
      content: "**Nexora Studio — Application Settings**\n" +
        `Application panel channel: ${config.applicationPanelChannelId ? `<#${config.applicationPanelChannelId}>` : "Not set"}\n` +
        `Application review channel: ${config.applicationReviewChannelId ? `<#${config.applicationReviewChannelId}>` : "Not set"}\n` +
        `Accepted role: ${config.applicationAcceptedRoleId ? `<@&${config.applicationAcceptedRoleId}>` : "Not set"}\n\n` +
        (selected ? `**Selected application: ${safeText(selected.name, 80)}**\n${safeText(selected.description, 500)}\n\n**Questions**\n${questionSummary}` : "No applications created yet. Click **Add Application** to create one.") +
        "\n\nCreate and manage multiple application forms, then post the selected panel to the configured channel.",
      components: applicationSetupComponents(config),
    };
  }

  if (section === "automod") {
    const a = config.automod;
    return {
      content:
        "**Nexora Systems — Advanced Automod**\\n" +
        `Overall status: **${a.enabled ? "Enabled" : "Disabled"}**\\n` +
        `Spam: ${a.spam ? "On" : "Off"} • Repeated messages: ${a.repeated ? "On" : "Off"} • Caps: ${a.caps ? "On" : "Off"}\\n` +
        `Blocked words: ${(a.blockedWords || []).length} • Link filter: ${a.filterLinks ? "On" : "Off"} • Invite filter: ${a.filterInvites ? "On" : "Off"}\\n` +
        `Mention spam: ${a.mentionSpam ? "On" : "Off"}\\n` +
        `Log channel: ${a.logChannelId ? `<#${a.logChannelId}>` : "Not set"}\\n` +
        `Exempt roles: ${(a.exemptRoleIds || []).map(id => `<@&${id}>`).join(", ") || "None"}\\n` +
        `Exempt channels: ${(a.exemptChannelIds || []).map(id => `<#${id}>`).join(", ") || "None"}\\n\\n` +
        "Use the buttons to enable or disable protections. Select a log channel and exempt roles. Blocked words are managed with the text editor. Automod deletes matching messages and records actions in the log channel.",
      components: automodSetupComponents(config),
    };
  }

  if (section === "dashboard") {
    const buttonSummary = (config.dashboardButtons || []).map(button => `• **${safeText(button.label, 80)}** — ${button.response ? "Private response" : safeText(button.url || "No action configured", 150)}`).join("\n") || "No buttons configured";
    return {
      content:
        "**Nexora Systems — Dashboard Settings**\n" +
        `Post channel: ${config.dashboardChannelId ? `<#${config.dashboardChannelId}>` : "Not set"}\n` +
        `Title: ${safeText(config.dashboardTitle, 100)}\n` +
        `Banner: ${config.dashboardBannerUrl ? "Configured" : "Not set"}\n` +
        `Footer: ${safeText(config.dashboardFooter || "None", 100)}\n` +
        `Buttons:\n${buttonSummary}\n\n` +
        "Choose a channel, edit the panel content, and add, edit, or remove buttons. Buttons appear underneath the dashboard embed. Use `/dashboard post` or `/dashboard update` to publish changes.",
      components: dashboardSetupComponents(config),
    };
  }

  return {
    content:
      "**Nexora Systems — Strike Roles**\n" +
      `Strike 1: ${config.strikeRoles["strike 1"] ? `<@&${config.strikeRoles["strike 1"]}>` : "Not set"}\n` +
      `Strike 2: ${config.strikeRoles["strike 2"] ? `<@&${config.strikeRoles["strike 2"]}>` : "Not set"}\n` +
      `Strike 3: ${config.strikeRoles["strike 3"] ? `<@&${config.strikeRoles["strike 3"]}>` : "Not set"}\n\n` +
      "Choose the role for each strike level.",
    components: [
      rolePicker("setup_strike_1", "Select Strike 1 role"),
      rolePicker("setup_strike_2", "Select Strike 2 role"),
      rolePicker("setup_strike_3", "Select Strike 3 role"),
      backButton(),
    ],
  };
}

function ticketOptionModal(option = null) {
  const name = new TextInputBuilder().setCustomId("option_name").setLabel("Option name")
    .setPlaceholder("Example: General Support").setStyle(TextInputStyle.Short).setMaxLength(50).setRequired(true);
  const description = new TextInputBuilder().setCustomId("option_description").setLabel("Option description")
    .setPlaceholder("What does this department handle?").setStyle(TextInputStyle.Paragraph).setMaxLength(100).setRequired(true);
  if (option) { name.setValue(option.name); description.setValue(option.description || ""); }
  return new ModalBuilder().setCustomId(option ? "ticket_option_edit_modal" : "ticket_option_modal")
    .setTitle(option ? "Edit Ticket Option" : "Add Ticket Option")
    .addComponents(new ActionRowBuilder().addComponents(name), new ActionRowBuilder().addComponents(description));
}

// =====================================
// COMMANDS
// =====================================

const commands = [
  new SlashCommandBuilder()
    .setName("setup")
    .setDescription("Open the Nexora Systems configuration menu.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName("autorole")
    .setDescription("Configure the role automatically given to new members.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(s =>
      s.setName("add")
        .setDescription("Set the role automatically assigned when someone joins.")
        .addRoleOption(o => o.setName("role").setDescription("Role to assign to new members").setRequired(true))
    )
    .addSubcommand(s =>
      s.setName("remove")
        .setDescription("Remove the configured automatic join role.")
    ),

  new SlashCommandBuilder()
    .setName("infraction")
    .setDescription("Issue a staff infraction.")
    .addSubcommand(s =>
      s.setName("issue")
        .setDescription("Issue an infraction.")
        .addUserOption(o => o.setName("user").setDescription("Staff member").setRequired(true))
        .addStringOption(o =>
          o.setName("type").setDescription("Infraction type").setRequired(true)
            .addChoices(
              { name: "Warning", value: "warning" },
              { name: "Strike 1", value: "strike 1" },
              { name: "Strike 2", value: "strike 2" },
              { name: "Strike 3", value: "strike 3" },
              { name: "Suspend", value: "suspend" },
              { name: "Termination", value: "termination" }
            )
        )
        .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(true))
        .addStringOption(o => o.setName("duration").setDescription("Suspension duration, e.g. 2d or 12h").setRequired(false))
    ),

  new SlashCommandBuilder()
    .setName("moderation")
    .setDescription("Moderation records.")
    .addSubcommand(s =>
      s.setName("history")
        .setDescription("View moderation history.")
        .addUserOption(o => o.setName("user").setDescription("User to look up").setRequired(false))
    ),

  new SlashCommandBuilder()
    .setName("void")
    .setDescription("Void an infraction or promotion.")
    .addIntegerOption(o => o.setName("case-id").setDescription("Case number").setRequired(true).setMinValue(1))
    .addStringOption(o => o.setName("reason").setDescription("Reason for voiding").setRequired(true)),

  new SlashCommandBuilder()
    .setName("promotion")
    .setDescription("Issue a staff promotion.")
    .addSubcommand(s =>
      s.setName("issue")
        .setDescription("Promote a staff member.")
        .addUserOption(o => o.setName("user").setDescription("Staff member").setRequired(true))
        .addRoleOption(o => o.setName("role").setDescription("New role").setRequired(true))
        .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(true))
    ),

  new SlashCommandBuilder()
    .setName("ban")
    .setDescription("Ban a member.")
    .addUserOption(o => o.setName("user").setDescription("Member").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(false)),

  new SlashCommandBuilder()
    .setName("kick")
    .setDescription("Kick a member.")
    .addUserOption(o => o.setName("user").setDescription("Member").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(false)),

  new SlashCommandBuilder()
    .setName("timeout")
    .setDescription("Timeout a member.")
    .addUserOption(o => o.setName("user").setDescription("Member").setRequired(true))
    .addStringOption(o => o.setName("duration").setDescription("Examples: 10m, 2h, 1d").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(false)),

  new SlashCommandBuilder()
    .setName("untimeout")
    .setDescription("Remove a member timeout.")
    .addUserOption(o => o.setName("user").setDescription("Member").setRequired(true))
    .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(false)),

  new SlashCommandBuilder()
    .setName("purge")
    .setDescription("Delete recent messages.")
    .addIntegerOption(o => o.setName("amount").setDescription("1–100 messages").setRequired(true).setMinValue(1).setMaxValue(100)),

  new SlashCommandBuilder().setName("lock").setDescription("Lock this channel."),
  new SlashCommandBuilder().setName("unlock").setDescription("Unlock this channel."),

  new SlashCommandBuilder()
    .setName("slowmode")
    .setDescription("Set channel slowmode.")
    .addIntegerOption(o => o.setName("seconds").setDescription("0–21600 seconds").setRequired(true).setMinValue(0).setMaxValue(21600)),

  new SlashCommandBuilder()
    .setName("security")
    .setDescription("Security tools and configuration.")
    .addSubcommand(s => s.setName("configure").setDescription("Configure security and verification roles.")
      .addRoleOption(o => o.setName("suspend_role").setDescription("Security Suspend role").setRequired(true))
      .addRoleOption(o => o.setName("authorized_bot_role").setDescription("Role allowed to add bots").setRequired(true))
      .addRoleOption(o => o.setName("verified_role").setDescription("Verified member role").setRequired(true))
      .addRoleOption(o => o.setName("unverified_role").setDescription("Un-Verified member role").setRequired(true)))
    .addSubcommand(s => s.setName("suspend").setDescription("Apply Security Suspend to a member.")
      .addUserOption(o => o.setName("user").setDescription("Member to suspend").setRequired(true))
      .addStringOption(o => o.setName("reason").setDescription("Reason").setRequired(false)))
    .addSubcommand(s => s.setName("unsuspend").setDescription("Remove Security Suspend from a member.")
      .addUserOption(o => o.setName("user").setDescription("Member to unsuspend").setRequired(true))),

  new SlashCommandBuilder()
    .setName("verify-panel")
    .setDescription("Post the member verification panel.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  new SlashCommandBuilder()
    .setName("dashboard")
    .setDescription("Preview, post, or update the configured dashboard.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(s => s.setName("post").setDescription("Post the dashboard."))
    .addSubcommand(s => s.setName("preview").setDescription("Preview the dashboard privately."))
    .addSubcommand(s => s.setName("update").setDescription("Update the previously posted dashboard.")),

  new SlashCommandBuilder()
    .setName("shop")
    .setDescription("View the server shop catalog."),

  new SlashCommandBuilder()
    .setName("order")
    .setDescription("Place an order from the server shop."),

  new SlashCommandBuilder()
    .setName("order-cancel")
    .setDescription("Cancel one of your pending orders.")
    .addIntegerOption(o => o.setName("order_id").setDescription("The order number to cancel").setRequired(true).setMinValue(1))
    .addStringOption(o => o.setName("reason").setDescription("Optional cancellation reason").setRequired(false).setMaxLength(300)),

  new SlashCommandBuilder()
    .setName("review")
    .setDescription("Leave a review for Nexora Studio."),

  new SlashCommandBuilder()
    .setName("order-deadline")
    .setDescription("Send a customer their estimated order completion date.")
    .addIntegerOption(o => o.setName("order_id").setDescription("The order number").setRequired(true).setMinValue(1))
    .addStringOption(o => o.setName("estimated_date").setDescription("Estimated completion date (e.g. December 15, 2026)").setRequired(true).setMaxLength(100)),

  new SlashCommandBuilder()
    .setName("ticket")
    .setDescription("Ticket system.")
    .addSubcommand(s => s.setName("panel").setDescription("Post the ticket panel."))
    .addSubcommand(s => s.setName("close").setDescription("Close and delete this ticket."))
    .addSubcommand(s => s.setName("claim").setDescription("Claim this ticket."))
    .addSubcommand(s =>
      s.setName("priority")
        .setDescription("Change the ticket priority.")
        .addStringOption(o =>
          o.setName("level").setDescription("Priority level").setRequired(true)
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
        .addUserOption(o => o.setName("user").setDescription("Member to add").setRequired(true))
    )
    .addSubcommand(s =>
      s.setName("remove")
        .setDescription("Remove a member from this ticket.")
        .addUserOption(o => o.setName("user").setDescription("Member to remove").setRequired(true))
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
    GatewayIntentBits.DirectMessages,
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

client.once("ready", async () => {
  console.log(`Nexora Systems logged in as ${client.user.tag}`);

  try {
    const rest = new REST({ version: "10" }).setToken(TOKEN);
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
    console.log(`Registered ${commands.length} Nexora Systems slash commands.`);
  } catch (error) {
    console.error("Could not register slash commands:", error);
  }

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

  if (!member.user.bot && config.unverifiedRoleId) {
    await member.roles.add(config.unverifiedRoleId, "Assign unverified role to new member").catch(err => console.warn("Could not assign unverified role:", err.message));
  }

  if (member.user.bot) {
    try {
      const logs = await member.guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 8 });
      const entry = logs.entries.find(e => e.target?.id === member.id && Date.now() - e.createdTimestamp < 30000);
      const inviter = entry?.executor ? await member.guild.members.fetch(entry.executor.id).catch(() => null) : null;
      const authorized = inviter && config.authorizedBotAdderRoleId && hasRole(inviter, config.authorizedBotAdderRoleId);
      if (!authorized && config.securitySuspendRoleId) {
        await applySecuritySuspend(member, config, "Bot added by an unauthorized member").catch(err => console.warn("Could not fully security-suspend added bot:", err.message));
        if (inviter) await applySecuritySuspend(inviter, config, "Invited a bot without the authorized role").catch(err => console.warn("Could not fully security-suspend bot inviter:", err.message));
        await sendLog(member.guild, config.securityLogChannelId, new EmbedBuilder().setColor(0xe74c3c).setTitle("Unauthorized Bot Added").setDescription(`Bot: ${member}\nInviter: ${inviter || "Could not identify inviter"}\nBoth receive the Security Suspend role when assignable.`).setTimestamp());
      }
    } catch (err) { console.warn("Bot-add audit check failed; ensure View Audit Log is enabled:", err.message); }
  }

  if (config.autoRoleId) {
    const role = member.guild.roles.cache.get(config.autoRoleId) ||
      await member.guild.roles.fetch(config.autoRoleId).catch(() => null);
    const botMember = member.guild.members.me ||
      await member.guild.members.fetchMe().catch(() => null);

    if (role && !role.managed && role.id !== member.guild.id && botMember &&
        botMember.permissions.has(PermissionFlagsBits.ManageRoles) &&
        role.position < botMember.roles.highest.position) {
      await member.roles.add(role, "Configured automatic join role").catch(error => {
        console.error(`Could not assign autorole ${role.id} to ${member.user.tag}:`, error);
      });
    } else {
      console.warn(`Autorole could not be assigned in ${member.guild.name}: role missing or above the bot's highest role, or Manage Roles permission missing.`);
    }
  }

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
  config._guildId = interaction.guildId;

  try {
    if (interaction.isButton() && interaction.customId === "member_verify") {
      if (!config.verifiedRoleId || !config.unverifiedRoleId) return interaction.reply({ content: "Verification is not configured yet.", ephemeral: true });
      const verified = await interaction.guild.roles.fetch(config.verifiedRoleId).catch(() => null);
      const unverified = await interaction.guild.roles.fetch(config.unverifiedRoleId).catch(() => null);
      if (!verified) return interaction.reply({ content: "The Verified role is missing. Contact staff.", ephemeral: true });
      await interaction.member.roles.add(verified, "Member completed verification");
      if (unverified) await interaction.member.roles.remove(unverified, "Member completed verification").catch(() => {});
      return interaction.reply({ content: "You are now verified. Welcome!", ephemeral: true });
    }

    if (interaction.isButton() && interaction.customId.startsWith("ticket_reopen:")) {
      const originalChannelId = interaction.customId.split(":")[1];
      const ticket = db.tickets[originalChannelId];
      if (!ticket || ticket.status !== "closed") return interaction.reply({ content: "This ticket is no longer available to reopen.", ephemeral: true });
      if (!isAdmin(interaction.member) && !hasRole(interaction.member, config.staffRoleId) && !hasRole(interaction.member, ticket.staffRoleId)) return interaction.reply({ content: "Only ticket staff can reopen tickets.", ephemeral: true });
      const member = await interaction.guild.members.fetch(ticket.userId).catch(() => null);
      const staffRole = await interaction.guild.roles.fetch(ticket.staffRoleId).catch(() => null);
      if (!member) return interaction.reply({ content: "The original ticket member is no longer in this server. The ticket cannot be reopened.", ephemeral: true });
      if (!staffRole) return interaction.reply({ content: "The ticket's assigned staff role no longer exists. Update the ticket configuration before reopening.", ephemeral: true });
      await interaction.deferReply({ ephemeral: true });
      const reopenedChannel = await interaction.guild.channels.create({
        name: (ticket.closedChannelName || `ticket-${ticket.optionName || "support"}-${member.user.username}`).replace(/[^a-z0-9-]/gi, "-").toLowerCase().slice(0, 90),
        type: ChannelType.GuildText,
        parent: config.ticketCategoryId || undefined,
        permissionOverwrites: [
          { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
          { id: member.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
          { id: staffRole.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
          { id: interaction.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
        ],
      });
      const oldKey = originalChannelId;
      const reopenedTicket = { ...ticket, channelId: reopenedChannel.id, status: "open", reopenedAt: Date.now(), reopenedBy: interaction.user.id, lastActivityAt: Date.now(), closedAt: null, closedBy: null, messageId: null };
      db.tickets[reopenedChannel.id] = reopenedTicket;
      delete db.tickets[oldKey];
      saveDB();
      const ticketMessage = await reopenedChannel.send({
        content: `<@${member.id}> <@&${staffRole.id}>`,
        embeds: [ticketEmbed(reopenedTicket)],
        components: [ticketButtons()],
        allowedMentions: { users: [member.id], roles: [staffRole.id] },
      });
      reopenedTicket.messageId = ticketMessage.id;
      saveDB();
      await interaction.message.edit({ components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("ticket_reopen_used").setLabel("Ticket Reopened").setEmoji("✅").setStyle(ButtonStyle.Success).setDisabled(true))] }).catch(() => {});
      return interaction.editReply({ content: `Ticket reopened: ${reopenedChannel}` });
    }

    // OPEN SETUP
    if (interaction.isChatInputCommand() && interaction.commandName === "setup") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }
            return interaction.reply({
        content: "**Nexora Systems Configuration**\nChoose a section below.",
        components: [setupMenu()],
        ephemeral: true,
      });
    }

    // SELECT SETUP SECTION
    if (interaction.isStringSelectMenu() && interaction.customId === "setup_menu") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }

      return interaction.update(setupSectionMessage(interaction.values[0], config));
    }

    // RETURN TO SETUP HOME
    if (interaction.isButton() && interaction.customId === "setup_back") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }

      return interaction.update({
        content: "**Nexora Systems Configuration**\nChoose a section below.",
        components: [setupMenu()],
      });
    }

    // APPLICATION SETUP: select an application
    if (interaction.isStringSelectMenu() && interaction.customId === "application_select") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      config.selectedApplicationId = interaction.values[0];
      config.selectedApplicationQuestionIndex = 0;
      saveDB();
      return interaction.update(setupSectionMessage("applications", config));
    }

    if (interaction.isStringSelectMenu() && interaction.customId === "application_question_select") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      config.selectedApplicationQuestionIndex = Number(interaction.values[0]);
      saveDB();
      const app = selectedApplication(config);
      return interaction.update({ content: `**${safeText(app.name, 80)} — Questions**\nSelected question ${config.selectedApplicationQuestionIndex + 1}: ${safeText(app.questions[config.selectedApplicationQuestionIndex], 500)}`, components: applicationQuestionsComponents(config, app) });
    }

    if (interaction.isButton() && interaction.customId === "application_add") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      if (config.applications.length >= 25) return interaction.reply({ content: "You can create up to 25 applications.", ephemeral: true });
      return interaction.showModal(applicationEditorModal());
    }

    if (interaction.isButton() && interaction.customId === "application_edit") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const app = selectedApplication(config);
      if (!app) return interaction.reply({ content: "Select an application first.", ephemeral: true });
      return interaction.showModal(applicationEditorModal(app));
    }

    if (interaction.isButton() && interaction.customId === "application_remove") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const app = selectedApplication(config);
      if (!app) return interaction.reply({ content: "Select an application first.", ephemeral: true });
      config.applications = config.applications.filter(item => item.id !== app.id);
      config.selectedApplicationId = config.applications[0]?.id || null;
      config.selectedApplicationQuestionIndex = 0;
      saveDB();
      return interaction.update(setupSectionMessage("applications", config));
    }

    if (interaction.isModalSubmit() && (interaction.customId === "application_add_modal" || interaction.customId.startsWith("application_edit_modal:"))) {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const name = interaction.fields.getTextInputValue("application_name").trim();
      const description = interaction.fields.getTextInputValue("application_description").trim();
      if (!name || !description) return interaction.reply({ content: "Enter an application name and description.", ephemeral: true });
      if (interaction.customId === "application_add_modal") {
        if (config.applications.length >= 25) return interaction.reply({ content: "You can create up to 25 applications.", ephemeral: true });
        const app = { id: `${Date.now()}${Math.floor(Math.random() * 1000)}`, name: name.slice(0, 80), description: description.slice(0, 1000), questions: [] };
        config.applications.push(app);
        config.selectedApplicationId = app.id;
        config.selectedApplicationQuestionIndex = 0;
      } else {
        const id = interaction.customId.split(":")[1];
        const app = config.applications.find(item => item.id === id);
        if (!app) return interaction.reply({ content: "That application no longer exists.", ephemeral: true });
        app.name = name.slice(0, 80);
        app.description = description.slice(0, 1000);
      }
      saveDB();
      return interaction.reply({ content: "Application saved. Reopen `/setup` → Applications to continue configuring it.", ephemeral: true });
    }

    if (interaction.isButton() && interaction.customId === "application_questions") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const app = selectedApplication(config);
      if (!app) return interaction.reply({ content: "Select an application first.", ephemeral: true });
      return interaction.update({ content: `**${safeText(app.name, 80)} — Questions**\nAdd, edit, or remove the questions applicants answer in DMs.\n\n${app.questions.map((q, i) => `**${i + 1}.** ${safeText(q, 250)}`).join("\n") || "No questions configured yet."}`, components: applicationQuestionsComponents(config, app) });
    }

    if (interaction.isButton() && interaction.customId === "application_questions_back") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      return interaction.update(setupSectionMessage("applications", config));
    }

    if (interaction.isButton() && interaction.customId === "application_question_add") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const app = selectedApplication(config);
      if (!app || app.questions.length >= 10) return interaction.reply({ content: "Select an application with fewer than 10 questions.", ephemeral: true });
      return interaction.showModal(applicationQuestionModal(app));
    }

    if (interaction.isButton() && interaction.customId === "application_question_edit") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const app = selectedApplication(config);
      const index = config.selectedApplicationQuestionIndex || 0;
      if (!app?.questions[index]) return interaction.reply({ content: "Select a question first.", ephemeral: true });
      return interaction.showModal(applicationQuestionModal(app, index));
    }

    if (interaction.isButton() && interaction.customId === "application_question_remove") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const app = selectedApplication(config);
      const index = config.selectedApplicationQuestionIndex || 0;
      if (!app?.questions[index]) return interaction.reply({ content: "Select a question first.", ephemeral: true });
      app.questions.splice(index, 1);
      config.selectedApplicationQuestionIndex = Math.max(0, index - 1);
      saveDB();
      return interaction.update({ content: `**${safeText(app.name, 80)} — Questions**\nQuestion removed.\n\n${app.questions.map((q, i) => `**${i + 1}.** ${safeText(q, 250)}`).join("\n") || "No questions configured yet."}`, components: applicationQuestionsComponents(config, app) });
    }

    if (interaction.isModalSubmit() && (interaction.customId === "application_question_add_modal" || interaction.customId.startsWith("application_question_edit_modal:"))) {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const app = selectedApplication(config);
      if (!app) return interaction.reply({ content: "Select an application first.", ephemeral: true });
      const question = interaction.fields.getTextInputValue("application_question_text").trim();
      if (!question) return interaction.reply({ content: "Question cannot be empty.", ephemeral: true });
      if (interaction.customId === "application_question_add_modal") {
        if (app.questions.length >= 10) return interaction.reply({ content: "An application can have up to 10 questions.", ephemeral: true });
        app.questions.push(question.slice(0, 500));
        config.selectedApplicationQuestionIndex = app.questions.length - 1;
      } else {
        const index = Number(interaction.customId.split(":")[1]);
        if (!Number.isInteger(index) || !app.questions[index]) return interaction.reply({ content: "That question no longer exists.", ephemeral: true });
        app.questions[index] = question.slice(0, 500);
        config.selectedApplicationQuestionIndex = index;
      }
      saveDB();
      return interaction.reply({ content: "Question saved. Reopen `/setup` → Applications → Manage Questions to continue.", ephemeral: true });
    }

    if (interaction.isButton() && interaction.customId === "application_post") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const app = selectedApplication(config);
      if (!app || !app.questions.length) return interaction.reply({ content: "Create an application and add at least one question first.", ephemeral: true });
      if (!config.applicationPanelChannelId) return interaction.reply({ content: "Select an application panel channel in `/setup` → Applications first.", ephemeral: true });
      const channel = await interaction.guild.channels.fetch(config.applicationPanelChannelId).catch(() => null);
      if (!channel?.isTextBased()) return interaction.reply({ content: "The configured panel channel could not be found.", ephemeral: true });
      await channel.send({ embeds: [applicationEmbed(app)], components: [applicationPanelButton(interaction.guildId, app.id)] });
      return interaction.reply({ content: `Posted **${safeText(app.name, 80)}** in ${channel}.`, ephemeral: true });
    }

    // Applicant starts the form; answers are collected in DMs.
    if (interaction.isButton() && interaction.customId.startsWith("application_apply:")) {
      // Acknowledge immediately so Discord does not show "This app didn't respond".
      await interaction.deferReply({ ephemeral: true });
      const [, guildId, appId] = interaction.customId.split(":");
      const guild = await client.guilds.fetch(guildId).catch(() => null);
      const appConfig = guild ? getConfig(guildId) : null;
      const app = appConfig?.applications.find(item => item.id === appId);
      if (!app || !app.questions.length) {
        return interaction.editReply({ content: "This application is no longer available." });
      }
      if (!appConfig.applicationReviewChannelId) {
        return interaction.editReply({ content: "Applications are not fully configured yet. Please contact staff." });
      }
      const key = `${guildId}:${interaction.user.id}`;
      if (applicationSessions.has(key)) {
        return interaction.editReply({ content: "You already have an application in progress. Check your DMs." });
      }

      const session = {
        guildId,
        appId,
        applicantId: interaction.user.id,
        applicationName: app.name,
        questions: [...app.questions],
        answers: [],
        index: 0,
      };
      // Register before sending the first DM so a quick response is not missed.
      applicationSessions.set(key, session);
      try {
        await interaction.user.send({
          embeds: [new EmbedBuilder()
            .setColor(0x7c3aed)
            .setTitle(`${app.name} Application`)
            .setDescription(`Thanks for applying to **${guild?.name || "our server"}**. Please answer each question in a separate DM. Type \`cancel\` at any time to stop.`)]
        });
        await interaction.user.send(`**Question 1/${app.questions.length}:**\n${safeText(app.questions[0], 500)}`);
        return interaction.editReply({ content: "Check DMs! I've sent you the first application question." });
      } catch (error) {
        applicationSessions.delete(key);
        console.error("Could not start application DM:", error);
        return interaction.editReply({ content: "I couldn't DM you. Enable **Direct Messages** for this server, then click Apply again." });
      }
    }

    // Review an application submission.
    if (interaction.isButton() && interaction.customId.startsWith("application_decision:")) {
      const [, decision, guildId, submissionId] = interaction.customId.split(":");
      const submission = db.applicationSubmissions?.[submissionId];
      if (!submission || submission.guildId !== guildId) return interaction.reply({ content: "This application submission could not be found.", ephemeral: true });
      if (!isStaff(interaction.member, config)) return interaction.reply({ content: "Only staff can review applications.", ephemeral: true });
      if (submission.status !== "Pending") return interaction.reply({ content: `This application has already been ${submission.status.toLowerCase()}.`, ephemeral: true });
      submission.status = decision === "accept" ? "Accepted" : "Declined";
      submission.reviewedBy = interaction.user.id;
      submission.reviewedAt = Date.now();
      saveDB();
      let roleResult = "";
      if (decision === "accept" && config.applicationAcceptedRoleId) {
        const member = await interaction.guild.members.fetch(submission.applicantId).catch(() => null);
        if (member) {
          try { await member.roles.add(config.applicationAcceptedRoleId, "Application accepted"); roleResult = `\nRole assigned: <@&${config.applicationAcceptedRoleId}>`; }
          catch { roleResult = "\nRole could not be assigned; check bot permissions and role hierarchy."; }
        } else roleResult = "\nApplicant is no longer in the server; role was not assigned.";
      }
      const reviewedEmbed = EmbedBuilder.from(interaction.message.embeds[0] || new EmbedBuilder())
        .setColor(decision === "accept" ? 0x2ecc71 : 0xe74c3c)
        .addFields({ name: "Decision", value: `${submission.status} by ${interaction.user}${roleResult}`, inline: false })
        .setTimestamp();
      await interaction.message.edit({ embeds: [reviewedEmbed], components: [] });
      const applicant = await client.users.fetch(submission.applicantId).catch(() => null);
      if (applicant) await applicant.send({ embeds: [new EmbedBuilder().setColor(decision === "accept" ? 0x2ecc71 : 0xe74c3c).setTitle(`Application ${submission.status}`).setDescription(`Your **${submission.applicationName}** application in **${interaction.guild.name}** has been ${submission.status.toLowerCase()}.`)] }).catch(() => {});
      return interaction.reply({ content: `Application ${submission.status.toLowerCase()}.${roleResult}`, ephemeral: true });
    }

    // ADVANCED AUTOMOD SETTINGS
    if (interaction.isButton() && interaction.customId.startsWith("automod_toggle:")) {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const key = interaction.customId.split(":")[1];
      const allowed = ["enabled", "spam", "repeated", "caps", "mentionSpam", "filterLinks", "filterInvites"];
      if (!allowed.includes(key)) return interaction.reply({ content: "Unknown automod setting.", ephemeral: true });
      config.automod[key] = !config.automod[key];
      saveDB();
      return interaction.update(setupSectionMessage("automod", config));
    }

    if (interaction.isButton() && interaction.customId === "automod_words_edit") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      return interaction.showModal(automodWordsModal(config));
    }

    if (interaction.isButton() && interaction.customId === "automod_thresholds_edit") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      return interaction.showModal(automodThresholdsModal(config));
    }

    if (interaction.isModalSubmit() && interaction.customId === "automod_thresholds_modal") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const spamLimit = Number(interaction.fields.getTextInputValue("spam_limit"));
      const spamWindow = Number(interaction.fields.getTextInputValue("spam_window"));
      const capsPercent = Number(interaction.fields.getTextInputValue("caps_percent"));
      const mentionLimit = Number(interaction.fields.getTextInputValue("mention_limit"));
      if (!Number.isInteger(spamLimit) || spamLimit < 2 || spamLimit > 20 ||
          !Number.isInteger(spamWindow) || spamWindow < 2 || spamWindow > 30 ||
          !Number.isInteger(capsPercent) || capsPercent < 50 || capsPercent > 100 ||
          !Number.isInteger(mentionLimit) || mentionLimit < 2 || mentionLimit > 20) {
        return interaction.reply({ content: "One or more values are outside the allowed ranges. Please check the labels and try again.", ephemeral: true });
      }
      config.automod.spamLimit = spamLimit;
      config.automod.spamWindowMs = spamWindow * 1000;
      config.automod.capsPercent = capsPercent;
      config.automod.mentionLimit = mentionLimit;
      saveDB();
      return interaction.reply({ content: "Automod thresholds saved.", ephemeral: true });
    }

    if (interaction.isModalSubmit() && interaction.customId === "automod_words_modal") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const raw = interaction.fields.getTextInputValue("automod_blocked_words");
      config.automod.blockedWords = [...new Set(raw.split(",").map(word => word.trim().toLowerCase()).filter(Boolean))].slice(0, 100);
      saveDB();
      return interaction.reply({ content: `Saved ${config.automod.blockedWords.length} blocked word(s).`, ephemeral: true });
    }

    // DASHBOARD SETTINGS
    if (interaction.isButton() && interaction.customId === "dashboard_edit_content") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      return interaction.showModal(dashboardContentModal(config));
    }

    if (interaction.isButton() && interaction.customId === "dashboard_link_add") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      if (config.dashboardButtons.length >= 25) return interaction.reply({ content: "You can add up to 25 dashboard links.", ephemeral: true });
      return interaction.showModal(dashboardLinkModal());
    }
    if (interaction.isStringSelectMenu() && interaction.customId === "dashboard_link_select") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      selectedDashboardLinks.set(interaction.guildId, Number(interaction.values[0]));
      return interaction.update(setupSectionMessage("dashboard", config));
    }
    if (interaction.isButton() && interaction.customId === "dashboard_link_edit") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const index = selectedDashboardLinks.get(interaction.guildId);
      if (!Number.isInteger(index) || !config.dashboardButtons[index]) return interaction.reply({ content: "Choose a dashboard link first.", ephemeral: true });
      return interaction.showModal(dashboardLinkModal(config.dashboardButtons[index], index));
    }
    if (interaction.isButton() && interaction.customId === "dashboard_link_remove") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const index = selectedDashboardLinks.get(interaction.guildId);
      if (!Number.isInteger(index) || !config.dashboardButtons[index]) return interaction.reply({ content: "Choose a dashboard link first.", ephemeral: true });
      const [removed] = config.dashboardButtons.splice(index, 1);
      selectedDashboardLinks.set(interaction.guildId, Math.max(0, index - 1)); saveDB();
      return interaction.update({ ...setupSectionMessage("dashboard", config), content: `Removed **${safeText(removed.label, 80)}**.\n\n${setupSectionMessage("dashboard", config).content}` });
    }
    if (interaction.isModalSubmit() && (interaction.customId === "dashboard_link_add_modal" || interaction.customId.startsWith("dashboard_link_edit_modal:"))) {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const label = interaction.fields.getTextInputValue("dashboard_link_label").trim();
      const url = interaction.fields.getTextInputValue("dashboard_link_url").trim();
      const response = interaction.fields.getTextInputValue("dashboard_button_response").trim();
      const emoji = interaction.fields.getTextInputValue("dashboard_link_emoji").trim();
      if (!label) return interaction.reply({ content: "Enter a button label.", ephemeral: true });
      if (url && !/^https?:\/\//i.test(url)) return interaction.reply({ content: "Enter a valid http:// or https:// URL, or leave the URL blank.", ephemeral: true });
      if (!url && !response) return interaction.reply({ content: "Add either a website URL or a private response for this button.", ephemeral: true });
      const buttonData = { label: label.slice(0, 80), url: url.slice(0, 500), response: response.slice(0, 1500), emoji: emoji.slice(0, 32) };
      if (interaction.customId === "dashboard_link_add_modal") config.dashboardButtons.push(buttonData);
      else {
        const index = Number(interaction.customId.split(":")[1]);
        if (!config.dashboardButtons[index]) return interaction.reply({ content: "That dashboard button no longer exists.", ephemeral: true });
        config.dashboardButtons[index] = buttonData;
        selectedDashboardLinks.set(interaction.guildId, index);
      }
      saveDB();
      return interaction.reply({ content: "Dashboard button saved. Run `/dashboard update` to refresh the existing dashboard message.", ephemeral: true });
    }

    if (interaction.isModalSubmit() && interaction.customId === "dashboard_content_modal") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const title = interaction.fields.getTextInputValue("dashboard_title").trim();
      const description = interaction.fields.getTextInputValue("dashboard_description").trim();
      const banner = interaction.fields.getTextInputValue("dashboard_banner").trim();
      const footer = interaction.fields.getTextInputValue("dashboard_footer").trim();
      const color = interaction.fields.getTextInputValue("dashboard_color").trim().replace(/^#/, "");
      if (!title || !description) return interaction.reply({ content: "A panel title and description are required.", ephemeral: true });
      if (banner && !/^https?:\/\//i.test(banner)) return interaction.reply({ content: "The banner must be a valid HTTP or HTTPS image URL.", ephemeral: true });
      if (!/^[0-9a-fA-F]{6}$/.test(color)) return interaction.reply({ content: "Enter a valid six-character HEX color, such as 5865F2.", ephemeral: true });
      config.dashboardTitle = title.slice(0, 256);
      config.dashboardDescription = description.slice(0, 3500);
      config.dashboardBannerUrl = banner.slice(0, 500);
      config.dashboardFooter = footer.slice(0, 2048);
      config.dashboardColor = color.toUpperCase();
      saveDB();
      return interaction.reply({ content: "Dashboard content saved. Reopen `/setup` → Dashboard Settings to review it, then use `/dashboard` to post it.", ephemeral: true });
    }


    // DELETE SHOP PRODUCT
    if (interaction.isStringSelectMenu() && interaction.customId === "shop_product_delete_select") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }
      const productIndex = Number(interaction.values[0]);
      if (!Number.isInteger(productIndex) || productIndex < 0 || productIndex >= config.shopProducts.length) {
        return interaction.reply({ content: "That product could not be found. Reopen Shop Settings and try again.", ephemeral: true });
      }
      const [removedProduct] = config.shopProducts.splice(productIndex, 1);
      saveDB();
      const updated = setupSectionMessage("shop", config);
      return interaction.update({
        ...updated,
        content: updated.content + `\n\nDeleted **${safeText(removedProduct.name, 80)}**.`,
      });
    }

    // SELECT, EDIT, AND REMOVE TICKET OPTIONS
    if (interaction.isStringSelectMenu() && interaction.customId === "ticket_option_select") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      selectedTicketOptions.set(interaction.guildId, Number(interaction.values[0]));
      return interaction.update(setupSectionMessage("tickets", config));
    }
    if (interaction.isButton() && interaction.customId === "ticket_option_edit") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const index = selectedTicketOptions.get(interaction.guildId);
      if (!Number.isInteger(index) || !config.ticketOptions[index]) return interaction.reply({ content: "Choose a ticket option first.", ephemeral: true });
      return interaction.showModal(ticketOptionModal(config.ticketOptions[index]));
    }
    if (interaction.isButton() && interaction.customId === "ticket_option_remove") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const index = selectedTicketOptions.get(interaction.guildId);
      if (!Number.isInteger(index) || !config.ticketOptions[index]) return interaction.reply({ content: "Choose a ticket option first.", ephemeral: true });
      const [removed] = config.ticketOptions.splice(index, 1);
      selectedTicketOptions.set(interaction.guildId, Math.max(0, index - 1)); saveDB();
      const updated = setupSectionMessage("tickets", config);
      return interaction.update({ ...updated, content: `Removed **${safeText(removed.name, 80)}**.\n\n${updated.content}` });
    }

    // ADD SHOP PRODUCT
    if (interaction.isButton() && interaction.customId === "shop_product_add") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }
      if (config.shopProducts.length >= 25) {
        return interaction.reply({ content: "You can only have 25 shop products.", ephemeral: true });
      }
      return interaction.showModal(addShopProductModal());
    }

    // SAVE SHOP PRODUCT
    if (interaction.isModalSubmit() && interaction.customId === "shop_product_modal") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }
      if (config.shopProducts.length >= 25) {
        return interaction.reply({ content: "You can only have 25 shop products.", ephemeral: true });
      }
      const name = interaction.fields.getTextInputValue("product_name").trim();
      const description = interaction.fields.getTextInputValue("product_description").trim();
      const price = interaction.fields.getTextInputValue("product_price").trim();
      if (!name || !description || !price) {
        return interaction.reply({ content: "Fill in the product name, description, and price.", ephemeral: true });
      }
      config.shopProducts.push({ name: name.slice(0, 80), description: description.slice(0, 200), price: price.slice(0, 40) });
      saveDB();
      return interaction.reply({ content: `Added **${safeText(name, 80)}** to the shop. Reopen \`/setup\` → Shop Settings to view the updated catalog.`, ephemeral: true });
    }

    // ADD TICKET OPTION
    if (interaction.isButton() && interaction.customId === "ticket_option_add") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }

      if (config.ticketOptions.length >= 25) {
        return interaction.reply({ content: "You can only have 25 ticket options.", ephemeral: true });
      }

      return interaction.showModal(ticketOptionModal());
    }

    // SUBMIT NEW TICKET OPTION FORM
    if (interaction.isModalSubmit() && (interaction.customId === "ticket_option_modal" || interaction.customId === "ticket_option_edit_modal")) {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }

      const name = interaction.fields.getTextInputValue("option_name").trim();
      const description = interaction.fields.getTextInputValue("option_description").trim();

      if (!name || !description) {
        return interaction.reply({ content: "Enter an option name and description.", ephemeral: true });
      }

      if (config.ticketOptions.length >= 25) {
        return interaction.reply({ content: "You can only have 25 ticket options.", ephemeral: true });
      }

      const editingIndex = interaction.customId === "ticket_option_edit_modal" ? selectedTicketOptions.get(interaction.guildId) : null;
      if (interaction.customId === "ticket_option_edit_modal" && (!Number.isInteger(editingIndex) || !config.ticketOptions[editingIndex])) {
        return interaction.reply({ content: "That ticket option no longer exists. Select it again and retry.", ephemeral: true });
      }
      pendingTicketOptions.set(`${interaction.guildId}:${interaction.user.id}`, {
        name: name.slice(0, 50), description: description.slice(0, 100), editingIndex,
      });

      return interaction.reply({
        content: `**${name}**\n${description}\n\nSelect the staff role for this ticket option.`,
        components: [rolePicker("ticket_option_staff_role", "Select assigned staff role")],
        ephemeral: true,
      });
    }

    // SELECT STAFF ROLE FOR NEW TICKET OPTION
    if (interaction.isRoleSelectMenu() && interaction.customId === "ticket_option_staff_role") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }

      const key = `${interaction.guildId}:${interaction.user.id}`;
      const pending = pendingTicketOptions.get(key);

      if (!pending) {
        return interaction.reply({
          content: "That ticket option form expired. Click Add option and try again.",
          ephemeral: true,
        });
      }

      if (Number.isInteger(pending.editingIndex)) {
        const existing = config.ticketOptions[pending.editingIndex];
        if (!existing) return interaction.update({ content: "That ticket option no longer exists.", components: [] });
        config.ticketOptions[pending.editingIndex] = { name: pending.name, description: pending.description, roleId: interaction.values[0] };
      } else {
        config.ticketOptions.push({ name: pending.name, description: pending.description, roleId: interaction.values[0] });
      }
      pendingTicketOptions.delete(key);
      saveDB();
      const updated = setupSectionMessage("tickets", config);
      return interaction.update({ ...updated, content: `${Number.isInteger(pending.editingIndex) ? "Updated" : "Added"} **${safeText(pending.name, 80)}**.\n\n${updated.content}` });
    }

    // ROLE SELECTORS
    if (interaction.isRoleSelectMenu()) {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }

      const id = interaction.values[0];
      const customId = interaction.customId;

      const singleSettings = {
        setup_role_staff: "staffRoleId",
        setup_role_void: "voidRoleId",
        setup_shop_manager_role: "shopManagerRoleId",
        setup_application_accepted_role: "applicationAcceptedRoleId",
      };

      if (singleSettings[customId]) {
        config[singleSettings[customId]] = id;
      } else if (customId === "setup_role_removal") {
        config.removalRoleIds = interaction.values;
      } else if (customId === "setup_role_restorable") {
        config.restorableRoleIds = interaction.values;
      } else if (customId === "setup_role_termination") {
        config.terminationRoleIds = interaction.values;
      } else if (customId === "setup_automod_exempt_roles") {
        config.automod.exemptRoleIds = interaction.values;
      } else if (customId === "setup_strike_1") {
        config.strikeRoles["strike 1"] = id;
      } else if (customId === "setup_strike_2") {
        config.strikeRoles["strike 2"] = id;
      } else if (customId === "setup_strike_3") {
        config.strikeRoles["strike 3"] = id;
      } else {
        return;
      }

      saveDB();

      const section = customId.startsWith("setup_strike") ? "strikes" :
        customId.startsWith("setup_automod_") ? "automod" :
        customId === "setup_shop_manager_role" ? "shop" :
        customId === "setup_application_accepted_role" ? "applications" : "roles";
      return interaction.update(setupSectionMessage(section, config));
    }

    // CHANNEL SELECTORS
    if (interaction.isChannelSelectMenu()) {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }

      const channelId = interaction.values[0];

      if (interaction.customId === "setup_automod_logs") {
        config.automod.logChannelId = channelId;
        saveDB();
        return interaction.update(setupSectionMessage("automod", config));
      }
      if (interaction.customId === "setup_automod_exempt_channels") {
        config.automod.exemptChannelIds = interaction.values;
        saveDB();
        return interaction.update(setupSectionMessage("automod", config));
      }

      const channelSettings = {
        setup_ticket_category: "ticketCategoryId",
        setup_ticket_panel: "ticketPanelChannelId",
        setup_ticket_logs: "ticketLogChannelId",
        setup_channel_infraction: "infractionLogChannelId",
        setup_channel_promotion: "promotionLogChannelId",
        setup_channel_moderation: "moderationLogChannelId",
        setup_channel_security: "securityLogChannelId",
        setup_shop_orders: "shopOrderChannelId",
        setup_shop_reviews: "reviewChannelId",
        setup_dashboard_channel: "dashboardChannelId",
        setup_application_panel_channel: "applicationPanelChannelId",
        setup_application_review_channel: "applicationReviewChannelId",
      };

      const setting = channelSettings[interaction.customId];
      if (!setting) return;

      config[setting] = channelId;
      saveDB();

      const section = interaction.customId.startsWith("setup_ticket") ? "tickets" :
        (interaction.customId === "setup_shop_orders" || interaction.customId === "setup_shop_reviews") ? "shop" :
        interaction.customId === "setup_dashboard_channel" ? "dashboard" :
        interaction.customId.startsWith("setup_application_") ? "applications" : "logs";
      return interaction.update(setupSectionMessage(section, config));
    }

    // SELECT SHOP PRODUCT TO ORDER
    if (interaction.isStringSelectMenu() && interaction.customId === "shop_order_select") {
      const productIndex = Number(interaction.values[0]);
      const product = config.shopProducts[productIndex];
      if (!product) return interaction.reply({ content: "That product is no longer available.", ephemeral: true });
      return interaction.showModal(shopOrderModal(productIndex));
    }

    // SUBMIT SHOP ORDER
    if (interaction.isModalSubmit() && interaction.customId.startsWith("shop_order_modal:")) {
      const productIndex = Number(interaction.customId.split(":")[1]);
      const product = config.shopProducts[productIndex];
      if (!product) return interaction.reply({ content: "That product is no longer available.", ephemeral: true });
      const quantityText = interaction.fields.getTextInputValue("order_quantity").trim();
      const quantity = Number(quantityText);
      const notes = interaction.fields.getTextInputValue("order_notes").trim();
      if (!/^\d+$/.test(quantityText) || quantity < 1 || quantity > 99) {
        return interaction.reply({ content: "Enter a quantity from 1 to 99.", ephemeral: true });
      }
      if (!config.shopOrderChannelId) {
        return interaction.reply({ content: "The order destination is not configured. Ask an administrator to set it in `/setup` → Shop Settings.", ephemeral: true });
      }
      const orderChannel = await interaction.guild.channels.fetch(config.shopOrderChannelId).catch(() => null);
      if (!orderChannel || !orderChannel.isTextBased() || !orderChannel.send) {
        return interaction.reply({ content: "The configured order channel could not be found. Ask an administrator to update Shop Settings.", ephemeral: true });
      }
      const orderId = config.nextOrderId++;
      const orderKey = `${interaction.guildId}:${orderId}`;
      const orderRecord = {
        id: orderId,
        guildId: interaction.guildId,
        userId: interaction.user.id,
        productName: product.name,
        price: product.price,
        quantity,
        notes,
        status: "Pending",
        channelId: orderChannel.id,
        createdAt: Date.now(),
      };
      db.orders ||= {};
      db.orders[orderKey] = orderRecord;
      saveDB();
      const orderEmbed = new EmbedBuilder()
        .setColor(0xf1c40f)
        .setTitle(`New Shop Order #${orderId}`)
        .addFields(
          { name: "Customer", value: `${interaction.user} (\`${interaction.user.id}\`)` },
          { name: "Product", value: safeText(product.name, 80), inline: true },
          { name: "Unit Price", value: safeText(product.price, 40), inline: true },
          { name: "Quantity", value: String(quantity), inline: true },
          { name: "Notes", value: notes ? safeText(notes, 500) : "None" },
          { name: "Status", value: "🟡 Pending", inline: true }
        )
        .setTimestamp();
      const orderMessage = await orderChannel.send({ embeds: [orderEmbed], components: [shopOrderButtons(orderId)] });
      orderRecord.messageId = orderMessage.id;
      saveDB();
      return interaction.reply({ content: `Your order #${orderId} for **${safeText(product.name, 80)}** (quantity: ${quantity}) has been sent.`, ephemeral: true });
    }

    // STAFF DM MESSAGE SUBMISSION FOR AN ORDER
    if (interaction.isModalSubmit() && interaction.customId.startsWith("shop_order_dm_modal:")) {
      const orderId = Number(interaction.customId.split(":")[1]);
      const order = db.orders?.[`${interaction.guildId}:${orderId}`];
      if (!order) return interaction.reply({ content: "That order could not be found.", ephemeral: true });
      if (!isAdmin(interaction.member) && !hasRole(interaction.member, config.shopManagerRoleId)) {
        return interaction.reply({ content: "You are not allowed to manage shop orders.", ephemeral: true });
      }
      const message = interaction.fields.getTextInputValue("dm_message").trim();
      const customer = await client.users.fetch(order.userId).catch(() => null);
      if (!customer) return interaction.reply({ content: "I couldn't find that customer account.", ephemeral: true });
      try {
        await customer.send({ embeds: [new EmbedBuilder().setColor(0x2878d0)
          .setTitle(`Message about Nexora Systems Order #${orderId}`)
          .setDescription(message).setTimestamp()] });
        return interaction.reply({ content: `Your message was sent to <@${order.userId}>.`, ephemeral: true });
      } catch {
        return interaction.reply({ content: "I couldn't DM that customer. They may have DMs disabled.", ephemeral: true });
      }
    }

    // CUSTOMER REVIEW SUBMISSION
    if (interaction.isModalSubmit() && interaction.customId === "customer_review_modal") {
      if (!config.reviewChannelId) {
        return interaction.reply({ content: "Reviews are not configured yet. Please ask an administrator to select a review channel in `/setup` → Shop Settings.", ephemeral: true });
      }
      const ratingText = interaction.fields.getTextInputValue("review_rating").trim();
      const rating = Number(ratingText);
      const reviewText = interaction.fields.getTextInputValue("review_text").trim();
      if (!/^[1-5]$/.test(ratingText) || rating < 1 || rating > 5) {
        return interaction.reply({ content: "Please enter a rating from 1 to 5.", ephemeral: true });
      }
      if (reviewText.length < 5) {
        return interaction.reply({ content: "Please write a little more about your experience (at least 5 characters).", ephemeral: true });
      }
      const reviewChannel = await interaction.guild.channels.fetch(config.reviewChannelId).catch(() => null);
      if (!reviewChannel || !reviewChannel.isTextBased() || !reviewChannel.send) {
        return interaction.reply({ content: "The configured review channel could not be found. Please contact an administrator.", ephemeral: true });
      }
      const stars = "⭐".repeat(rating) + "☆".repeat(5 - rating);
      const reviewEmbed = new EmbedBuilder()
        .setColor(0x8b5cf6)
        .setTitle("New Customer Review")
        .setDescription(safeText(reviewText, 1500))
        .addFields(
          { name: "Customer", value: `${interaction.user}`, inline: true },
          { name: "Rating", value: `${stars} (${rating}/5)`, inline: true }
        )
        .setThumbnail(interaction.user.displayAvatarURL())
        .setTimestamp();
      await reviewChannel.send({ embeds: [reviewEmbed] });
      return interaction.reply({ content: "Thank you! Your review has been submitted. We appreciate your feedback!", ephemeral: true });
    }

    // TICKET OPTION SELECT
    if (interaction.isStringSelectMenu() && interaction.customId === "ticket_panel_option_select") {
      const index = Number(interaction.values[0]);
      const option = config.ticketOptions[index];

      if (!option) {
        return interaction.reply({ content: "That ticket option is no longer available.", ephemeral: true });
      }

      return createTicket(interaction, option);
    }

    // TICKET BUTTONS
    if (interaction.isButton()) {
      const dashboardResponseMatch = /^dashboard_response:(\d+)$/.exec(interaction.customId);
      if (dashboardResponseMatch) {
        const buttonIndex = Number(dashboardResponseMatch[1]);
        const dashboardButton = config.dashboardButtons?.[buttonIndex];
        if (!dashboardButton || !String(dashboardButton.response || "").trim()) {
          return interaction.reply({ content: "This dashboard button is no longer configured.", ephemeral: true });
        }
        return interaction.reply({ content: safeText(dashboardButton.response, 1500), ephemeral: true, allowedMentions: { parse: [] } });
      }

      const orderAction = /^(shop_order_accept|shop_order_decline|shop_order_dm):(\d+)$/.exec(interaction.customId);
      if (orderAction) {
        if (!isAdmin(interaction.member) && !hasRole(interaction.member, config.shopManagerRoleId)) {
          return interaction.reply({ content: "You are not allowed to manage shop orders.", ephemeral: true });
        }
        const action = orderAction[1];
        const orderId = Number(orderAction[2]);
        const order = db.orders?.[`${interaction.guildId}:${orderId}`];
        if (!order) return interaction.reply({ content: "That order could not be found.", ephemeral: true });
        if (action === "shop_order_dm") return interaction.showModal(shopOrderDMModal(orderId));
        if (order.status !== "Pending") {
          return interaction.reply({ content: `This order has already been ${order.status.toLowerCase()}.`, ephemeral: true });
        }
        const accepted = action === "shop_order_accept";
        order.status = accepted ? "Accepted" : "Declined";
        order.reviewedBy = interaction.user.id;
        order.reviewedAt = Date.now();
        saveDB();
        const existingFields = (interaction.message.embeds[0]?.fields || [])
          .filter(field => field.name !== "Status" && field.name !== "Reviewed by")
          .map(field => ({ name: field.name, value: field.value, inline: field.inline }));
        const updatedEmbed = EmbedBuilder.from(interaction.message.embeds[0])
          .setColor(accepted ? 0x2ecc71 : 0xe74c3c)
          .setTitle(`Shop Order #${orderId} — ${order.status}`)
          .setFields(
            ...existingFields,
            { name: "Status", value: accepted ? "✅ Accepted" : "❌ Declined", inline: true },
            { name: "Reviewed by", value: `${interaction.user}`, inline: true }
          );
        await interaction.message.edit({ embeds: [updatedEmbed], components: [shopOrderButtons(orderId, true)] });
        const customer = await client.users.fetch(order.userId).catch(() => null);
        let dmSent = false;
        if (customer) {
          try {
            await customer.send({ embeds: [new EmbedBuilder()
              .setColor(accepted ? 0x2ecc71 : 0xe74c3c)
              .setTitle(`Your Nexora Systems Order #${orderId} Was ${order.status}`)
              .setDescription(accepted
                ? `Good news! Your order for **${safeText(order.productName, 80)}** has been accepted by the Nexora Systems team.`
                : `Your order for **${safeText(order.productName, 80)}** has been declined by the Nexora Systems team. Please contact the server if you have questions.`)
              .addFields({ name: "Quantity", value: String(order.quantity), inline: true },
                { name: "Status", value: order.status, inline: true })
              .setTimestamp()] });
            dmSent = true;
          } catch {}
        }
        return interaction.reply({ content: `Order #${orderId} ${order.status.toLowerCase()}. Customer DM ${dmSent ? "sent" : "could not be delivered (their DMs may be closed)"}.`, ephemeral: true });
      }

      const ticket = db.tickets[interaction.channelId];

      if (interaction.customId === "ticket_claim") {
        if (!ticket || ticket.status !== "open") {
          return interaction.reply({ content: "This is not an open ticket.", ephemeral: true });
        }

        if (!isAdmin(interaction.member) && !hasRole(interaction.member, ticket.staffRoleId)) {
          return interaction.reply({ content: "Only this ticket's assigned staff can claim it.", ephemeral: true });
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

        return interaction.reply({ content: "You claimed this ticket.", ephemeral: true });
      }

      if (interaction.customId === "ticket_close") {
        if (!ticket || ticket.status !== "open") {
          return interaction.reply({ content: "This is not an open ticket.", ephemeral: true });
        }

        return closeTicket(interaction, ticket);
      }
    }

    if (!interaction.isChatInputCommand()) return;

    const command = interaction.commandName;

    if (command === "autorole") {
      if (!isAdmin(interaction.member)) {
        return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      }

      const subcommand = interaction.options.getSubcommand();
      if (subcommand === "remove") {
        if (!config.autoRoleId) return interaction.reply({ content: "No autorole is currently configured.", ephemeral: true });
        const oldRoleId = config.autoRoleId;
        config.autoRoleId = null;
        saveDB();
        return interaction.reply({ content: `Removed the autorole configuration (<@&${oldRoleId}>). New members will no longer receive it.`, ephemeral: true });
      }

      if (subcommand === "add") {
        const role = interaction.options.getRole("role");
        const botMember = interaction.guild.members.me ||
          await interaction.guild.members.fetchMe().catch(() => null);

        if (!role || role.id === interaction.guild.id || role.managed) {
          return interaction.reply({ content: "That role cannot be used as an autorole. Choose a normal server role.", ephemeral: true });
        }
        if (!botMember || !botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
          return interaction.reply({ content: "I need the **Manage Roles** permission to assign the autorole.", ephemeral: true });
        }
        if (role.position >= botMember.roles.highest.position) {
          return interaction.reply({ content: "Move my bot role above the selected role in **Server Settings → Roles**, then run this command again.", ephemeral: true });
        }

        config.autoRoleId = role.id;
        saveDB();
        return interaction.reply({ content: `Autorole set to ${role}. New members will receive this role when they join.`, ephemeral: true });
      }
    }

    if (command === "dashboard") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      const action = interaction.options.getSubcommand();
      config._guildId = interaction.guildId;
      config._memberCount = interaction.guild.memberCount;
      config._roleCount = interaction.guild.roles.cache.size;
      config._channelCount = interaction.guild.channels.cache.size;
      if (action === "preview") return interaction.reply({ embeds: [dashboardEmbed(config)], components: dashboardButtonRows(config), ephemeral: true });
      if (!config.dashboardChannelId) return interaction.reply({ content: "Set the dashboard channel in `/setup` → Dashboard Settings first.", ephemeral: true });
      const target = await interaction.guild.channels.fetch(config.dashboardChannelId).catch(() => null);
      if (!target || !target.isTextBased() || !target.send) return interaction.reply({ content: "The configured dashboard channel could not be found.", ephemeral: true });
      if (action === "update") {
        if (!config.dashboardMessageId) return interaction.reply({ content: "No saved dashboard message exists yet. Use `/dashboard post` first.", ephemeral: true });
        const existing = await target.messages.fetch(config.dashboardMessageId).catch(() => null);
        if (!existing) return interaction.reply({ content: "The saved dashboard message was not found. Use `/dashboard post` to create a new one.", ephemeral: true });
        await existing.edit({ embeds: [dashboardEmbed(config)], components: dashboardButtonRows(config) });
        return interaction.reply({ content: `Dashboard updated in ${target}.`, ephemeral: true });
      }
      const posted = await target.send({ embeds: [dashboardEmbed(config)], components: dashboardButtonRows(config) });
      config.dashboardMessageId = posted.id;
      saveDB();
      return interaction.reply({ content: `Dashboard panel posted in ${target}.`, ephemeral: true });
    }

    if (command === "verify-panel") {
      if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
      if (!config.verifiedRoleId || !config.unverifiedRoleId) return interaction.reply({ content: "Configure the Verified and Un-Verified roles with `/security configure` first.", ephemeral: true });
      const embed = new EmbedBuilder().setColor(0x2ecc71).setTitle("Member Verification").setDescription("Press the button below to verify your membership and unlock the server.");
      await interaction.channel.send({ embeds: [embed], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId("member_verify").setLabel("Verify").setEmoji("✅").setStyle(ButtonStyle.Success))] });
      return interaction.reply({ content: "Verification panel posted.", ephemeral: true });
    }

    if (command === "security") {
      const sub = interaction.options.getSubcommand();
      if (sub === "configure") {
        if (!isAdmin(interaction.member)) return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
        config.securitySuspendRoleId = interaction.options.getRole("suspend_role").id;
        config.authorizedBotAdderRoleId = interaction.options.getRole("authorized_bot_role").id;
        config.verifiedRoleId = interaction.options.getRole("verified_role").id;
        config.unverifiedRoleId = interaction.options.getRole("unverified_role").id;
        saveDB();
        return interaction.reply({ content: "Security Suspend, authorized bot-adder, Verified, and Un-Verified roles saved.", ephemeral: true });
      }
      if (!isAdmin(interaction.member) && !hasRole(interaction.member, config.staffRoleId)) return interaction.reply({ content: "You need administrator or configured staff permissions.", ephemeral: true });
      const target = interaction.options.getMember("user");
      if (!target) return interaction.reply({ content: "That member is not in this server.", ephemeral: true });
      if (!config.securitySuspendRoleId) return interaction.reply({ content: "Configure the Security Suspend role with `/security configure` first.", ephemeral: true });
      const role = await interaction.guild.roles.fetch(config.securitySuspendRoleId).catch(() => null);
      if (!role) return interaction.reply({ content: "The configured Security Suspend role no longer exists.", ephemeral: true });
      if (sub === "suspend") {
        const changed = await applySecuritySuspend(target, config, interaction.options.getString("reason") || `Security suspended by ${interaction.user.tag}`);
        return interaction.reply({ content: changed ? `${target} has been Security Suspended. Their removable roles were saved and removed.` : `${target} was already Security Suspended.`, ephemeral: true });
      }
      const restored = await removeSecuritySuspend(target, config, `Security unsuspended by ${interaction.user.tag}`);
      return interaction.reply({ content: restored ? `${target} has been unsuspended and their saved roles have been restored.` : `${target} has been unsuspended. No saved role snapshot was found to restore.`, ephemeral: true });
    }

    // TICKET SLASH COMMANDS
    if (command === "ticket") {
      const subcommand = interaction.options.getSubcommand();
      const ticket = db.tickets[interaction.channelId];

      if (subcommand === "panel") {
        if (!isAdmin(interaction.member)) {
          return interaction.reply({ content: "Administrator permission required.", ephemeral: true });
        }
        if (!config.ticketPanelChannelId) {
          return interaction.reply({ content: "Set the ticket panel channel in `/setup` first.", ephemeral: true });
        }
        if (!config.ticketOptions.length) {
          return interaction.reply({ content: "Add at least one ticket option in `/setup` → Ticket Settings first.", ephemeral: true });
        }

        const panelChannel = await interaction.guild.channels.fetch(config.ticketPanelChannelId).catch(() => null);
        if (!panelChannel || !panelChannel.isTextBased() || !panelChannel.send) {
          return interaction.reply({ content: "The configured ticket panel channel could not be found.", ephemeral: true });
        }

        const panelEmbed = new EmbedBuilder()
          .setColor(0x2878d0)
          .setTitle("Nexora Systems | Support")
          .setDescription("Choose a department from the menu below to open a support ticket.")
          .setTimestamp();

        await panelChannel.send({ embeds: [panelEmbed], components: [ticketPanel(config)] });
                return interaction.reply({ content: `Ticket panel posted in ${panelChannel}.`, ephemeral: true });
      }

      if (!ticket || ticket.status !== "open") {
        return interaction.reply({ content: "This command can only be used inside an open ticket.", ephemeral: true });
      }

      if (subcommand === "claim") {
        if (!isAdmin(interaction.member) && !hasRole(interaction.member, ticket.staffRoleId)) {
          return interaction.reply({ content: "Only this ticket's assigned staff can claim it.", ephemeral: true });
        }
        if (ticket.claimedBy) {
          return interaction.reply({ content: `This ticket has already been claimed by <@${ticket.claimedBy}>.`, ephemeral: true });
        }
        ticket.claimedBy = interaction.user.id;
        saveDB();
        const ticketMessage = ticket.messageId
          ? await interaction.channel.messages.fetch(ticket.messageId).catch(() => null)
          : null;
        if (ticketMessage) {
          await ticketMessage.edit({ embeds: [ticketEmbed(ticket)], components: [ticketButtons()] });
        }
        return interaction.reply({ content: "You claimed this ticket.", ephemeral: true });
      }

      if (subcommand === "close") return closeTicket(interaction, ticket);

      if (subcommand === "priority") {
        if (!isAdmin(interaction.member) && !hasRole(interaction.member, ticket.staffRoleId)) {
          return interaction.reply({ content: "Only this ticket's assigned staff can change its priority.", ephemeral: true });
        }
        ticket.priority = interaction.options.getString("level");
        saveDB();
        const ticketMessage = ticket.messageId
          ? await interaction.channel.messages.fetch(ticket.messageId).catch(() => null)
          : null;
        if (ticketMessage) {
          await ticketMessage.edit({ embeds: [ticketEmbed(ticket)], components: [ticketButtons()] });
        }
        return interaction.reply({ content: `Ticket priority set to **${priorities[ticket.priority].label}**.`, ephemeral: true });
      }

      if (subcommand === "add" || subcommand === "remove") {
        if (!isAdmin(interaction.member) && !hasRole(interaction.member, ticket.staffRoleId)) {
          return interaction.reply({ content: "Only this ticket's assigned staff can manage ticket members.", ephemeral: true });
        }
        const user = interaction.options.getUser("user");
        const member = await interaction.guild.members.fetch(user.id).catch(() => null);
        if (!member) {
          return interaction.reply({ content: "That member could not be found in this server.", ephemeral: true });
        }
        if (subcommand === "add") {
          await interaction.channel.permissionOverwrites.edit(member.id, {
            ViewChannel: true, SendMessages: true, ReadMessageHistory: true,
          });
          return interaction.reply({ content: `Added ${user} to this ticket.`, ephemeral: true });
        }
        if (user.id === ticket.userId) {
          return interaction.reply({ content: "You cannot remove the ticket creator.", ephemeral: true });
        }
        await interaction.channel.permissionOverwrites.delete(member.id).catch(async () => {
          await interaction.channel.permissionOverwrites.edit(member.id, {
            ViewChannel: false, SendMessages: false, ReadMessageHistory: false,
          });
        });
        return interaction.reply({ content: `Removed ${user} from this ticket.`, ephemeral: true });
      }
    }

    if (command === "shop") {
      if (!config.shopProducts.length) {
        return interaction.reply({ content: "The shop is empty right now.", ephemeral: true });
      }
      const embed = new EmbedBuilder()
        .setColor(0x2878d0)
        .setTitle("Nexora Systems | Shop")
        .setDescription(config.shopProducts.map((product, index) =>
          `**${index + 1}. ${safeText(product.name, 80)}** — ${safeText(product.price, 40)}\n${safeText(product.description, 200)}`
        ).join("\n\n"))
        .setFooter({ text: "Use /order to place an order." });
      return interaction.reply({ embeds: [embed] });
    }

    if (command === "order") {
      if (!config.shopProducts.length) {
        return interaction.reply({ content: "The shop is empty right now.", ephemeral: true });
      }
      const options = config.shopProducts.slice(0, 25).map((product, index) => ({
        label: safeText(product.name, 100),
        description: safeText(`${product.price} — ${product.description}`, 100),
        value: String(index),
      }));
      const select = new StringSelectMenuBuilder()
        .setCustomId("shop_order_select")
        .setPlaceholder("Choose a product to order")
        .addOptions(options);
      return interaction.reply({
        content: "Select the product you want to order:",
        components: [new ActionRowBuilder().addComponents(select)],
        ephemeral: true,
      });
    }

    if (command === "review") {
      return interaction.showModal(reviewModal());
    }

    if (command === "order-cancel") {
      const orderId = interaction.options.getInteger("order_id");
      const reason = interaction.options.getString("reason") || "No reason provided.";
      const order = db.orders?.[`${interaction.guildId}:${orderId}`];
      if (!order) return interaction.reply({ content: `I couldn't find order #${orderId}.`, ephemeral: true });
      const manager = isAdmin(interaction.member) || hasRole(interaction.member, config.shopManagerRoleId);
      if (order.userId !== interaction.user.id && !manager) {
        return interaction.reply({ content: "You can only cancel your own orders.", ephemeral: true });
      }
      if (order.status !== "Pending" && !(manager && order.status === "Accepted")) {
        return interaction.reply({ content: `Order #${orderId} cannot be cancelled because its status is **${order.status}**.`, ephemeral: true });
      }
      order.status = "Cancelled";
      order.cancelledAt = Date.now();
      order.cancelledBy = interaction.user.id;
      order.cancelReason = reason;
      saveDB();

      const orderChannel = await interaction.guild.channels.fetch(order.channelId).catch(() => null);
      if (orderChannel?.isTextBased() && order.messageId) {
        const orderMessage = await orderChannel.messages.fetch(order.messageId).catch(() => null);
        if (orderMessage) {
          const oldEmbed = orderMessage.embeds[0];
          const fields = (oldEmbed?.fields || []).filter(field => field.name !== "Status" && field.name !== "Cancellation reason");
          const updated = oldEmbed ? EmbedBuilder.from(oldEmbed).setColor(0x777777).setTitle(`Shop Order #${orderId} — Cancelled`).setFields(
            ...fields,
            { name: "Status", value: "Cancelled", inline: true },
            { name: "Cancellation reason", value: safeText(reason, 300) }
          ) : null;
          if (updated) await orderMessage.edit({ embeds: [updated], components: [shopOrderButtons(orderId, true)] }).catch(() => {});
        }
      }
      if (manager && order.userId !== interaction.user.id) {
        const customer = await client.users.fetch(order.userId).catch(() => null);
        if (customer) await customer.send({ embeds: [new EmbedBuilder().setColor(0x777777)
          .setTitle(`Nexora Studio Order #${orderId} Cancelled`)
          .setDescription(`Your order for **${safeText(order.productName, 80)}** has been cancelled by the Nexora Studio team.
**Reason:** ${safeText(reason, 300)}`)
          .setTimestamp()] }).catch(() => {});
      }
      return interaction.reply({ content: `Order #${orderId} has been cancelled.`, ephemeral: true });
    }

    if (command === "order-deadline") {
      if (!isAdmin(interaction.member) && !hasRole(interaction.member, config.shopManagerRoleId)) {
        return interaction.reply({ content: "You need the configured order management role to set order deadlines.", ephemeral: true });
      }
      const orderId = interaction.options.getInteger("order_id");
      const estimatedDate = interaction.options.getString("estimated_date").trim();
      const order = db.orders?.[`${interaction.guildId}:${orderId}`];
      if (!order) return interaction.reply({ content: `I couldn't find order #${orderId}.`, ephemeral: true });
      const customer = await client.users.fetch(order.userId).catch(() => null);
      if (!customer) return interaction.reply({ content: "I couldn't find the customer account for that order.", ephemeral: true });
      const deadlineEmbed = new EmbedBuilder()
        .setColor(0x8b5cf6)
        .setTitle(`Estimated Completion Date — Order #${orderId}`)
        .setDescription(`The Nexora Studio team has updated the estimated completion date for your **${safeText(order.productName, 80)}** order.`)
        .addFields(
          { name: "Estimated completion", value: safeText(estimatedDate, 100), inline: true },
          { name: "Current order status", value: safeText(order.status, 40), inline: true }
        )
        .setFooter({ text: "Please note that this is an estimate and may change." })
        .setTimestamp();
      try {
        await customer.send({ embeds: [deadlineEmbed] });
      } catch {
        return interaction.reply({ content: "I couldn't DM the customer because their DMs may be closed. The estimated date was not saved.", ephemeral: true });
      }
      order.estimatedDate = estimatedDate;
      order.estimatedDateSetBy = interaction.user.id;
      order.estimatedDateSetAt = Date.now();
      saveDB();
      const orderChannel = await interaction.guild.channels.fetch(order.channelId).catch(() => null);
      if (orderChannel?.isTextBased() && order.messageId) {
        const orderMessage = await orderChannel.messages.fetch(order.messageId).catch(() => null);
        if (orderMessage?.embeds[0]) {
          const oldFields = orderMessage.embeds[0].fields.filter(field => field.name !== "Estimated completion");
          const updated = EmbedBuilder.from(orderMessage.embeds[0]).setFields(
            ...oldFields,
            { name: "Estimated completion", value: safeText(estimatedDate, 100), inline: true }
          );
          await orderMessage.edit({ embeds: [updated] }).catch(() => {});
        }
      }
      return interaction.reply({ content: `The estimated completion date for order #${orderId} was DM'd to <@${order.userId}>.`, ephemeral: true });
    }

    // INFRACTIONS
    if (command === "infraction") {
      if (!isStaff(interaction.member, config)) {
        return interaction.reply({ content: "You need the configured staff role.", ephemeral: true });
      }

      const user = interaction.options.getUser("user");
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);

      if (!member) {
        return interaction.reply({ content: "That member is not in this server.", ephemeral: true });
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

        const removeIds = config.removalRoleIds.filter(id => member.roles.cache.has(id));
        if (removeIds.length) {
          await member.roles.remove(removeIds, `Suspended: ${reason}`);
        }
      }

      if (type === "termination") {
        const removeIds = [...new Set([
          ...config.removalRoleIds,
          ...config.terminationRoleIds,
        ])].filter(id => member.roles.cache.has(id));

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
        { expiresAt, restoreRoleIds, duration: duration || null }
      );

      await sendLog(
        interaction.guild,
        config.infractionLogChannelId,
        caseEmbed(record, "Infraction Issued")
      );

      await sendCaseDM(interaction.guild, user.id, record, "issued");

      return interaction.reply({
        content: `Issued **${type}** to ${user}. Case #${record.id}.`
      });
    }

    // MODERATION HISTORY
    if (command === "moderation") {
      if (!isStaff(interaction.member, config)) {
        return interaction.reply({ content: "You need the configured staff role.", ephemeral: true });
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
        return interaction.reply({ content: "No records found.", ephemeral: true });
      }

      const historyEmbed = new EmbedBuilder()
        .setTitle("Moderation History")
        .setColor(0x2878d0)
        .setDescription(
          records.map(record =>
            `**#${record.id}** • ${record.voided ? "VOIDED • " : ""}${record.type} • <@${record.userId}>\n${safeText(record.reason, 180)}`
          ).join("\n\n")
        );

      return interaction.reply({ embeds: [historyEmbed], ephemeral: true });
    }

    // VOID CASE
    if (command === "void") {
      if (!canVoid(interaction.member, config)) {
        return interaction.reply({ content: "You are not allowed to void cases.", ephemeral: true });
      }

      const id = interaction.options.getInteger("case-id");
      const reason = interaction.options.getString("reason");

      const record = db.cases.find(caseRecord =>
        caseRecord.id === id && caseRecord.guildId === interaction.guildId
      );

      if (!record) {
        return interaction.reply({ content: "Case not found.", ephemeral: true });
      }

      if (record.voided) {
        return interaction.reply({ content: "That case is already voided.", ephemeral: true });
      }

      record.voided = true;
      record.voidReason = reason;
      record.voidedBy = interaction.user.id;

      if (record.type === "suspend" || record.type === "termination") {
        const member = await interaction.guild.members.fetch(record.userId).catch(() => null);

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
          const member = await interaction.guild.members.fetch(record.userId).catch(() => null);
          if (member) await member.roles.remove(roleId).catch(() => {});
        }
      }

      if (record.type === "promotion" && record.roleId) {
        const member = await interaction.guild.members.fetch(record.userId).catch(() => null);
        if (member) await member.roles.remove(record.roleId).catch(() => {});
      }

      saveDB();

      // DM THE USER THAT THEIR CASE WAS VOIDED
      await sendCaseDM(interaction.guild, record.userId, record, "voided");

      await sendLog(
        interaction.guild,
        config.infractionLogChannelId,
        new EmbedBuilder()
          .setTitle(`Case #${id} Voided`)
          .setColor(0x777777)
          .setDescription(`Voided by ${interaction.user}\nReason: ${safeText(reason)}`)
          .setTimestamp()
      );

      return interaction.reply({ content: `Case #${id} has been voided.` });
    }

    // PROMOTION
    if (command === "promotion") {
      if (!isStaff(interaction.member, config)) {
        return interaction.reply({ content: "You need the configured staff role.", ephemeral: true });
      }

      const user = interaction.options.getUser("user");
      const role = interaction.options.getRole("role");
      const reason = interaction.options.getString("reason");

      const member = await interaction.guild.members.fetch(user.id).catch(() => null);

      if (!member) {
        return interaction.reply({ content: "That member is not in this server.", ephemeral: true });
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

      // DM THE USER ABOUT THEIR PROMOTION
      await sendCaseDM(interaction.guild, user.id, record, "issued");

      return interaction.reply({
        content: `Promoted ${user} with ${role}. Case #${record.id}.`
      });
    }

    // MODERATION COMMANDS
    const moderationCommands = [
      "ban", "kick", "timeout", "untimeout", "purge", "lock", "unlock", "slowmode",
    ];

    if (moderationCommands.includes(command)) {
      if (
        !interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers) &&
        !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
      ) {
        return interaction.reply({ content: "You need moderation permissions to use this command.", ephemeral: true });
      }

      let description = `${interaction.user} used /${command}`;

      const user = interaction.options.getUser("user");
      const reason = interaction.options.getString("reason") || "No reason provided.";

      if (["ban", "kick", "timeout", "untimeout"].includes(command)) {
        const member = await interaction.guild.members.fetch(user.id).catch(() => null);

        if (!member) {
          return interaction.reply({ content: "Member not found in this server.", ephemeral: true });
        }

        if (command === "ban") await member.ban({ reason });
        if (command === "kick") await member.kick(reason);

        if (command === "timeout") {
          const ms = durationMs(interaction.options.getString("duration"));

          if (!ms || ms > 28 * 86400000) {
            return interaction.reply({ content: "Use a valid duration up to 28 days.", ephemeral: true });
          }

          await member.timeout(ms, reason);
        }

        if (command === "untimeout") await member.timeout(null, reason);

        description += `\nTarget: ${user}\nReason: ${reason}`;
      }

      if (command === "purge") {
        const amount = interaction.options.getInteger("amount");
        const deleted = await interaction.channel.bulkDelete(amount, true);

        return interaction.reply({ content: `Deleted ${deleted.size} messages.`, ephemeral: true });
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

      return interaction.reply({ content: `Successfully ran /${command}.`, ephemeral: true });
    }

  } catch (error) {
    console.error("Interaction handler error:", error);

    const response = {
      content: "Something went wrong while processing that interaction. Check the bot console for details.",
      ephemeral: true,
    };

    if (interaction.isRepliable()) {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(response).catch(() => {});
      } else {
        await interaction.reply(response).catch(() => {});
      }
    }
  }
});

// Advanced automod: deletes configured violations and logs them.
const automodMessageBuckets = new Map();
const recentMessageContent = new Map();

client.on("messageCreate", async message => {
  if (!message.guild || message.author.bot) return;
  const config = getConfig(message.guild.id);
  const ticket = db.tickets[message.channelId];
  if (ticket && ticket.status === "open") { ticket.lastActivityAt = Date.now(); ticket.lastMessageCount = (ticket.lastMessageCount || 0) + 1; saveDB(); }

  const a = config.automod;
  if (a?.enabled) {
    const member = message.member || await message.guild.members.fetch(message.author.id).catch(() => null);
    const exempt = message.channelId === config.automod?.logChannelId ||
      (a.exemptChannelIds || []).includes(message.channelId) ||
      (member && (a.exemptRoleIds || []).some(id => member.roles.cache.has(id))) ||
      (member && (isAdmin(member) || isStaff(member, config)));
    if (!exempt) {
      const content = message.content || "";
      const normalized = content.toLowerCase();
      const key = `${message.guild.id}:${message.author.id}`;
      const now = Date.now();
      let violation = null;

      const bucket = (automodMessageBuckets.get(key) || []).filter(ts => now - ts < (a.spamWindowMs || 5000));
      bucket.push(now);
      automodMessageBuckets.set(key, bucket);

      if (a.spam && bucket.length >= (a.spamLimit || 6)) violation = "Message spam";
      if (!violation && a.repeated && content.length >= 4) {
        const previous = recentMessageContent.get(key);
        if (previous && previous.content === normalized && now - previous.at < 15000) violation = "Repeated message";
        recentMessageContent.set(key, { content: normalized, at: now });
      }
      if (!violation && a.caps && content.length >= (a.minCapsLength || 12)) {
        const letters = content.match(/[a-z]/gi) || [];
        const upper = content.match(/[A-Z]/g) || [];
        if (letters.length && (upper.length / letters.length) * 100 >= (a.capsPercent || 75)) violation = "Excessive capital letters";
      }
      if (!violation && (a.blockedWords || []).some(word => word && normalized.includes(word))) {
        violation = "Blocked word";
      }
      if (!violation && a.filterInvites && /(discord\.gg\/|discord(?:app)?\.com\/invite\/)/i.test(content)) violation = "Discord invite link";
      if (!violation && a.filterLinks && /https?:\/\//i.test(content)) violation = "Link filtering";
      if (!violation && a.mentionSpam && message.mentions.users.size + message.mentions.roles.size >= (a.mentionLimit || 5)) violation = "Mention spam";

      if (violation) {
        await message.delete().catch(() => {});
        await sendLog(message.guild, a.logChannelId || config.moderationLogChannelId,
          new EmbedBuilder().setColor(0xe67e22).setTitle("Automod Action")
            .setDescription(`**Member:** ${message.author}\\n**Channel:** ${message.channel}\\n**Reason:** ${violation}\\n**Action:** Message deleted`)
            .setTimestamp());
      }
    }
  }

  // Existing security message-flood trigger (kept separate from configurable automod).
  const key = `${message.guild.id}:${message.author.id}`;
  const now = Date.now();
  const recent = (spamBuckets.get(key) || []).filter(ts => now - ts < 5000);
  recent.push(now); spamBuckets.set(key, recent);
  if (recent.length >= 10) {
    spamBuckets.delete(key);
    if (config.securitySuspendRoleId) {
      const member = message.member || await message.guild.members.fetch(message.author.id).catch(() => null);
      if (member && !hasRole(member, config.securitySuspendRoleId)) {
        await applySecuritySuspend(member, config, "Sent 10 or more messages within five seconds").catch(err => console.warn("Spam security suspension could not be applied:", err.message));
        await sendLog(message.guild, config.securityLogChannelId, new EmbedBuilder().setColor(0xe74c3c).setTitle("Message Flood Detected").setDescription(`${member} received Security Suspend after sending 10 messages in five seconds.`).setTimestamp());
      }
    }
  }
});

// Ticket inactivity monitor: auto-close tickets with no activity for 24 hours.
setInterval(async () => {
  for (const ticket of Object.values(db.tickets)) {
    if (ticket.status !== "open" || !ticket.createdAt) continue;
    const last = ticket.lastActivityAt || ticket.createdAt;
    if (Date.now() - last < 24 * 60 * 60 * 1000) continue;
    const guild = await client.guilds.fetch(ticket.guildId).catch(() => null);
    const channel = guild ? await guild.channels.fetch(ticket.channelId).catch(() => null) : null;
    if (!channel) { ticket.status = "closed"; ticket.closedAt = Date.now(); saveDB(); continue; }
    const transcript = await createTicketTranscript(channel);
    ticket.status = "closed"; ticket.closedAt = Date.now(); ticket.closedBy = client.user?.id || "System"; saveDB();
    const autoConfig = getConfig(ticket.guildId);
    const autoLogMessage = await sendLog(guild, autoConfig.ticketLogChannelId,
      new EmbedBuilder().setColor(0xe74c3c).setTitle("Ticket Auto-Closed")
        .setDescription(`**Ticket:** #${channel.name}\n**Opened by:** <@${ticket.userId}>\n**Reason:** No messages for 24 hours\n\nUse the button below to reopen this ticket.`)
        .setTimestamp(), transcript);
    if (autoLogMessage) {
      ticket.closedChannelName = channel.name;
      ticket.transcriptChannelId = autoConfig.ticketLogChannelId;
      ticket.transcriptMessageId = autoLogMessage.id;
      saveDB();
      await autoLogMessage.edit({ components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ticket_reopen:${ticket.channelId}`).setLabel("Reopen Ticket").setEmoji("🔓").setStyle(ButtonStyle.Success))] }).catch(() => {});
      await channel.delete("Ticket automatically closed after 24 hours of inactivity; transcript saved").catch(err => console.warn("Could not delete auto-closed ticket channel:", err.message));
    } else {
      ticket.status = "open";
      ticket.closedAt = null;
      ticket.closedBy = null;
      saveDB();
      console.warn(`Auto-close skipped for ${channel.id}: transcript could not be sent to the ticket log channel.`);
    }
  }
}, 10 * 60 * 1000);

// Collect application answers in private messages. This listener intentionally
// handles DMs separately from the guild-only interaction handler above.
client.on("messageCreate", async message => {
  try {
    if (message.partial) await message.fetch();
    if (message.author?.bot || message.guild) return;
    const entries = [...applicationSessions.entries()].filter(([, session]) => session.applicantId === message.author.id);
  if (!entries.length) return;
  const [key, session] = entries[0];
  const answer = message.content.trim();
  if (!answer) return;
  if (answer.toLowerCase() === "cancel") {
    applicationSessions.delete(key);
    return message.reply("Your application has been cancelled. You can start again from the application panel.").catch(() => {});
  }
  session.answers.push(answer.slice(0, 1800));
  session.index += 1;
  if (session.index < session.questions.length) {
    return message.reply(`**Question ${session.index + 1}/${session.questions.length}:**\n${safeText(session.questions[session.index], 500)}`).catch(() => {});
  }
  applicationSessions.delete(key);
  const guild = await client.guilds.fetch(session.guildId).catch(() => null);
  const config = guild ? getConfig(session.guildId) : null;
  const reviewChannel = config?.applicationReviewChannelId
    ? await guild.channels.fetch(config.applicationReviewChannelId).catch(() => null)
    : null;
  if (!reviewChannel?.isTextBased()) {
    return message.reply("Your answers were received, but the review channel is unavailable. Please contact server staff.").catch(() => {});
  }
  const submissionId = `${Date.now()}${Math.floor(Math.random() * 10000)}`;
  const submission = {
    id: submissionId, guildId: session.guildId, applicantId: session.applicantId,
    applicationName: session.applicationName, answers: session.answers,
    status: "Pending", submittedAt: Date.now(),
  };
  db.applicationSubmissions[submissionId] = submission;
  saveDB();
  const fields = [
    { name: "Applicant", value: `<@${session.applicantId}> (\`${session.applicantId}\`)`, inline: false },
    ...session.questions.map((question, i) => ({ name: `${i + 1}. ${safeText(question, 120)}`, value: safeText(session.answers[i] || "No answer", 350), inline: false })),
  ];
  const embed = new EmbedBuilder().setColor(0xf1c40f).setTitle(`New Application | ${safeText(session.applicationName, 200)}`)
    .addFields(fields).setFooter({ text: `Submission ID: ${submissionId} • Pending review` }).setTimestamp();
  await reviewChannel.send({ embeds: [embed], components: [applicationReviewButtons(session.guildId, submissionId)] });
    return message.reply("Your application has been submitted successfully! Staff will review it and DM you their decision.").catch(() => {});
  } catch (error) {
    console.error("Application DM handler error:", error);
    if (message.channel?.isSendable()) {
      await message.reply("I ran into a problem processing that answer. Please contact server staff.").catch(() => {});
    }
  }
});

client.login(TOKEN).catch(error => {
  console.error("Nexora Systems failed to log in:", error);
  process.exit(1);
});
