import { type ChildProcess, spawn } from "node:child_process";
import {
	type AudioPlayer,
	AudioPlayerStatus,
	type AudioResource,
	createAudioPlayer,
	createAudioResource,
	entersState,
	joinVoiceChannel,
	StreamType,
	type VoiceConnection,
	VoiceConnectionStatus,
} from "@discordjs/voice";
import {
	type GuildMember,
	type Message,
	type MessageCreateOptions,
	type MessageEditOptions,
	PermissionFlagsBits,
	type SendableChannels,
	type VoiceBasedChannel,
	type VoiceState,
} from "discord.js";
import ffmpegStatic from "ffmpeg-static";
import { logger } from "../logger.js";
import {
	getGuildDjRoleId,
	getGuildIdleTimeoutMinutes,
	getGuildVolume,
	setGuildVolume,
} from "./settings.js";

const PROGRESS_UPDATE_MS = 10_000; // 10 seconds (safe for Discord rate limits)
const PAUSE_COOLDOWN_MS = 2_000; // 2 seconds between pause/resume toggles
const MAX_HISTORY = 10;
const MAX_STDERR_CHARS = 1_500;
const MAX_THUMBNAIL_BYTES = 5_000_000;
const COLOR_EXTRACT_TIMEOUT_MS = 4_000;
export const MAX_PLAYLIST_TRACKS = 50;

type PlayerMenuPayload = MessageCreateOptions & MessageEditOptions;
type PauseResult =
	| { status: "ok"; paused: boolean }
	| { status: "cooldown"; retryAfterMs: number }
	| { status: "inactive" };
export type LoopMode = "off" | "track" | "queue";

export class UserFacingError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "UserFacingError";
	}
}

export interface Track {
	title: string;
	url: string;
	artist: string;
	duration: number | null; // seconds
	thumbnail: string | null;
	accentColor?: number | null;
	requestedBy: string;
}

interface PlaylistEnqueueResult {
	playlistTitle: string;
	added: number;
	skipped: number;
	startedNow: boolean;
}

interface GuildMusicState {
	connection: VoiceConnection;
	audioPlayer: AudioPlayer;
	queue: Track[];
	history: Track[];
	currentTrack: Track | null;
	textChannel: SendableChannels | null;
	menuMessage: Message | null;
	currentProcess: ChildProcess | null;
	currentResource: AudioResource | null;
	idleTimeout: ReturnType<typeof setTimeout> | null;
	emptyChannelTimeout: ReturnType<typeof setTimeout> | null;
	progressInterval: ReturnType<typeof setInterval> | null;
	loopMode: LoopMode;
	skipRequested: boolean;
	goingPrevious: boolean;
	paused: boolean;
	playing: boolean;
	lastPauseToggleAt: number;
}

const musicStates = new Map<string, GuildMusicState>();
let trackStartMenuBuilder: ((guildId: string) => PlayerMenuPayload) | null =
	null;

export function setTrackStartMenuBuilder(
	builder: (guildId: string) => PlayerMenuPayload,
): void {
	trackStartMenuBuilder = builder;
}

function getIdleTimeoutMs(guildId: string): number {
	return getGuildIdleTimeoutMinutes(guildId) * 60_000;
}

function clearIdleTimeout(state: GuildMusicState) {
	if (state.idleTimeout) {
		clearTimeout(state.idleTimeout);
		state.idleTimeout = null;
	}
}

function clearEmptyChannelTimeout(state: GuildMusicState) {
	if (state.emptyChannelTimeout) {
		clearTimeout(state.emptyChannelTimeout);
		state.emptyChannelTimeout = null;
	}
}

function clearProgressInterval(state: GuildMusicState) {
	if (state.progressInterval) {
		clearInterval(state.progressInterval);
		state.progressInterval = null;
	}
}

function updateMenuMessage(guildId: string, state: GuildMusicState) {
	if (!state.menuMessage || !trackStartMenuBuilder) return;

	state.menuMessage.edit(trackStartMenuBuilder(guildId)).catch(() => {
		// Message was deleted or can't be edited anymore — stop updating it.
		state.menuMessage = null;
		clearProgressInterval(state);
	});
}

function startProgressInterval(guildId: string, state: GuildMusicState) {
	clearProgressInterval(state);

	if (
		!state.menuMessage ||
		!state.playing ||
		state.paused ||
		!trackStartMenuBuilder
	) {
		return;
	}

	state.progressInterval = setInterval(() => {
		if (musicStates.get(guildId) !== state || !state.playing || state.paused) {
			clearProgressInterval(state);
			return;
		}
		updateMenuMessage(guildId, state);
	}, PROGRESS_UPDATE_MS);
}

export function setActiveMenuMessage(guildId: string, message: Message): void {
	const state = musicStates.get(guildId);
	if (!state) return;

	const previousMessage = state.menuMessage;
	state.menuMessage = message;

	if (previousMessage && previousMessage.id !== message.id) {
		previousMessage.delete().catch(() => {});
	}

	startProgressInterval(guildId, state);
}

function killCurrentProcess(state: GuildMusicState) {
	const proc = state.currentProcess;
	state.currentProcess = null;
	if (proc && proc.exitCode === null) {
		proc.kill();
	}
}

function destroyMusicState(guildId: string) {
	const state = musicStates.get(guildId);
	if (!state) return;

	musicStates.delete(guildId);
	clearIdleTimeout(state);
	clearEmptyChannelTimeout(state);
	clearProgressInterval(state);
	state.queue.length = 0;
	state.history.length = 0;
	state.currentTrack = null;
	state.currentResource = null;
	state.menuMessage = null;
	state.paused = false;
	killCurrentProcess(state);
	state.audioPlayer.stop(true);
	if (state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
		state.connection.destroy();
	}
}

function pushHistory(state: GuildMusicState, track: Track) {
	state.history.push(track);
	if (state.history.length > MAX_HISTORY) {
		state.history.shift();
	}
}

function isHttpUrl(value: string | null | undefined): value is string {
	return Boolean(value && /^https?:\/\//i.test(value));
}

function isMixPlaylistUrl(url: string): boolean {
	try {
		const parsed = new URL(url);
		const list = parsed.searchParams.get("list");
		return Boolean(list && /^RD/i.test(list));
	} catch {
		return false;
	}
}

function shuffleTracks<T>(items: T[]): T[] {
	const result = [...items];
	for (let i = result.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		const current = result[i];
		const swap = result[j];
		if (current !== undefined && swap !== undefined) {
			result[i] = swap;
			result[j] = current;
		}
	}
	return result;
}

function normalizeEntryUrl(entry: {
	url?: string | null;
	webpage_url?: string | null;
	id?: string | null;
}): string | null {
	if (isHttpUrl(entry.webpage_url)) return entry.webpage_url;
	if (isHttpUrl(entry.url)) return entry.url;
	if (entry.id && /^[A-Za-z0-9_-]{11}$/.test(entry.id)) {
		return `https://www.youtube.com/watch?v=${entry.id}`;
	}
	return null;
}

function pickThumbnail(entry: {
	thumbnail?: string | null;
	thumbnails?: Array<{ url?: string | null }> | null;
}): string | null {
	if (isHttpUrl(entry.thumbnail)) return entry.thumbnail;
	if (Array.isArray(entry.thumbnails)) {
		for (let i = entry.thumbnails.length - 1; i >= 0; i--) {
			const candidate = entry.thumbnails[i]?.url;
			if (isHttpUrl(candidate)) return candidate;
		}
	}
	return null;
}

async function extractAccentColor(
	thumbnailUrl: string,
): Promise<number | null> {
	if (!ffmpegStatic) return null;

	try {
		const response = await fetch(thumbnailUrl, {
			signal: AbortSignal.timeout(COLOR_EXTRACT_TIMEOUT_MS),
		});
		if (!response.ok) return null;

		const buffer = Buffer.from(await response.arrayBuffer());
		if (buffer.length === 0 || buffer.length > MAX_THUMBNAIL_BYTES) return null;

		const rgb = await new Promise<Buffer | null>((resolve) => {
			const proc = spawn(
				ffmpegStatic as string,
				[
					"-loglevel",
					"error",
					"-i",
					"pipe:0",
					"-vf",
					"scale=64:64,crop=48:36,scale=1:1",
					"-frames:v",
					"1",
					"-f",
					"rawvideo",
					"-pix_fmt",
					"rgb24",
					"pipe:1",
				],
				{ stdio: ["pipe", "pipe", "ignore"] },
			);

			const timer = setTimeout(() => proc.kill(), COLOR_EXTRACT_TIMEOUT_MS);
			const chunks: Buffer[] = [];

			proc.stdout.on("data", (chunk: Buffer) => {
				chunks.push(chunk);
			});
			proc.stdin.on("error", () => {});
			proc.on("error", () => {
				clearTimeout(timer);
				resolve(null);
			});
			proc.on("close", (code) => {
				clearTimeout(timer);
				if (code !== 0) {
					resolve(null);
					return;
				}
				const combined = Buffer.concat(chunks);
				resolve(combined.length >= 3 ? combined : null);
			});

			proc.stdin.end(buffer);
		});

		if (!rgb) return null;

		let r = rgb[0] ?? 0;
		let g = rgb[1] ?? 0;
		let b = rgb[2] ?? 0;

		const max = Math.max(r, g, b);
		if (max === 0) return null;

		// Lift very dark covers slightly so the accent bar stands out on dark mode.
		if (max < 90) {
			const factor = 90 / max;
			r = Math.min(255, Math.round(r * factor));
			g = Math.min(255, Math.round(g * factor));
			b = Math.min(255, Math.round(b * factor));
		}

		return (r << 16) | (g << 8) | b;
	} catch {
		return null;
	}
}

function countHumansInVoice(guild: VoiceState["guild"], channelId: string) {
	const channel = guild.channels.cache.get(channelId);
	if (!channel?.isVoiceBased()) return 0;
	return channel.members.filter((member) => !member.user.bot).size;
}

export function hasDjPermission(member: GuildMember, guildId: string): boolean {
	const djRoleId = getGuildDjRoleId(guildId);
	if (!djRoleId) return true;

	if (
		member.permissions.has(PermissionFlagsBits.ManageGuild) ||
		member.permissions.has(PermissionFlagsBits.Administrator)
	) {
		return true;
	}

	if (member.roles.cache.has(djRoleId)) return true;

	// Don't lock out someone listening alone with the bot.
	const state = musicStates.get(guildId);
	const botChannelId = state?.connection.joinConfig.channelId;
	if (botChannelId && countHumansInVoice(member.guild, botChannelId) <= 1) {
		return true;
	}

	return false;
}

function notifyStreamFailure(
	guildId: string,
	state: GuildMusicState,
	track: Track,
) {
	const hasNext = state.queue.length > 0 || state.loopMode === "queue";
	const suffix = hasNext ? " — skipping to the next track." : ".";

	state.textChannel
		?.send(`Could not play **${track.title}**${suffix}`)
		.catch((err) => {
			logger.error({ err, guildId }, "Failed to send playback error notice");
		});
}

function resolveTrack(query: string): Promise<Omit<Track, "requestedBy">> {
	const target = isHttpUrl(query) ? query : `ytsearch1:${query}`;

	return new Promise((resolve, reject) => {
		const proc = spawn(
			"yt-dlp",
			[
				"--encoding",
				"utf-8",
				"--no-playlist",
				"--no-warnings",
				"--print",
				"%(.{title,webpage_url,artist,uploader,channel,duration,thumbnail})#j",
				target,
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);

		let stdout = "";
		let stderr = "";

		proc.stdout.on("data", (chunk) => {
			stdout += chunk.toString("utf8");
		});
		proc.stderr.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
		});
		proc.on("error", reject);
		proc.on("close", (code) => {
			if (code !== 0) {
				reject(new Error(stderr.trim() || `yt-dlp exited with code ${code}`));
				return;
			}

			try {
				const data = JSON.parse(stdout.trim()) as {
					title?: string;
					webpage_url?: string;
					artist?: string | null;
					uploader?: string | null;
					channel?: string | null;
					duration?: number | null;
					thumbnail?: string | null;
				};

				if (!data.title || !data.webpage_url) {
					reject(new Error("No track found for that query."));
					return;
				}

				resolve({
					title: data.title,
					url: data.webpage_url,
					artist:
						data.artist || data.uploader || data.channel || "Unknown artist",
					duration:
						typeof data.duration === "number" && data.duration > 0
							? Math.round(data.duration)
							: null,
					thumbnail: isHttpUrl(data.thumbnail) ? data.thumbnail : null,
				});
			} catch {
				reject(new Error("Failed to parse track metadata from yt-dlp."));
			}
		});
	});
}

function resolvePlaylist(
	url: string,
	maxTracks: number,
): Promise<{
	title: string;
	tracks: Array<Omit<Track, "requestedBy">>;
	skipped: number;
}> {
	if (!isHttpUrl(url)) {
		return Promise.reject(
			new UserFacingError(
				"Please provide a valid playlist URL starting with http:// or https://.",
			),
		);
	}

	if (isMixPlaylistUrl(url)) {
		return Promise.reject(
			new UserFacingError(
				"YouTube Mix/Radio links are endless playlists and aren't supported. Use a regular playlist URL instead.",
			),
		);
	}

	const limit = Math.max(1, Math.min(MAX_PLAYLIST_TRACKS, maxTracks));

	return new Promise((resolve, reject) => {
		const proc = spawn(
			"yt-dlp",
			[
				"--encoding",
				"utf-8",
				"--flat-playlist",
				"--playlist-end",
				String(limit),
				"--no-warnings",
				"-J",
				url,
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);

		let stdout = "";
		let stderr = "";

		proc.stdout.on("data", (chunk) => {
			stdout += chunk.toString("utf8");
		});
		proc.stderr.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
		});
		proc.on("error", reject);
		proc.on("close", (code) => {
			if (code !== 0) {
				reject(new Error(stderr.trim() || `yt-dlp exited with code ${code}`));
				return;
			}

			try {
				const data = JSON.parse(stdout.trim()) as {
					title?: string | null;
					entries?: Array<{
						id?: string | null;
						url?: string | null;
						webpage_url?: string | null;
						title?: string | null;
						artist?: string | null;
						uploader?: string | null;
						channel?: string | null;
						duration?: number | null;
						thumbnail?: string | null;
						thumbnails?: Array<{ url?: string | null }> | null;
					} | null>;
				};

				if (!Array.isArray(data.entries)) {
					reject(
						new UserFacingError(
							"That URL doesn't look like a playlist. Use /play for single songs.",
						),
					);
					return;
				}

				const tracks: Array<Omit<Track, "requestedBy">> = [];
				let skipped = 0;

				for (const entry of data.entries) {
					const title = entry?.title?.trim();
					const entryUrl = entry ? normalizeEntryUrl(entry) : null;

					if (
						!entry ||
						!title ||
						!entryUrl ||
						title === "[Deleted video]" ||
						title === "[Private video]"
					) {
						skipped++;
						continue;
					}

					tracks.push({
						title,
						url: entryUrl,
						artist:
							entry.artist ||
							entry.uploader ||
							entry.channel ||
							"Unknown artist",
						duration:
							typeof entry.duration === "number" && entry.duration > 0
								? Math.round(entry.duration)
								: null,
						thumbnail: pickThumbnail(entry),
					});
				}

				if (tracks.length === 0) {
					reject(
						new UserFacingError(
							"No playable tracks were found in that playlist.",
						),
					);
					return;
				}

				resolve({
					title: data.title?.trim() || "Playlist",
					tracks,
					skipped,
				});
			} catch {
				reject(new Error("Failed to parse playlist metadata from yt-dlp."));
			}
		});
	});
}

function getOrCreateMusicState(
	voiceChannel: VoiceBasedChannel,
	textChannel: SendableChannels | null,
): GuildMusicState {
	const guildId = voiceChannel.guild.id;
	let state = musicStates.get(guildId);

	if (!state) {
		const connection = joinVoiceChannel({
			channelId: voiceChannel.id,
			guildId,
			adapterCreator: voiceChannel.guild.voiceAdapterCreator,
		});

		const audioPlayer = createAudioPlayer();
		connection.subscribe(audioPlayer);

		state = {
			connection,
			audioPlayer,
			queue: [],
			history: [],
			currentTrack: null,
			textChannel,
			menuMessage: null,
			currentProcess: null,
			currentResource: null,
			idleTimeout: null,
			emptyChannelTimeout: null,
			progressInterval: null,
			loopMode: "off",
			skipRequested: false,
			goingPrevious: false,
			paused: false,
			playing: false,
			lastPauseToggleAt: 0,
		};

		musicStates.set(guildId, state);

		audioPlayer.on(AudioPlayerStatus.Idle, () => {
			void playNext(guildId);
		});

		audioPlayer.on("error", (err) => {
			logger.error({ err, guildId }, "Audio player error");
		});

		connection.on("error", (err) => {
			logger.error({ err, guildId }, "Voice connection error");
		});

		connection.on(VoiceConnectionStatus.Disconnected, async () => {
			try {
				await Promise.race([
					entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
					entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
				]);
			} catch {
				destroyMusicState(guildId);
			}
		});
	}

	if (textChannel) {
		state.textChannel = textChannel;
	}

	return state;
}

async function playNext(guildId: string) {
	const state = musicStates.get(guildId);
	if (!state) return;

	clearIdleTimeout(state);
	clearProgressInterval(state);
	killCurrentProcess(state);

	const finishedTrack = state.currentTrack;
	const wasSkipped = state.skipRequested;
	const wasPrevious = state.goingPrevious;
	state.skipRequested = false;
	state.goingPrevious = false;
	state.paused = false;

	let track: Track | undefined;

	if (finishedTrack && !wasPrevious) {
		if (state.loopMode === "track" && !wasSkipped) {
			track = finishedTrack;
		} else {
			pushHistory(state, finishedTrack);
			if (state.loopMode === "queue") {
				state.queue.push(finishedTrack);
			}
		}
	}

	if (!track) {
		track = state.queue.shift();
	}

	if (!track) {
		state.playing = false;
		state.currentTrack = null;
		state.currentResource = null;
		updateMenuMessage(guildId, state);
		state.idleTimeout = setTimeout(() => {
			if (musicStates.get(guildId) === state && !state.playing) {
				const oldMessage = state.menuMessage;
				destroyMusicState(guildId);
				if (oldMessage && trackStartMenuBuilder) {
					oldMessage.edit(trackStartMenuBuilder(guildId)).catch(() => {});
				}
			}
		}, getIdleTimeoutMs(guildId));
		return;
	}

	state.playing = true;
	state.currentTrack = track;

	// Flat-playlist entries occasionally omit artist, duration, or thumbnail.
	if (
		track.artist === "Unknown artist" ||
		!track.thumbnail ||
		track.duration === null
	) {
		const enriched = await resolveTrack(track.url).catch(() => null);
		if (musicStates.get(guildId) !== state || state.currentTrack !== track) {
			return;
		}
		if (enriched) {
			if (track.artist === "Unknown artist") track.artist = enriched.artist;
			if (!track.thumbnail) track.thumbnail = enriched.thumbnail;
			if (track.duration === null) track.duration = enriched.duration;
		}
	}

	// Sample the thumbnail once per track for the card's left accent color.
	if (track.thumbnail && track.accentColor === undefined) {
		track.accentColor = await extractAccentColor(track.thumbnail);
		if (musicStates.get(guildId) !== state || state.currentTrack !== track) {
			return;
		}
	}

	try {
		await entersState(state.connection, VoiceConnectionStatus.Ready, 15_000);
	} catch (error) {
		logger.error({ err: error, guildId }, "Voice failed to become ready");
		destroyMusicState(guildId);
		return;
	}

	if (musicStates.get(guildId) !== state) return;

	const ytdlp = spawn(
		"yt-dlp",
		[
			"-f",
			"bestaudio[ext=webm][acodec=opus]",
			"--no-playlist",
			"--no-warnings",
			"--no-progress",
			"-o",
			"-",
			track.url,
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);

	state.currentProcess = ytdlp;
	let stderr = "";

	ytdlp.stderr.on("data", (chunk) => {
		const text = chunk.toString("utf8").trim();
		if (!text) return;
		if (stderr.length < MAX_STDERR_CHARS) {
			stderr = `${stderr}\n${text}`.trim().slice(0, MAX_STDERR_CHARS);
		}
		logger.warn({ guildId }, `[yt-dlp] ${text}`);
	});
	ytdlp.on("error", (err) => {
		logger.error({ err, guildId }, "yt-dlp spawn error");
		if (
			state.currentProcess === ytdlp &&
			musicStates.get(guildId) === state &&
			state.currentTrack === track
		) {
			notifyStreamFailure(guildId, state, track);
		}
	});
	ytdlp.on("close", (code, signal) => {
		const unexpectedFailure =
			state.currentProcess === ytdlp &&
			!state.skipRequested &&
			!state.goingPrevious &&
			musicStates.get(guildId) === state &&
			state.currentTrack === track &&
			signal === null &&
			code !== 0 &&
			code !== null;

		if (state.currentProcess === ytdlp) {
			state.currentProcess = null;
		}

		if (unexpectedFailure) {
			logger.error(
				{ guildId, title: track.title, url: track.url, code, stderr },
				"yt-dlp exited unexpectedly while streaming track",
			);
			notifyStreamFailure(guildId, state, track);
		}
	});
	ytdlp.stdout.on("error", () => {});

	const resource = createAudioResource(ytdlp.stdout, {
		inputType: StreamType.WebmOpus,
		inlineVolume: true,
	});

	resource.volume?.setVolume(getGuildVolume(guildId) / 100);
	state.currentResource = resource;
	state.audioPlayer.play(resource);

	const menu = trackStartMenuBuilder?.(guildId);
	if (menu) {
		state.textChannel
			?.send(menu)
			.then((sent) => {
				if (
					musicStates.get(guildId) === state &&
					state.currentTrack === track
				) {
					setActiveMenuMessage(guildId, sent);
				}
			})
			.catch((err) => {
				logger.error({ err, guildId }, "Failed to send player menu");
			});
	} else {
		state.textChannel
			?.send(
				`Now playing: **${track.title}** (requested by **${track.requestedBy}**)`,
			)
			.catch((err) => {
				logger.error({ err, guildId }, "Failed to send now playing message");
			});
	}
}

export function handleVoiceStateUpdate(
	oldState: VoiceState,
	newState: VoiceState,
): void {
	const guild = oldState.guild;
	const guildId = guild.id;
	const state = musicStates.get(guildId);
	if (!state) return;

	const botChannelId = state.connection.joinConfig.channelId;
	if (!botChannelId) return;

	if (
		oldState.channelId !== botChannelId &&
		newState.channelId !== botChannelId
	) {
		return;
	}

	const humanCount = countHumansInVoice(guild, botChannelId);

	if (humanCount === 0) {
		if (!state.emptyChannelTimeout) {
			const timeoutMinutes = getGuildIdleTimeoutMinutes(guildId);
			logger.info(
				{ guildId, timeoutMinutes },
				"Voice channel empty — scheduling disconnect",
			);
			state.emptyChannelTimeout = setTimeout(() => {
				if (musicStates.get(guildId) !== state) return;
				if (countHumansInVoice(guild, botChannelId) > 0) {
					clearEmptyChannelTimeout(state);
					updateMenuMessage(guildId, state);
					return;
				}

				const oldMessage = state.menuMessage;
				destroyMusicState(guildId);
				if (oldMessage && trackStartMenuBuilder) {
					oldMessage.edit(trackStartMenuBuilder(guildId)).catch(() => {});
				}
			}, getIdleTimeoutMs(guildId));
			updateMenuMessage(guildId, state);
		}
		return;
	}

	if (state.emptyChannelTimeout) {
		clearEmptyChannelTimeout(state);
		logger.info(
			{ guildId },
			"Listener rejoined — canceled empty-channel timer",
		);
		updateMenuMessage(guildId, state);
	}
}

export function getMusicState(guildId: string): GuildMusicState | undefined {
	return musicStates.get(guildId);
}

export function getQueueSnapshot(guildId: string) {
	const state = musicStates.get(guildId);
	return {
		connected: Boolean(state),
		playing: Boolean(state?.playing),
		paused: Boolean(state?.paused),
		loopMode: state?.loopMode ?? ("off" as LoopMode),
		emptyChannel: Boolean(state?.emptyChannelTimeout),
		idleTimeoutMinutes: getGuildIdleTimeoutMinutes(guildId),
		previousTrack: state?.history.at(-1) ?? null,
		currentTrack: state?.currentTrack ?? null,
		elapsedMs: state?.currentResource?.playbackDuration ?? 0,
		queue: state ? [...state.queue] : [],
		volume: getGuildVolume(guildId),
	};
}

export async function enqueueTrack(
	voiceChannel: VoiceBasedChannel,
	textChannel: SendableChannels | null,
	query: string,
	requestedBy = "Unknown",
): Promise<{ track: Track; position: number; startedNow: boolean }> {
	const resolved = await resolveTrack(query);
	const track: Track = { ...resolved, requestedBy };
	const guildId = voiceChannel.guild.id;
	const state = getOrCreateMusicState(voiceChannel, textChannel);

	clearIdleTimeout(state);
	state.queue.push(track);

	if (!state.playing) {
		state.playing = true;
		void playNext(guildId);
		return { track, position: 0, startedNow: true };
	}

	return { track, position: state.queue.length, startedNow: false };
}

export async function enqueuePlaylist(
	voiceChannel: VoiceBasedChannel,
	textChannel: SendableChannels | null,
	url: string,
	requestedBy = "Unknown",
	options: { shuffle?: boolean; maxTracks?: number } = {},
): Promise<PlaylistEnqueueResult> {
	const resolved = await resolvePlaylist(
		url,
		options.maxTracks ?? MAX_PLAYLIST_TRACKS,
	);
	const orderedTracks = options.shuffle
		? shuffleTracks(resolved.tracks)
		: resolved.tracks;
	const tracks: Track[] = orderedTracks.map((track) => ({
		...track,
		requestedBy,
	}));

	const guildId = voiceChannel.guild.id;
	const state = getOrCreateMusicState(voiceChannel, textChannel);

	clearIdleTimeout(state);
	state.queue.push(...tracks);

	if (!state.playing) {
		state.playing = true;
		void playNext(guildId);
		return {
			playlistTitle: resolved.title,
			added: tracks.length,
			skipped: resolved.skipped,
			startedNow: true,
		};
	}

	return {
		playlistTitle: resolved.title,
		added: tracks.length,
		skipped: resolved.skipped,
		startedNow: false,
	};
}

export function setPaused(
	guildId: string,
	paused: boolean,
	notifyMenu = true,
): PauseResult {
	const state = musicStates.get(guildId);
	if (!state?.playing) return { status: "inactive" };

	if (state.paused === paused) return { status: "ok", paused };

	const remaining = PAUSE_COOLDOWN_MS - (Date.now() - state.lastPauseToggleAt);
	if (remaining > 0) {
		return { status: "cooldown", retryAfterMs: remaining };
	}

	state.lastPauseToggleAt = Date.now();

	if (paused) {
		state.audioPlayer.pause();
		state.paused = true;
		clearProgressInterval(state);
	} else {
		state.audioPlayer.unpause();
		state.paused = false;
		startProgressInterval(guildId, state);
	}

	if (notifyMenu) {
		updateMenuMessage(guildId, state);
	}

	return { status: "ok", paused: state.paused };
}

export function togglePause(guildId: string, notifyMenu = true): PauseResult {
	const state = musicStates.get(guildId);
	if (!state?.playing) return { status: "inactive" };
	return setPaused(guildId, !state.paused, notifyMenu);
}

export function skipTrack(guildId: string): { hasNext: boolean } | null {
	const state = musicStates.get(guildId);
	if (!state?.playing) return null;

	const hasNext = state.queue.length > 0 || state.loopMode === "queue";
	state.skipRequested = true;
	state.audioPlayer.stop();
	return { hasNext };
}

export function jumpToTrack(guildId: string, position: number): Track | null {
	const state = musicStates.get(guildId);
	if (!state) return null;

	if (position < 1 || position > state.queue.length) return null;

	const skippedTracks = state.queue.splice(0, position - 1);
	if (state.loopMode === "queue" && skippedTracks.length > 0) {
		state.queue.push(...skippedTracks);
	}

	const target = state.queue[0];
	if (!target) return null;

	clearIdleTimeout(state);

	if (state.playing) {
		state.skipRequested = true;
		state.audioPlayer.stop();
	} else {
		state.playing = true;
		void playNext(guildId);
	}

	return target;
}

export function playQueuedTrackNow(
	guildId: string,
	position: number,
): Track | null {
	const state = musicStates.get(guildId);
	if (!state) return null;

	if (position < 1 || position > state.queue.length) return null;

	const [selected] = state.queue.splice(position - 1, 1);
	if (!selected) return null;

	state.queue.unshift(selected);
	clearIdleTimeout(state);

	if (state.playing) {
		state.skipRequested = true;
		state.audioPlayer.stop();
	} else {
		state.playing = true;
		void playNext(guildId);
	}

	return selected;
}

export function previousTrack(guildId: string): boolean {
	const state = musicStates.get(guildId);
	if (!state || state.history.length === 0) return false;

	const prev = state.history.pop();
	if (!prev) return false;

	clearIdleTimeout(state);

	if (state.currentTrack) {
		state.queue.unshift(state.currentTrack);
	}
	state.queue.unshift(prev);

	if (state.playing) {
		state.goingPrevious = true;
		state.audioPlayer.stop();
	} else {
		state.playing = true;
		void playNext(guildId);
	}

	return true;
}

export function setLoopMode(guildId: string, mode: LoopMode): LoopMode | null {
	const state = musicStates.get(guildId);
	if (!state) return null;

	state.loopMode = mode;
	updateMenuMessage(guildId, state);
	return state.loopMode;
}

export function cycleLoopMode(guildId: string): LoopMode | null {
	const state = musicStates.get(guildId);
	if (!state) return null;

	const nextMode: LoopMode =
		state.loopMode === "off"
			? "track"
			: state.loopMode === "track"
				? "queue"
				: "off";

	return setLoopMode(guildId, nextMode);
}

export function shuffleQueue(guildId: string): number | null {
	const state = musicStates.get(guildId);
	if (!state) return null;

	if (state.queue.length > 1) {
		state.queue = shuffleTracks(state.queue);
		updateMenuMessage(guildId, state);
	}

	return state.queue.length;
}

export function removeFromQueue(
	guildId: string,
	position: number,
): Track | null {
	const state = musicStates.get(guildId);
	if (!state) return null;

	if (position < 1 || position > state.queue.length) return null;

	const [removed] = state.queue.splice(position - 1, 1);
	if (!removed) return null;

	updateMenuMessage(guildId, state);
	return removed;
}

export function clearQueue(guildId: string): number | null {
	const state = musicStates.get(guildId);
	if (!state) return null;

	const count = state.queue.length;
	state.queue.length = 0;
	updateMenuMessage(guildId, state);
	return count;
}

export function setVolume(guildId: string, volume: number): number {
	const saved = setGuildVolume(guildId, volume);
	const state = musicStates.get(guildId);
	state?.currentResource?.volume?.setVolume(saved / 100);
	return saved;
}

export function stopPlayback(guildId: string): void {
	destroyMusicState(guildId);
}

export function shutdownAllPlayback(): void {
	for (const guildId of [...musicStates.keys()]) {
		destroyMusicState(guildId);
	}
}
