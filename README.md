# Discord bot

A lightweight Discord music bot built with **TypeScript**, **Node.js**, **`discord.js`**, **`@discordjs/voice`**, and **`yt-dlp`**.

It streams YouTube audio directly as WebM/Opus via `yt-dlp` (`StreamType.WebmOpus`), so it requires no FFmpeg transcoding for standard YouTube audio tracks and supports Discord's end-to-end encrypted voice (DAVE).

## Features

- Slash commands: `/ping`, `/play`, `/skip`, `/stop`
- Supports both **YouTube URLs** and **search queries**
- Per-server playback queue with automatic track advancement
- Clean voice disconnect and `yt-dlp` process cleanup when stopping or skipping
- Credentials stored via `.env` using `dotenv`

## Prerequisites

- **Node.js** `v24.17.0` or newer (required by `discord.js` v14)
- **yt-dlp** installed and available in your `PATH`
  - Windows (winget):
    ```powershell
    winget install yt-dlp.yt-dlp
    ```
  - Keep it up to date if YouTube changes break playback:
    ```powershell
    yt-dlp -U
    ```
- **Deno** (optional/recommended) — used automatically by `yt-dlp` to solve YouTube JS challenges

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Create a Discord bot application

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and create an application.
2. Open the **Bot** tab:
   - Reset and copy the **Bot Token**.
   - Under **Privileged Gateway Intents**, enable **Message Content Intent** (and click **Save Changes**).
3. Open **General Information** and copy the **Application ID** (Client ID).
4. Open **OAuth2 → URL Generator** *(works for private bots too, as the owner)*:
   - **Scopes:** `bot`, `applications.commands`
   - **Bot Permissions:** `Send Messages`, `Connect`, `Speak`, `Use Slash Commands`
   - Open the generated URL and invite the bot to your server.

### 3. Configure `.env`

Create a `.env` file in the project root:

```env
DISCORD_TOKEN=your_bot_token_here
CLIENT_ID=your_application_id_here
GUILD_ID=your_test_server_id_here
```

> `GUILD_ID` is only needed if you register commands to a single server in `src/deploy-commands.ts` for instant updates during development. Make sure `.env` is listed in `.gitignore`.

### 4. Register slash commands

Run this once initially and whenever you add or edit commands:

```bash
npm run deploy-commands
```

*(If commands don't appear immediately in Discord, press `Ctrl + R` / `Cmd + R` to reload.)*

### 5. Run the bot

**Development (auto-restarts on file changes):**

```bash
npm run dev
```

**Production:**

```bash
npm run build
npm start
```

## Commands

| Command | Description |
| --- | --- |
| `/ping` | Replies with `Pong!` |
| `/play <query>` | Plays a YouTube URL or search query in your voice channel (or adds it to the queue) |
| `/skip` | Skips the current track and plays the next queued song (or leaves if empty) |
| `/stop` | Stops playback, clears the queue, and disconnects from voice |

> `/skip` and `/stop` require you to be in the same voice channel as the bot.

## Project Structure

```text
├── src/
│   ├── deploy-commands.ts   # Registers slash commands with Discord
│   └── index.ts             # Bot entry point, voice queue, and command handlers
├── .env                     # Bot credentials (never commit)
├── .gitignore
├── package.json
└── tsconfig.json
```

## Troubleshooting

- **`Error: Used disallowed intents`:** Make sure **Message Content Intent** is toggled ON under **Bot → Privileged Gateway Intents** in the Developer Portal and saved (or remove `MessageContent` from `intents` in `src/index.ts` if you only use slash commands).
- **Commands not showing up:** Confirm you ran `npm run deploy-commands`, invited the bot with the `applications.commands` scope, and reloaded Discord.
- **YouTube track fails to play:** Run `yt-dlp -U` to update `yt-dlp`, or test the URL directly with `yt-dlp -f "bestaudio[ext=webm][acodec=opus]" -o - "<url>"`.