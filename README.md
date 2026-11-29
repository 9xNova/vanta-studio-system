# Bad Games Systems

Discord moderation, staff infraction, promotion, logging, and ticket bot built with JavaScript and discord.js v14.

## Files
- `bot.js` — bot source
- `package.json` — dependencies and start script
- `.env.example` — environment variable template

## 1. Create the Discord application
1. Create an application in the Discord Developer Portal.
2. Add a bot user and copy its token.
3. Copy the Application ID.
4. Under **Bot**, enable **Server Members Intent**. Message Content is not required for the current commands, but can be enabled if you later add message-based features.
5. Invite it with the `bot` and `applications.commands` scopes. Give it the permissions it needs: Manage Roles, View Channels, Send Messages, Embed Links, Manage Channels, Manage Messages, Ban Members, Kick Members, Moderate Members, and Read Message History.

Keep the bot's highest role above every role it needs to assign or remove.

## 2. Configure environment
Copy `.env.example` to `.env`, then fill in:
- `DISCORD_TOKEN`
- `CLIENT_ID`
- `GUILD_ID` (optional; set this for faster command registration in one test server)

Never share your `.env` file or bot token.

## 3. Install and start
In the project directory run:

```bash
npm install
npm start
```

For Kastaro, upload the **unzipped project files** into the bot's application directory, select a Node.js runtime (18.17+; Node 20 LTS recommended), install dependencies with `npm install`, and use `npm start` as the startup command. Keep the `data/` directory on persistent storage so the JSON database survives restarts.

## 4. Initial setup in Discord
Run `/setup` as a server administrator:
- `/setup channels` — set infraction, promotion, and security log channels.
- `/setup roles` — set the void authorization role and Strike 1/2/3 roles.
- `/setup removal-roles` — choose up to five roles removed by suspension or termination. Run once for each action.
- `/setup restore-roles` — choose up to five roles eligible to be restored after suspension expiry or a void.
- `/setup tickets` — configure ticket category, support role, and panel channel.
- `/setup view` — inspect the saved settings.
- `/ticket panel` — post the ticket panel.

## Commands
- `/infraction issue` — issue suspend, termination, strike 1, strike 2, strike 3, or warning. Suspension requires a duration such as `7d`, `12h`, or `30m`.
- `/moderation history user` — show the latest 10 cases for a member.
- `/void case_id reason` — void a case. The configured Void Authorization role or a server administrator is required.
- `/promotion issue` — assign a promotion role and log it.
- `/ban`, `/kick`, `/timeout`, `/untimeout`, `/purge`, `/lock`, `/unlock`, `/slowmode`
- `/ticket panel`, `/ticket close`, `/ticket claim`, `/ticket add`, `/ticket remove`

## Important behavior and notes
- Case records are stored in `data/database.json`. Back up this file regularly.
- Suspension expiration is checked every 30 seconds. On expiry, only roles in `/setup restore-roles` are restored, and only if they were among the roles removed by that suspension.
- On a suspension void, the same eligible-role filter is used.
- Termination does not auto-restore roles; voiding a termination restores only configured eligible roles that were actually removed.
- Voiding a strike removes its configured strike role. If a member has multiple active cases of the same strike level, review their history before voiding because the role is shared.
- Voiding a promotion removes the role granted by that promotion.
- The bot stores data in a local JSON file. This is suitable for a single bot process; do not run multiple instances against the same data file.
- Discord role hierarchy and channel permissions still apply. The bot cannot manage roles above its highest role.
- For safety, only administrators can change `/setup`; staff commands use Discord's Manage Roles, Manage Messages, and moderation permissions.

## Limitations to understand before production use
- This starter version does not include a web dashboard, ticket transcript export, or automatic ticket archiving. Closed tickets are deleted after 10 seconds.
- The configured suspension restoration list is an allowlist: it restricts which of the roles removed at suspension time can be returned.
- A case void is recorded permanently in the database; it is not deleted from history.
