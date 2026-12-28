import {
	type ChatInputCommandInteraction,
	GuildMember,
	MessageFlags,
	PermissionFlagsBits,
	SlashCommandBuilder,
} from "discord.js";
import { logger } from "../logger.js";
import { buildPlayerMenu } from "../music/menu.js";
import {
	clearQueue,
	enqueuePlaylist,
	enqueueTrack,
	getMusicState,
	hasDjPermission,
	jumpToTrack,
	type LoopMode,
	MAX_PLAYLIST_TRACKS,
	previousTrack,
	removeFromQueue,
	setActiveMenuMessage,
	setLoopMode,
	setPaused,
	setVolume,
	shuffleQueue,
	skipTrack,
	stopPlayback,
	UserFacingError,
} from "../music/player.js";
import {
	getGuildDjRoleId,
	getGuildIdleTimeoutMinutes,
	getGuildVolume,
	setGuildDjRoleId,
	setGuildIdleTimeoutMinutes,
} from "../music/settings.js";
import type { Command } from "../types.js";

function formatMinutes(minutes: number): string {
	return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

async function ensureDjRole(
	interaction: ChatInputCommandInteraction,
): Promise<boolean> {
	if (!interaction.guild) return false;
	const member = interaction.member;
	if (!(member instanceof GuildMember)) return false;

	if (hasDjPermission(member, interaction.guild.id)) return true;

	const roleId = getGuildDjRoleId(interaction.guild.id);
	await interaction.reply({
		content: roleId
			? `Only members with <@&${roleId}> (or Server Managers) can use this command.`
			: "You don't have permission to use this command.",
		allowedMentions: { parse: [] },
		flags: MessageFlags.Ephemeral,
	});
	return false;
}

async function getVerifiedGuildId(
	interaction: ChatInputCommandInteraction,
): Promise<string | null> {
	if (!interaction.guild) return null;

	const state = getMusicState(interaction.guild.id);
	if (!state) {
		await interaction.reply({
			content: "Nothing is playing right now.",
			flags: MessageFlags.Ephemeral,
		});
		return null;
	}

	const member = interaction.member;
	const voiceChannel =
		member instanceof GuildMember ? member.voice.channel : null;
	if (
		!voiceChannel ||
		voiceChannel.id !== state.connection.joinConfig.channelId
	) {
		await interaction.reply({
			content: "You need to be in the same voice channel as the bot!",
			flags: MessageFlags.Ephemeral,
		});
		return null;
	}

	if (!(await ensureDjRole(interaction))) return null;

	return interaction.guild.id;
}

const play: Command = {
	data: new SlashCommandBuilder()
		.setName("play")
		.setDescription("Plays a song in your voice channel")
		.addStringOption((option) =>
			option
				.setName("query")
				.setDescription("Song name or URL")
				.setRequired(true),
		),

	async execute(interaction) {
		if (!interaction.guild) return;

		const member = interaction.member;
		const voiceChannel =
			member instanceof GuildMember ? member.voice.channel : null;

		if (!voiceChannel) {
			await interaction.reply({
				content: "Join a voice channel first!",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const query = interaction.options.getString("query", true);
		const requestedBy =
			member instanceof GuildMember
				? member.displayName
				: interaction.user.displayName;
		await interaction.deferReply();

		try {
			const textChannel = interaction.channel?.isSendable()
				? interaction.channel
				: null;
			const { track, position, startedNow } = await enqueueTrack(
				voiceChannel,
				textChannel,
				query,
				requestedBy,
			);

			await interaction.followUp(
				startedNow
					? `Queued: **${track.title}**`
					: `Added to queue (#${position}): **${track.title}**`,
			);
		} catch (error) {
			logger.error(
				{ err: error, guildId: interaction.guild.id },
				"Failed to play track",
			);
			await interaction.followUp(
				"Could not play that track. Check the console for details.",
			);
		}
	},
};

const playlist: Command = {
	data: new SlashCommandBuilder()
		.setName("playlist")
		.setDescription(
			`Queues up to ${MAX_PLAYLIST_TRACKS} songs from a playlist URL`,
		)
		.addStringOption((option) =>
			option
				.setName("url")
				.setDescription("Playlist URL (e.g., YouTube playlist link)")
				.setRequired(true),
		)
		.addBooleanOption((option) =>
			option
				.setName("shuffle")
				.setDescription("Shuffle the playlist before adding it to the queue")
				.setRequired(false),
		),

	async execute(interaction) {
		if (!interaction.guild) return;

		const member = interaction.member;
		const voiceChannel =
			member instanceof GuildMember ? member.voice.channel : null;

		if (!voiceChannel) {
			await interaction.reply({
				content: "Join a voice channel first!",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const url = interaction.options.getString("url", true).trim();
		const shuffle = interaction.options.getBoolean("shuffle") ?? false;
		const requestedBy =
			member instanceof GuildMember
				? member.displayName
				: interaction.user.displayName;
		await interaction.deferReply();

		try {
			const textChannel = interaction.channel?.isSendable()
				? interaction.channel
				: null;
			const { playlistTitle, added, skipped } = await enqueuePlaylist(
				voiceChannel,
				textChannel,
				url,
				requestedBy,
				{ shuffle },
			);

			const shuffledText = shuffle ? " (shuffled)" : "";
			const skippedText =
				skipped > 0 ? ` — skipped ${skipped} unavailable` : "";
			await interaction.followUp(
				`Queued **${added} ${added === 1 ? "song" : "songs"}** from **${playlistTitle}**${shuffledText}${skippedText}.`,
			);
		} catch (error) {
			if (error instanceof UserFacingError) {
				await interaction.followUp(error.message);
				return;
			}

			logger.error(
				{ err: error, guildId: interaction.guild.id },
				"Failed to load playlist",
			);
			await interaction.followUp(
				"Could not load that playlist. Check the console for details.",
			);
		}
	},
};

const pause: Command = {
	data: new SlashCommandBuilder()
		.setName("pause")
		.setDescription("Pauses the current song"),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		const state = getMusicState(guildId);
		if (!state?.playing) {
			await interaction.reply({
				content: "Nothing is playing right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		if (state.paused) {
			await interaction.reply({
				content: "Playback is already paused. Use `/resume` to continue.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const result = setPaused(guildId, true);
		if (result.status === "inactive") {
			await interaction.reply({
				content: "Nothing is playing right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}
		if (result.status === "cooldown") {
			const seconds = (result.retryAfterMs / 1000).toFixed(1);
			await interaction.reply({
				content: `Slow down — wait ${seconds}s before toggling pause again.`,
				flags: MessageFlags.Ephemeral,
			});
			return;
		}
		await interaction.reply("Paused playback.");
	},
};

const resume: Command = {
	data: new SlashCommandBuilder()
		.setName("resume")
		.setDescription("Resumes paused playback"),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		const state = getMusicState(guildId);
		if (!state?.playing) {
			await interaction.reply({
				content: "Nothing is playing right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		if (!state.paused) {
			await interaction.reply({
				content: "Playback isn't paused.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const result = setPaused(guildId, false);
		if (result.status === "inactive") {
			await interaction.reply({
				content: "Nothing is playing right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}
		if (result.status === "cooldown") {
			const seconds = (result.retryAfterMs / 1000).toFixed(1);
			await interaction.reply({
				content: `Slow down — wait ${seconds}s before toggling pause again.`,
				flags: MessageFlags.Ephemeral,
			});
			return;
		}
		await interaction.reply("Resumed playback.");
	},
};

const previous: Command = {
	data: new SlashCommandBuilder()
		.setName("previous")
		.setDescription("Plays the previous song from history"),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		if (!previousTrack(guildId)) {
			await interaction.reply({
				content: "There is no previous song in history.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		await interaction.reply("Playing the previous song...");
	},
};

const skip: Command = {
	data: new SlashCommandBuilder()
		.setName("skip")
		.setDescription("Skips the current song"),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		const result = skipTrack(guildId);
		if (!result) {
			await interaction.reply({
				content: "Nothing is playing right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const timeoutLabel = formatMinutes(getGuildIdleTimeoutMinutes(guildId));
		await interaction.reply(
			result.hasNext
				? "Skipped! Playing the next song..."
				: `Skipped! Leaving voice in ${timeoutLabel} if nothing else is played.`,
		);
	},
};

const jump: Command = {
	data: new SlashCommandBuilder()
		.setName("jump")
		.setDescription("Skips straight to a specific song in the queue")
		.addIntegerOption((option) =>
			option
				.setName("position")
				.setDescription("Position number from the Queue list (starting at 1)")
				.setMinValue(1)
				.setRequired(true),
		),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		const position = interaction.options.getInteger("position", true);
		const target = jumpToTrack(guildId, position);

		if (!target) {
			await interaction.reply({
				content: `Invalid position **#${position}**. Check the Queue list for valid numbers.`,
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		await interaction.reply(`Jumping to **#${position}: ${target.title}**...`);
	},
};

const stop: Command = {
	data: new SlashCommandBuilder()
		.setName("stop")
		.setDescription("Stops playback, clears the queue, and leaves voice"),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		stopPlayback(guildId);
		await interaction.reply("Stopped playback and cleared the queue.");
	},
};

const loop: Command = {
	data: new SlashCommandBuilder()
		.setName("loop")
		.setDescription("Sets the repeat mode for the current song or queue")
		.addStringOption((option) =>
			option
				.setName("mode")
				.setDescription("Repeat mode")
				.setRequired(true)
				.addChoices(
					{ name: "Off", value: "off" },
					{ name: "Track", value: "track" },
					{ name: "Queue", value: "queue" },
				),
		),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		const mode = interaction.options.getString("mode", true) as LoopMode;
		setLoopMode(guildId, mode);

		const message =
			mode === "off"
				? "Loop disabled."
				: mode === "track"
					? "Looping the **current track**."
					: "Looping the **entire queue**.";
		await interaction.reply(message);
	},
};

const shuffle: Command = {
	data: new SlashCommandBuilder()
		.setName("shuffle")
		.setDescription("Shuffles the upcoming songs in the queue"),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		const count = shuffleQueue(guildId);
		if (count === null || count < 2) {
			await interaction.reply({
				content: "Need at least 2 upcoming songs in the queue to shuffle.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		await interaction.reply(`Shuffled **${count}** songs in the queue.`);
	},
};

const remove: Command = {
	data: new SlashCommandBuilder()
		.setName("remove")
		.setDescription("Removes a song from the queue by its position number")
		.addIntegerOption((option) =>
			option
				.setName("position")
				.setDescription("Position number from the Queue list (starting at 1)")
				.setMinValue(1)
				.setRequired(true),
		),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		const position = interaction.options.getInteger("position", true);
		const removed = removeFromQueue(guildId, position);

		if (!removed) {
			await interaction.reply({
				content: `Invalid position **#${position}**. Check the Queue list for valid numbers.`,
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		await interaction.reply(`Removed **#${position}: ${removed.title}**.`);
	},
};

const clear: Command = {
	data: new SlashCommandBuilder()
		.setName("clear")
		.setDescription("Clears upcoming songs without stopping the current song"),

	async execute(interaction) {
		const guildId = await getVerifiedGuildId(interaction);
		if (!guildId) return;

		const removed = clearQueue(guildId);
		if (!removed) {
			await interaction.reply({
				content: "The queue is already empty.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		await interaction.reply(
			`Cleared **${removed} ${removed === 1 ? "song" : "songs"}** from the queue.`,
		);
	},
};

const volume: Command = {
	data: new SlashCommandBuilder()
		.setName("volume")
		.setDescription("Shows or sets the playback volume (saved across restarts)")
		.addIntegerOption((option) =>
			option
				.setName("level")
				.setDescription("Volume percentage (0–200)")
				.setMinValue(0)
				.setMaxValue(200)
				.setRequired(false),
		),

	async execute(interaction) {
		if (!interaction.guild) return;

		const guildId = interaction.guild.id;
		const level = interaction.options.getInteger("level");

		if (level === null) {
			await interaction.reply(
				`Current volume: **${getGuildVolume(guildId)}%**`,
			);
			return;
		}

		const state = getMusicState(guildId);
		if (state?.playing) {
			const member = interaction.member;
			const voiceChannel =
				member instanceof GuildMember ? member.voice.channel : null;
			if (
				!voiceChannel ||
				voiceChannel.id !== state.connection.joinConfig.channelId
			) {
				await interaction.reply({
					content:
						"You need to be in the same voice channel as the bot to change the volume!",
					flags: MessageFlags.Ephemeral,
				});
				return;
			}
		}

		if (!(await ensureDjRole(interaction))) return;

		const saved = setVolume(guildId, level);
		await interaction.reply(`Volume set to **${saved}%** (saved).`);
	},
};

const timeout: Command = {
	data: new SlashCommandBuilder()
		.setName("timeout")
		.setDescription(
			"Shows or sets the idle/empty-channel disconnect timer (saved across restarts)",
		)
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
		.addIntegerOption((option) =>
			option
				.setName("minutes")
				.setDescription("Minutes before leaving voice (1–60)")
				.setMinValue(1)
				.setMaxValue(60)
				.setRequired(false),
		),

	async execute(interaction) {
		if (!interaction.guild) return;

		const guildId = interaction.guild.id;
		const minutes = interaction.options.getInteger("minutes");

		if (minutes === null) {
			const current = formatMinutes(getGuildIdleTimeoutMinutes(guildId));
			await interaction.reply(
				`Current idle & empty-channel timeout: **${current}**.`,
			);
			return;
		}

		const saved = setGuildIdleTimeoutMinutes(guildId, minutes);
		await interaction.reply(
			`Idle & empty-channel timeout set to **${formatMinutes(saved)}** (saved).`,
		);
	},
};

const dj: Command = {
	data: new SlashCommandBuilder()
		.setName("dj")
		.setDescription("Configures DJ-only mode for music controls")
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
		.addSubcommand((sub) =>
			sub
				.setName("set")
				.setDescription("Restrict playback controls to a DJ role")
				.addRoleOption((option) =>
					option
						.setName("role")
						.setDescription("Role allowed to control playback")
						.setRequired(true),
				),
		)
		.addSubcommand((sub) =>
			sub
				.setName("off")
				.setDescription("Disable DJ-only mode (anyone in voice can control)"),
		)
		.addSubcommand((sub) =>
			sub.setName("status").setDescription("Show the current DJ-only setting"),
		),

	async execute(interaction) {
		if (!interaction.guild) return;

		const guildId = interaction.guild.id;
		const subcommand = interaction.options.getSubcommand(true);

		if (subcommand === "set") {
			const role = interaction.options.getRole("role", true);
			setGuildDjRoleId(guildId, role.id);
			await interaction.reply({
				content: `DJ-only mode enabled for <@&${role.id}> (Server Managers and solo listeners keep access).`,
				allowedMentions: { parse: [] },
			});
			return;
		}

		if (subcommand === "off") {
			setGuildDjRoleId(guildId, null);
			await interaction.reply(
				"DJ-only mode disabled. Anyone in the voice channel can control playback.",
			);
			return;
		}

		const roleId = getGuildDjRoleId(guildId);
		await interaction.reply({
			content: roleId
				? `DJ-only mode is **enabled** for <@&${roleId}>.`
				: "DJ-only mode is **disabled**.",
			allowedMentions: { parse: [] },
		});
	},
};

const menu: Command = {
	data: new SlashCommandBuilder()
		.setName("menu")
		.setDescription("Shows the interactive music player menu"),

	async execute(interaction) {
		if (!interaction.guild) return;
		const response = await interaction.reply({
			...buildPlayerMenu(interaction.guild.id),
			withResponse: true,
		});
		if (response.resource?.message) {
			setActiveMenuMessage(interaction.guild.id, response.resource.message);
		}
	},
};

export const audioCommands: Command[] = [
	play,
	playlist,
	pause,
	resume,
	previous,
	skip,
	jump,
	stop,
	loop,
	shuffle,
	remove,
	clear,
	volume,
	timeout,
	dj,
	menu,
];
