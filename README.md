# Bootcamp bot

Runs 21-day bootcamp groups in one Discord server. Each group has a role, private text and voice channels, and an invite link.

## 1. Create the bot in Discord

1. Open https://discord.com/developers/applications and create an application.
2. On **Bot**, reset and copy the token, and turn on **Server Members Intent**.
3. Copy the **Application ID** from **General Information**, put it in this link, and open the link to add the bot to your server:

   `https://discord.com/oauth2/authorize?client_id=APPLICATION_ID&scope=bot+applications.commands&permissions=268684305`

4. In Discord, turn on **Settings > Advanced > Developer Mode**. You can then right-click the server, a channel or a role to copy its ID.
5. Create a private staff channel and a staff role. Give the bot access to the staff channel.

## 2. Fill in the settings

Copy `.env.example` to `.env` and fill it in.

| Setting | Value |
| --- | --- |
| `DISCORD_TOKEN` | Bot token. Anyone who has it controls the bot. |
| `GUILD_ID` | Server ID |
| `STAFF_CHANNEL_ID` | Channel for problem alerts |
| `STAFF_ROLE_ID` | Role that can see every group channel |
| `TIMEZONE` | For example `Europe/London` |
| `DAILY_POST_TIME` | 24-hour time, for example `10:00` |

## 3. Add the content

| File | Use |
| --- | --- |
| `content/documents/` | PDFs and other files sent to each new creator, in name order, up to 10 MB each |
| `content/welcome.md` | Private welcome message |
| `content/daily-reminder.md` | Message posted to each group every day for 21 days. `{day}` becomes the day number. |

Edits apply without a restart.

## 4. Run it

Install Node.js 22.18 or newer from https://nodejs.org, open a terminal in this folder, and run:

```
npm install
npm start
```

Keep the window open and the computer awake. After downtime the bot sends missed documents and continues from the current day's reminder.

Run only one copy at a time. When moving to another computer, stop the bot and move the `data` folder with it.

## Commands

They are visible to members with **Manage Server**.

| Command | Use |
| --- | --- |
| `/group create` | Create a group with text and voice channels, and get its invite link |
| `/group list` | Show progress, deliveries and invite links |
| `/group start-date` | Move the start date before day 1 |
| `/group delete` | Permanently delete a group with its channels, messages and role |
| `/meeting create` | Announce a meeting, with reminders 24 hours and 15 minutes before |
| `/meeting cancel` | Cancel a meeting and tell the group |
| `/reminder send` | Post a reminder to a group now |
| `/reminder schedule` | Post a reminder once, at a set time |
| `/reminder list` | Show scheduled reminders and paused groups |
| `/reminder cancel` | Cancel a scheduled reminder |
| `/reminder pause` | Stop a group's daily reminder |
| `/reminder resume` | Restart a group's daily reminder |
| `/documents resend` | Send the documents again |

To add someone already in the server, give them the group's role. The bot sends the documents automatically.

## Send it to another computer

```
zip -r bootcamp-bot.zip . -x "node_modules/*" "data/*" ".env" "*.zip"
```

Share the token separately and privately.
