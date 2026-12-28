import {
	type ChatInputCommandInteraction,
	GuildMember,
	MessageFlags,
	SlashCommandBuilder,
} from "discord.js";
import { buildPlayerMenu } from "../music/menu.js";
import {
	enqueueTrack,
	getMusicState,
	setActiveMenuMessage,
	setVolume,
	skipTrack,
	stopPlayback,
} from "../music/player.js";
import { getGuildVolume } from "../music/settings.js";
import type { Command } from "../types.js";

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
			console.error("Failed to play track:", error);
			await interaction.followUp(
				"Could not play that track. Check the console for details.",
			);
		}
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

		await interaction.reply(
			result.hasNext
				? "Skipped! Playing the next song..."
				: "Skipped! Leaving voice in 1 minute if nothing else is played.",
		);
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

		const saved = setVolume(guildId, level);
		await interaction.reply(`Volume set to **${saved}%** (saved).`);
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

export const audioCommands: Command[] = [play, skip, stop, volume, menu];
