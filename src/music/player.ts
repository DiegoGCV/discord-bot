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
import type {
	Message,
	MessageCreateOptions,
	MessageEditOptions,
	SendableChannels,
	VoiceBasedChannel,
} from "discord.js";
import { getGuildVolume, setGuildVolume } from "./settings.js";

const IDLE_TIMEOUT_MS = 60_000; // 1 minute
const PROGRESS_UPDATE_MS = 10_000; // 10 seconds (safe for Discord rate limits)

type PlayerMenuPayload = MessageCreateOptions & MessageEditOptions;

export interface Track {
	title: string;
	url: string;
	artist: string;
	duration: number | null; // seconds
	thumbnail: string | null;
	requestedBy: string;
}

interface GuildMusicState {
	connection: VoiceConnection;
	audioPlayer: AudioPlayer;
	queue: Track[];
	currentTrack: Track | null;
	textChannel: SendableChannels | null;
	menuMessage: Message | null;
	currentProcess: ChildProcess | null;
	currentResource: AudioResource | null;
	idleTimeout: ReturnType<typeof setTimeout> | null;
	progressInterval: ReturnType<typeof setInterval> | null;
	playing: boolean;
}

const musicStates = new Map<string, GuildMusicState>();
let trackStartMenuBuilder: ((guildId: string) => PlayerMenuPayload) | null =
	null;

export function setTrackStartMenuBuilder(
	builder: (guildId: string) => PlayerMenuPayload,
): void {
	trackStartMenuBuilder = builder;
}

function clearIdleTimeout(state: GuildMusicState) {
	if (state.idleTimeout) {
		clearTimeout(state.idleTimeout);
		state.idleTimeout = null;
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

export function setActiveMenuMessage(guildId: string, message: Message): void {
	const state = musicStates.get(guildId);
	if (!state) return;

	state.menuMessage = message;
	clearProgressInterval(state);

	if (!state.playing || !trackStartMenuBuilder) return;

	state.progressInterval = setInterval(() => {
		if (musicStates.get(guildId) !== state || !state.playing) {
			clearProgressInterval(state);
			return;
		}
		updateMenuMessage(guildId, state);
	}, PROGRESS_UPDATE_MS);
}

function killCurrentProcess(state: GuildMusicState) {
	if (state.currentProcess && state.currentProcess.exitCode === null) {
		state.currentProcess.kill();
	}
	state.currentProcess = null;
}

function destroyMusicState(guildId: string) {
	const state = musicStates.get(guildId);
	if (!state) return;

	musicStates.delete(guildId);
	clearIdleTimeout(state);
	clearProgressInterval(state);
	state.queue.length = 0;
	state.currentTrack = null;
	state.currentResource = null;
	state.menuMessage = null;
	killCurrentProcess(state);
	state.audioPlayer.stop(true);
	if (state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
		state.connection.destroy();
	}
}

function resolveTrack(query: string): Promise<Omit<Track, "requestedBy">> {
	const target = /^https?:\/\//i.test(query) ? query : `ytsearch1:${query}`;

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

				const thumbnail =
					data.thumbnail && /^https?:\/\//i.test(data.thumbnail)
						? data.thumbnail
						: null;

				resolve({
					title: data.title,
					url: data.webpage_url,
					artist:
						data.artist || data.uploader || data.channel || "Unknown artist",
					duration:
						typeof data.duration === "number" && data.duration > 0
							? Math.round(data.duration)
							: null,
					thumbnail,
				});
			} catch {
				reject(new Error("Failed to parse track metadata from yt-dlp."));
			}
		});
	});
}

async function playNext(guildId: string) {
	const state = musicStates.get(guildId);
	if (!state) return;

	clearIdleTimeout(state);
	clearProgressInterval(state);
	killCurrentProcess(state);

	const track = state.queue.shift();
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
		}, IDLE_TIMEOUT_MS);
		return;
	}

	state.playing = true;
	state.currentTrack = track;

	try {
		await entersState(state.connection, VoiceConnectionStatus.Ready, 15_000);
	} catch (error) {
		console.error("[VOICE] Failed to become ready:", error);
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

	ytdlp.stderr.on("data", (chunk) => {
		console.error(`[yt-dlp] ${chunk.toString("utf8").trim()}`);
	});
	ytdlp.on("error", (err) => {
		console.error("[yt-dlp spawn error]", err);
	});
	ytdlp.on("close", () => {
		if (state.currentProcess === ytdlp) {
			state.currentProcess = null;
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
			.catch(console.error);
	} else {
		state.textChannel
			?.send(
				`Now playing: **${track.title}** (requested by **${track.requestedBy}**)`,
			)
			.catch(console.error);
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
			currentTrack: null,
			textChannel,
			menuMessage: null,
			currentProcess: null,
			currentResource: null,
			idleTimeout: null,
			progressInterval: null,
			playing: false,
		};

		musicStates.set(guildId, state);

		audioPlayer.on(AudioPlayerStatus.Idle, () => {
			void playNext(guildId);
		});

		audioPlayer.on("error", (err) => {
			console.error("[AUDIO ERROR]", err);
		});

		connection.on("error", (err) => {
			console.error("[VOICE ERROR]", err);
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

	clearIdleTimeout(state);
	state.queue.push(track);

	if (!state.playing) {
		state.playing = true;
		void playNext(guildId);
		return { track, position: 0, startedNow: true };
	}

	return { track, position: state.queue.length, startedNow: false };
}

export function skipTrack(guildId: string): { hasNext: boolean } | null {
	const state = musicStates.get(guildId);
	if (!state?.playing) return null;

	const hasNext = state.queue.length > 0;
	state.audioPlayer.stop();
	return { hasNext };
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
