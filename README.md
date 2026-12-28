# Discord Bot

A lightweight Discord bot built with **TypeScript**, **Node.js**, **`discord.js`**, **`@discordjs/voice`**, **`yt-dlp`**, and the **GIPHY API**.

It streams YouTube audio as WebM/Opus via `yt-dlp` with Discord end-to-end encrypted voice (DAVE), includes a **Components V2** interactive music player menu with playlists, pause/resume, loop, history, a live-updating progress bar, song metadata, requester tracking, and a spinning custom icon, supports persistent per-server settings (volume, idle timeout, DJ-only mode), and organizes slash commands by category.

## Features

- Modular command structure grouped by category (`audio`, `misc`)
- Shared command registry used by both the bot and the deploy script
- Slash commands: `/ping`, `/gif`, `/play`, `/playlist`, `/pause`, `/resume`, `/previous`, `/skip`, `/jump`, `/stop`, `/loop`, `/shuffle`, `/remove`, `/clear`, `/volume`, `/timeout`, `/dj`, `/menu`
- **Interactive Components V2 music player menu** (sent automatically whenever a song starts or advances, available anytime via `/menu`, and **deletes the previous menu message** so chat stays clean):
  - **Rich track details** fetched from `yt-dlp` (**artist/channel**, **duration**, and **thumbnail** artwork)
  - **Requester tracking** showing who queued each song in the player menu, queue view, and plain-text fallback
  - **Live progress bar** that automatically updates the latest active menu every 10 seconds using `@discordjs/voice` playback duration (freezes when paused and stops when idle, stopped, or deleted)
  - **Prev / Now / Next timeline** below the buttons displaying the previous, current (or paused), and next track with artists and durations
  - **Row 1 (playback controls):**
    - **Previous** — replays the previous song from history (last 10 tracks; works even during the idle window)
    - **Pause / Resume** — toggles playback and freezes/resumes the progress bar (turns the card accent yellow while paused)
    - **Skip** — skips the current track (bypasses `Track` loop cleanly)
    - **Stop** — stops playback, clears the queue, and disconnects
    - **Loop** — cycles repeat mode (`Off` → `Track` → `Queue`)
  - **Row 2 (add & queue):**
    - **Play** — opens a modal to search or paste a single YouTube URL
    - **Playlist** — opens a modal to queue up to **50 songs** from a playlist URL
    - **Volume** — opens a modal pre-filled with the saved volume (`0–200%`)
    - **Queue** — displays the current track, requesters, loop mode, and upcoming playlist ephemerally
- **Playlist support** (`/playlist <url> [shuffle]` and the **Playlist** button):
  - Fast extraction via `yt-dlp --flat-playlist -J` (up to **50 tracks** per playlist)
  - Automatically skips deleted/private/unavailable entries and reports how many were skipped
  - Rejects endless YouTube Mix/Radio URLs (`list=RD...`) and non-playlist links with clear messages
  - Refreshes any missing track metadata (`artist`, `duration`, `thumbnail`) right before playback
- **Queue management:** `/jump <position>`, `/shuffle`, `/remove <position>`, and `/clear` (all keep the active menu card in sync)
- **Custom spinning title icon** generated from `assets/icon.png` and uploaded as an animated Application Emoji
- YouTube playback from both **URLs** and **search queries**
- Per-server song queue with automatic track advancement
- **Configurable idle & empty-channel timeouts** (`/timeout [minutes]`): stays connected in voice for `1–60` minutes (default `1`) after the queue ends or when everyone leaves the voice channel (canceled automatically if another song plays or someone rejoins)
- **Per-server DJ-only mode** (`/dj`): restricts playback controls to a chosen role while keeping song requests open to everyone
- **Persistent per-server settings** saved in `data/settings.json` (volume, idle timeout, DJ role) and validated with `zod`
- **Stream-error notifications**: notifies the text channel if a track fails to stream via `yt-dlp` before advancing
- **Graceful shutdown** (`SIGINT` / `SIGTERM`): cleans up voice connections, timers, and running `yt-dlp` processes on exit
- Random GIF search powered by **GIPHY** (with a 10-second request timeout)
- Native Opus audio transcoding via `@discordjs/opus` for low CPU usage
- Unified environment validation (`src/env.ts` with `zod`) and structured logging (`src/logger.ts` with `pino`)
- Credentials and API keys stored via `.env` using `dotenv`

## Prerequisites

- **Node.js** `v22.12.0` or newer (required by `@discordjs/voice`; Node.js 24 LTS or 26 LTS recommended)
- **yt-dlp** installed and available in your `PATH`
  - Windows (winget):

    ```powershell
    winget install yt-dlp.yt-dlp
    ```

  - macOS (Homebrew):

    ```bash
    brew install yt-dlp
    ```

  - Linux (pipx):

    ```bash
    pipx install yt-dlp
    ```

  - Keep it up to date if YouTube changes break playback:

    ```bash
    yt-dlp -U
    ```

- **Deno** (optional/recommended) — used automatically by `yt-dlp` to solve YouTube JS challenges
- A free **GIPHY API key** from [developers.giphy.com](https://developers.giphy.com/) (for `/gif`)

## Setup

### 1. Install dependencies

```bash
npm install
```

_(Key runtime packages: `discord.js`, `@discordjs/voice`, `@discordjs/opus`, `@snazzah/davey`, `dotenv`, `ffmpeg-static`, `zod`, `pino`.)_

### 2. Create a Discord bot application

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and create an application.
2. Open the **Bot** tab:
   - Reset and copy the **Bot Token**.
   - _(Optional)_ Under **Privileged Gateway Intents**, enable **Message Content Intent** (and click **Save Changes**) **only if** your bot reads plain chat messages. Slash commands and menu buttons do not require it.
3. Open **General Information** and copy the **Application ID** (Client ID).
4. Open **OAuth2 → URL Generator** _(works for private bots too, as the owner)_:
   - **Scopes:** `bot`, `applications.commands`
   - **Bot Permissions:** `Send Messages`, `Embed Links`, `Connect`, `Speak`, `Use Slash Commands`
   - Open the generated URL and invite the bot to your server.

### 3. Configure `.env`

Create a `.env` file in the project root (or copy `.env.example` if you keep one in the repo):

```env
DISCORD_TOKEN=your_bot_token_here
CLIENT_ID=your_application_id_here
GUILD_ID=your_test_server_id_here
GIPHY_API_KEY=your_giphy_api_key_here
NODE_ENV=development
LOG_LEVEL=info
```

- `GUILD_ID` is optional: if set, `npm run deploy-commands` registers commands to that server for instant updates; if omitted, it registers them globally.
- `GIPHY_API_KEY` is required for `/gif` to return results (if optional in `src/env.ts`, `/gif` replies ephemerally when it is unset).
- `NODE_ENV` is optional (defaults to `development`; accepts `development`, `production`, `test`).
- `LOG_LEVEL` is optional (defaults to `info`; accepts `fatal`, `error`, `warn`, `info`, `debug`, `trace`).

> Make sure `.env` and `data/` are listed in `.gitignore`.

### 4. Custom spinning menu icon (optional)

If you want a custom spinning icon next to the **"Music Player"** title:

1. Place a **`128×128` PNG** image at **`assets/icon.png`** (a transparent background looks best).
2. On startup, the bot automatically converts it into a seamless looping transparent GIF (`data/music-spin.gif`) using `ffmpeg-static` and uploads it as a Discord Application Emoji named `music_spin` (must be under Discord's 256 KB emoji limit).
3. Subsequent restarts reuse the uploaded emoji automatically.

> **Changing the icon later:** replace `assets/icon.png`, delete the `music_spin` emoji in **Developer Portal → Your App → Emojis**, delete `data/music-spin.gif`, and restart the bot.

### 5. Install Git hooks (optional)

If using [Lefthook](https://lefthook.dev/) (`lefthook.yml`), register the pre-commit hook once after cloning:

```bash
npx lefthook install
```

### 6. Register slash commands

Run this once initially and whenever you add or edit commands:

```bash
npm run deploy-commands
```

_(If commands don't appear immediately in Discord, press `Ctrl + R` / `Cmd + R` to reload.)_

### 7. Run the bot

**Development (auto-restarts on file changes):**

```bash
npm run dev
```

**Production:**

```bash
npm run build
npm start
```

_(Set `NODE_ENV=production` when running `npm start` so Pino skips `pino-pretty` and writes fast JSON logs.)_

### 8. Code quality & checks

The project uses **TypeScript 7**, **Biome** (formatting & linting), **Knip** (unused files/exports/dependencies), and **Lefthook** (pre-commit hooks):

```bash
npm run check      # verify formatting & lint rules (Biome)
npm run check:fix  # auto-format & apply safe fixes (Biome)
npm run knip       # find unused files, exports, and dependencies
npm run build      # type-check & compile with TypeScript
```

## Commands

| Command                     | Category | Description                                                                                 |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------- |
| `/ping`                     | Misc     | Replies with `Pong!`                                                                        |
| `/gif <query>`              | Misc     | Sends a random GIF from GIPHY matching your search term                                     |
| `/play <query>`             | Audio    | Plays a YouTube URL or search query in your voice channel (or adds it to the queue)         |
| `/playlist <url> [shuffle]` | Audio    | Queues up to 50 songs from a playlist URL, with an optional shuffle toggle                  |
| `/pause`                    | Audio    | Pauses the current song                                                                     |
| `/resume`                   | Audio    | Resumes paused playback                                                                     |
| `/previous`                 | Audio    | Plays the previous song from history (last 10 tracks)                                       |
| `/skip`                     | Audio    | Skips the current song (bypasses `Track` loop; starts the idle timer if nothing remains)    |
| `/jump <position>`          | Audio    | Skips straight to a specific song in the queue (starting at `1`)                            |
| `/stop`                     | Audio    | Stops playback, clears the queue, and disconnects from voice immediately                    |
| `/loop <mode>`              | Audio    | Sets repeat mode: `Off`, `Track`, or `Queue`                                                |
| `/shuffle`                  | Audio    | Shuffles the upcoming songs in the queue                                                    |
| `/remove <position>`        | Audio    | Removes a song from the queue by its position number (from the Queue list, starting at `1`) |
| `/clear`                    | Audio    | Clears all upcoming songs without stopping the current song                                 |
| `/volume [level]`           | Audio    | Shows or sets playback volume (`0–200%`), saved per server across restarts                  |
| `/timeout [minutes]`        | Audio    | _(Manage Server)_ Shows or sets the idle/empty-channel disconnect timer (`1–60` minutes)    |
| `/dj set <role>`            | Audio    | _(Manage Server)_ Restricts playback controls to members with the given DJ role             |
| `/dj off`                   | Audio    | _(Manage Server)_ Disables DJ-only mode so anyone in voice can control playback             |
| `/dj status`                | Audio    | _(Manage Server)_ Shows whether DJ-only mode is enabled and which role is set               |
| `/menu`                     | Audio    | Opens the interactive music player menu (replaces the previous active menu message)         |

> Playback, loop, and queue commands (`/pause`, `/resume`, `/previous`, `/skip`, `/jump`, `/stop`, `/loop`, `/shuffle`, `/remove`, `/clear`, and `/volume` while audio is playing) require you to be in the same voice channel as the bot. The same rule applies to the corresponding menu buttons.
>
> Only the **latest active menu message** per server updates its progress bar automatically to stay safely within Discord's rate limits.

## DJ-Only Mode (`/dj`) & `data/settings.json`

By default, DJ-only mode is **disabled**, so anyone in the voice channel can control playback.

### Using `/dj`

All `/dj` subcommands require the **`Manage Server`** permission:

- **Enable:** `/dj set role:@DJ` — restricts playback controls to the selected role.
- **Check:** `/dj status` — displays the currently configured DJ role (or confirms it is disabled).
- **Disable:** `/dj off` — lets anyone in the voice channel control playback again.

### Who can bypass DJ-only mode

Even when DJ-only mode is enabled, these users keep full control so nobody gets stuck:

1. Members with the configured **DJ role**
2. Members with **`Manage Server`** or **`Administrator`** permission
3. Anyone listening **alone** with the bot in the voice channel (1 human listener)

### Restricted vs. open actions

- **Restricted (DJ / Admin / solo listener):** `/pause`, `/resume`, `/previous`, `/skip`, `/jump`, `/stop`, `/loop`, `/shuffle`, `/remove`, `/clear`, setting `/volume <level>`, and the matching menu buttons (`Previous`, `Pause/Resume`, `Skip`, `Stop`, `Loop`, `Volume`)
- **Open to everyone:** `/play`, `/playlist`, viewing `/volume`, `/menu`, and the `Play`, `Playlist`, `Queue` buttons

### How it's stored in `data/settings.json`

All per-server settings live in `data/settings.json` (auto-created at runtime and gitignored), keyed by Discord **server (guild) ID**:

```json
{
	"123456789012345678": {
		"volume": 100,
		"idleTimeoutMinutes": 5,
		"djRoleId": "987654321098765432"
	},
	"234567890123456789": {
		"volume": 75,
		"idleTimeoutMinutes": 1,
		"djRoleId": null
	}
}
```

- **`volume`** (`0–200`, default `100`): saved playback volume percentage.
- **`idleTimeoutMinutes`** (`1–60`, default `1`): minutes to wait before disconnecting when the queue finishes or the voice channel becomes empty.
- **`djRoleId`** (`string | null`, default `null`): Discord role ID for DJ-only mode, or `null` when disabled.
- **Backwards compatible:** Older `settings.json` entries containing only `{ "volume": 80 }` load cleanly and automatically fill in the default values via Zod.
- **Editing manually:** Enable **Developer Mode** in Discord (`Settings → Advanced`), right-click the role → **Copy Role ID**, paste it as `djRoleId`, and **restart the bot** (settings are loaded into memory on startup).

## Adding New Commands

1. Add the command to an existing category file (e.g., `src/commands/audio.ts` or `src/commands/misc.ts`) and include it in that file's exported `Command[]` array.
   - For a new category, create `src/commands/<category>.ts` exporting `<category>Commands: Command[]` and spread it into `src/commands/index.ts`.
2. Run `npm run deploy-commands`.

> **ESM note:** Because `package.json` uses `"type": "module"`, always use `.js` extensions on relative TypeScript imports (e.g., `import { miscCommands } from './misc.js'`).

## Project Structure

```text
discord-bot/
├── assets/
│   └── icon.png             # Custom 128×128 PNG used for the spinning player icon
├── data/                    # Auto-created at runtime (gitignored)
│   ├── music-spin.gif       # Generated spinning GIF uploaded as an Application Emoji
│   └── settings.json        # Saved per-server settings (volume, idleTimeoutMinutes, djRoleId)
├── src/
│   ├── commands/
│   │   ├── index.ts         # Combines and exports all command categories
│   │   ├── audio.ts         # /play, /playlist, /pause, /resume, /previous, /skip, /jump, /stop, /loop, /shuffle, /remove, /clear, /volume, /timeout, /dj, /menu
│   │   └── misc.ts          # /ping, /gif (GIPHY)
│   ├── music/
│   │   ├── icon.ts          # Generates and uploads the spinning Application Emoji
│   │   ├── menu.ts          # Components V2 player card, Prev/Now/Next timeline, queue embed, DJ checks, and button/modal handlers
│   │   ├── player.ts        # Voice connection, queue, history, playlists, pause/loop/jump, DJ check, metadata/streaming, error notices, progress timer, idle & empty-channel timeouts, shutdown
│   │   └── settings.ts      # Persists and Zod-validates per-server settings in data/settings.json
│   ├── env.ts               # Zod validation for environment variables
│   ├── logger.ts            # Pino structured logger helper
│   ├── types.ts             # Shared Command interface
│   ├── deploy-commands.ts   # Registers slash commands from commands/index.ts
│   └── index.ts             # Bot entry point, voice state listener, interaction router, graceful shutdown
├── .env                     # Bot credentials & API keys (gitignored)
├── .env.example             # Optional template of required environment variables
├── .gitignore
├── biome.json               # Biome formatting & linting config
├── knip.json                # Knip unused code/dependency config
├── lefthook.yml             # Lefthook pre-commit hook config
├── package.json
├── README.md
└── tsconfig.json
```

## Troubleshooting

- **`Error: Used disallowed intents`:** Make sure **Message Content Intent** is toggled ON under **Bot → Privileged Gateway Intents** in the Developer Portal and saved (or remove `MessageContent` from `intents` in `src/index.ts` if you only use slash commands).
- **Commands not showing up:** Confirm you ran `npm run deploy-commands`, invited the bot with the `applications.commands` scope, and reloaded Discord.
- **Old menu buttons fail after updating to Components V2:** Run a fresh `/menu` command—older embed messages can't seamlessly convert in place.
- **YouTube track or playlist fails to play:** Run `yt-dlp -U` to update `yt-dlp`, or test the URL directly with `yt-dlp -f "bestaudio[ext=webm][acodec=opus]" -o - "<url>"`.
- **Playlist link rejected:** `/playlist` only accepts regular playlist URLs (not single-video links or endless YouTube Mix/Radio links containing `list=RD...`). Use `/play` for single songs.
- **Progress bar stops updating:** Updates pause automatically while playback is paused, only track the latest active menu message (running `/menu` replaces the previous menu), and stop if that message is deleted.
- **Bot leaves voice unexpectedly:** The bot disconnects automatically after the server's configured `/timeout` (default `1 minute`) when the queue finishes **or** when all human listeners leave the voice channel.
- **DJ-only mode blocks someone unexpectedly:** Check `/dj status` to confirm the role set. Remember `Manage Server` / `Administrator` members and solo listeners (alone with the bot) bypass it automatically. If you edited `data/settings.json` by hand, restart the bot to reload it.
- **Volume change fails or produces no sound:** Confirm `@discordjs/opus` and `ffmpeg-static` are installed (`npm install @discordjs/opus ffmpeg-static`). If prebuilt binaries aren't available for your platform/Node version, fall back to `opusscript`.
- **Knip warnings or schema trust error:** Keep `@discordjs/opus` and `@snazzah/davey` under `ignoreDependencies` (`@discordjs/voice` loads them dynamically) and `"yt-dlp"` under `ignoreBinaries` (system CLI tool). Use `"$schema": "./node_modules/knip/schema.json"` in `knip.json` to avoid VS Code untrusted-domain warnings.
- **`npm audit` reports `tar` vulnerabilities:** These come from the install-time chain `@discordjs/voice → prism-media → @discordjs/opus → @discordjs/node-pre-gyp → tar`, which only runs during `npm install` to unpack prebuilt binaries—never at runtime. They are safe to ignore until upstream updates; **do not** run `npm audit fix --force`.
- **Spinning icon not appearing:** Check the logger output in your terminal on startup. Ensure `assets/icon.png` is a valid **128×128** PNG (not in `src/assets/` and not named `icon.png.png`). If `data/music-spin.gif` exceeds 256 KB, try a simpler PNG. If a broken GIF was created earlier, delete `data/music-spin.gif` and any broken `music_spin` emoji in the Developer Portal, then restart.
- **`/gif` says key missing or fails:** Confirm `GIPHY_API_KEY` is set in `.env` and that you haven't hit GIPHY's free beta rate limit (100 req/hr).

## Attribution

GIF results are provided by [GIPHY](https://giphy.com/). If you publish this bot publicly, include GIPHY attribution as required by their API terms.
