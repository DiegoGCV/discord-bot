import {
	ActionRowBuilder,
	ButtonBuilder,
	type ButtonInteraction,
	ButtonStyle,
	ContainerBuilder,
	EmbedBuilder,
	GuildMember,
	LabelBuilder,
	MessageFlags,
	ModalBuilder,
	type ModalSubmitInteraction,
	SectionBuilder,
	SeparatorBuilder,
	SeparatorSpacingSize,
	TextDisplayBuilder,
	TextInputBuilder,
	TextInputStyle,
	ThumbnailBuilder,
} from "discord.js";
import { logger } from "../logger.js";
import { getMusicIcon } from "./icon.js";
import {
	cycleLoopMode,
	enqueuePlaylist,
	enqueueTrack,
	getMusicState,
	getQueueSnapshot,
	hasDjPermission,
	MAX_PLAYLIST_TRACKS,
	previousTrack,
	setVolume,
	skipTrack,
	stopPlayback,
	type Track,
	togglePause,
	UserFacingError,
} from "./player.js";
import {
	getGuildDjRoleId,
	getGuildIdleTimeoutMinutes,
	getGuildVolume,
} from "./settings.js";

const ID = {
	previous: "music:previous",
	pause: "music:pause",
	skip: "music:skip",
	stop: "music:stop",
	loop: "music:loop",
	play: "music:play",
	playlist: "music:playlist",
	volume: "music:volume",
	queue: "music:queue",
	playModal: "music:modal:play",
	playlistModal: "music:modal:playlist",
	volumeModal: "music:modal:volume",
} as const;

function formatMinutes(minutes: number): string {
	return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

function formatTime(totalSeconds: number): string {
	const safe = Math.max(0, Math.floor(totalSeconds));
	const hours = Math.floor(safe / 3600);
	const minutes = Math.floor((safe % 3600) / 60);
	const seconds = safe % 60;

	if (hours > 0) {
		return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
	}
	return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function buildProgressBar(
	elapsedSeconds: number,
	durationSeconds: number | null,
	width = 16,
): string {
	const elapsedLabel = formatTime(elapsedSeconds);
	if (!durationSeconds || durationSeconds <= 0) {
		return `\`${elapsedLabel}\` ─────────────── \`Live\``;
	}

	const ratio = Math.min(1, Math.max(0, elapsedSeconds / durationSeconds));
	const knobIndex = Math.min(width - 1, Math.floor(ratio * width));
	const bar = `${"━".repeat(knobIndex)}●${"─".repeat(width - knobIndex - 1)}`;
	return `\`${elapsedLabel}\` ${bar} \`${formatTime(durationSeconds)}\``;
}

function formatTimelineEntry(track: Track, bold = false): string {
	const maxTitle = 55;
	const shortTitle =
		track.title.length > maxTitle
			? `${track.title.slice(0, maxTitle - 3)}...`
			: track.title;
	const duration = track.duration ? formatTime(track.duration) : "Live";
	const titlePart = bold
		? `**[${shortTitle}](${track.url})**`
		: `[${shortTitle}](${track.url})`;
	return `${titlePart} — ${track.artist} · \`${duration}\``;
}

export function buildPlayerMenu(guildId: string) {
	const snapshot = getQueueSnapshot(guildId);
	const icon = getMusicIcon();
	const header = icon ? `${icon} Music Player` : "Music Player";
	const timeoutLabel = formatMinutes(snapshot.idleTimeoutMinutes);

	const accentColor = snapshot.paused
		? 0xfee75c
		: snapshot.playing
			? 0x9b59ff
			: 0x5865f2;

	const loopLabel =
		snapshot.loopMode === "off"
			? "Off"
			: snapshot.loopMode === "track"
				? "Track"
				: "Queue";

	const loopButtonLabel =
		snapshot.loopMode === "off"
			? "Loop"
			: snapshot.loopMode === "track"
				? "Loop: 1"
				: "Loop: All";

	const container = new ContainerBuilder().setAccentColor(accentColor);

	if (snapshot.currentTrack) {
		const track = snapshot.currentTrack;
		const elapsedSec = Math.floor(snapshot.elapsedMs / 1000);
		const durationLabel = track.duration
			? ` · ${formatTime(track.duration)}`
			: "";
		const headerStatus = snapshot.paused ? `${header} · Paused` : header;

		const textLines = [
			new TextDisplayBuilder().setContent(`-# ${headerStatus}`),
			new TextDisplayBuilder().setContent(`## [${track.title}](${track.url})`),
			new TextDisplayBuilder().setContent(`-# ${track.artist}${durationLabel}`),
		];

		if (track.thumbnail) {
			container.addSectionComponents(
				new SectionBuilder()
					.addTextDisplayComponents(...textLines)
					.setThumbnailAccessory(
						new ThumbnailBuilder()
							.setURL(track.thumbnail)
							.setDescription(track.title.slice(0, 100)),
					),
			);
		} else {
			container.addTextDisplayComponents(...textLines);
		}

		container.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(
				buildProgressBar(elapsedSec, track.duration),
			),
			new TextDisplayBuilder().setContent(
				`-# Volume: ${snapshot.volume}% · Queue: ${snapshot.queue.length} · Loop: ${loopLabel} · Requested by ${track.requestedBy}`,
			),
		);
	} else {
		const statusText = snapshot.connected
			? `Idle — leaving voice in ${timeoutLabel} if nothing else is played.`
			: "Nothing is playing right now. Press **Play** to start!";

		container.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(`-# ${header}`),
			new TextDisplayBuilder().setContent(statusText),
			new TextDisplayBuilder().setContent(
				`-# Volume: ${snapshot.volume}% · Queue: ${snapshot.queue.length} · Loop: ${loopLabel}`,
			),
		);
	}

	if (snapshot.emptyChannel) {
		container.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(
				`-# Everyone left voice — disconnecting in ${timeoutLabel}.`,
			),
		);
	}

	const controlsRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setCustomId(ID.previous)
			.setLabel("Previous")
			.setStyle(ButtonStyle.Secondary)
			.setDisabled(!snapshot.previousTrack),
		new ButtonBuilder()
			.setCustomId(ID.pause)
			.setLabel(snapshot.paused ? "Resume" : "Pause")
			.setStyle(snapshot.paused ? ButtonStyle.Success : ButtonStyle.Primary)
			.setDisabled(!snapshot.playing),
		new ButtonBuilder()
			.setCustomId(ID.skip)
			.setLabel("Skip")
			.setStyle(ButtonStyle.Primary)
			.setDisabled(!snapshot.playing),
		new ButtonBuilder()
			.setCustomId(ID.stop)
			.setLabel("Stop")
			.setStyle(ButtonStyle.Danger)
			.setDisabled(!snapshot.connected),
		new ButtonBuilder()
			.setCustomId(ID.loop)
			.setLabel(loopButtonLabel)
			.setStyle(
				snapshot.loopMode === "off"
					? ButtonStyle.Secondary
					: ButtonStyle.Primary,
			)
			.setDisabled(!snapshot.connected),
	);

	const actionsRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setCustomId(ID.play)
			.setLabel("Play")
			.setStyle(ButtonStyle.Success),
		new ButtonBuilder()
			.setCustomId(ID.playlist)
			.setLabel("Playlist")
			.setStyle(ButtonStyle.Secondary),
		new ButtonBuilder()
			.setCustomId(ID.volume)
			.setLabel("Volume")
			.setStyle(ButtonStyle.Secondary),
		new ButtonBuilder()
			.setCustomId(ID.queue)
			.setLabel("Queue")
			.setStyle(ButtonStyle.Secondary),
	);

	container
		.addSeparatorComponents(
			new SeparatorBuilder()
				.setDivider(true)
				.setSpacing(SeparatorSpacingSize.Small),
		)
		.addActionRowComponents(controlsRow, actionsRow);

	const timelineLines: string[] = [];
	if (snapshot.previousTrack) {
		timelineLines.push(
			`-# Prev · ${formatTimelineEntry(snapshot.previousTrack)}`,
		);
	}
	if (snapshot.currentTrack) {
		const nowLabel = snapshot.paused ? "Paused" : "Now";
		timelineLines.push(
			`**${nowLabel}** · ${formatTimelineEntry(snapshot.currentTrack, true)}`,
		);
	}
	if (snapshot.queue[0]) {
		timelineLines.push(`-# Next · ${formatTimelineEntry(snapshot.queue[0])}`);
	}

	if (timelineLines.length > 0) {
		container
			.addSeparatorComponents(
				new SeparatorBuilder()
					.setDivider(true)
					.setSpacing(SeparatorSpacingSize.Small),
			)
			.addTextDisplayComponents(
				new TextDisplayBuilder().setContent(timelineLines.join("\n")),
			);
	}

	return {
		components: [container],
		flags: MessageFlags.IsComponentsV2 as const,
	};
}

function buildQueueEmbed(guildId: string) {
	const snapshot = getQueueSnapshot(guildId);
	const lines: string[] = [];

	if (snapshot.currentTrack) {
		lines.push(
			`**Now playing:** ${snapshot.currentTrack.title} — *requested by ${snapshot.currentTrack.requestedBy}*`,
		);
	}

	if (snapshot.queue.length > 0) {
		if (lines.length > 0) lines.push("");
		lines.push("**Up next:**");

		const limit = 15;
		for (const [index, track] of snapshot.queue.slice(0, limit).entries()) {
			const title =
				track.title.length > 100
					? `${track.title.slice(0, 97)}...`
					: track.title;
			lines.push(`${index + 1}. ${title} — *${track.requestedBy}*`);
		}

		if (snapshot.queue.length > limit) {
			lines.push(`...and ${snapshot.queue.length - limit} more`);
		}
	}

	const loopText =
		snapshot.loopMode === "off"
			? "Off"
			: snapshot.loopMode === "track"
				? "Track"
				: "Queue";

	return new EmbedBuilder()
		.setTitle("Playback Queue")
		.setColor(0x5865f2)
		.setDescription(lines.length > 0 ? lines.join("\n") : "The queue is empty.")
		.setFooter({ text: `Volume: ${snapshot.volume}% · Loop: ${loopText}` });
}

function getMemberVoiceChannel(
	interaction: ButtonInteraction | ModalSubmitInteraction,
) {
	const member = interaction.member;
	return member instanceof GuildMember ? member.voice.channel : null;
}

async function ensureDjPermission(
	interaction: ButtonInteraction | ModalSubmitInteraction,
): Promise<boolean> {
	if (!interaction.guild) return false;
	const member = interaction.member;
	if (!(member instanceof GuildMember)) return false;

	if (hasDjPermission(member, interaction.guild.id)) return true;

	const roleId = getGuildDjRoleId(interaction.guild.id);
	await interaction.reply({
		content: roleId
			? `Only members with <@&${roleId}> (or Server Managers) can use this control.`
			: "You don't have permission to use this control.",
		allowedMentions: { parse: [] },
		flags: MessageFlags.Ephemeral,
	});
	return false;
}

async function ensureControlAccess(
	interaction: ButtonInteraction | ModalSubmitInteraction,
): Promise<boolean> {
	if (!interaction.guild) return false;

	const state = getMusicState(interaction.guild.id);
	if (state) {
		const voiceChannel = getMemberVoiceChannel(interaction);
		if (
			!voiceChannel ||
			voiceChannel.id !== state.connection.joinConfig.channelId
		) {
			await interaction.reply({
				content: "You need to be in the same voice channel as the bot!",
				flags: MessageFlags.Ephemeral,
			});
			return false;
		}
	}

	return ensureDjPermission(interaction);
}

async function handleButton(interaction: ButtonInteraction) {
	if (!interaction.guild) return;
	const guildId = interaction.guild.id;

	if (interaction.customId === ID.play) {
		if (!getMemberVoiceChannel(interaction)) {
			await interaction.reply({
				content: "Join a voice channel first!",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const queryInput = new TextInputBuilder()
			.setCustomId("query")
			.setStyle(TextInputStyle.Short)
			.setPlaceholder("e.g., uma samba or https://www.youtube.com/watch?v=...")
			.setRequired(true);

		const modal = new ModalBuilder()
			.setCustomId(ID.playModal)
			.setTitle("Play a song")
			.addLabelComponents(
				new LabelBuilder()
					.setLabel("Song name or YouTube URL")
					.setTextInputComponent(queryInput),
			);

		await interaction.showModal(modal);
		return;
	}

	if (interaction.customId === ID.playlist) {
		if (!getMemberVoiceChannel(interaction)) {
			await interaction.reply({
				content: "Join a voice channel first!",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const urlInput = new TextInputBuilder()
			.setCustomId("url")
			.setStyle(TextInputStyle.Short)
			.setPlaceholder("https://www.youtube.com/playlist?list=...")
			.setRequired(true);

		const modal = new ModalBuilder()
			.setCustomId(ID.playlistModal)
			.setTitle("Add a playlist")
			.addLabelComponents(
				new LabelBuilder()
					.setLabel(`Playlist URL (up to ${MAX_PLAYLIST_TRACKS} songs)`)
					.setTextInputComponent(urlInput),
			);

		await interaction.showModal(modal);
		return;
	}

	if (interaction.customId === ID.volume) {
		if (getMusicState(guildId)?.playing) {
			if (!(await ensureControlAccess(interaction))) return;
		} else if (!(await ensureDjPermission(interaction))) {
			return;
		}

		const volumeInput = new TextInputBuilder()
			.setCustomId("level")
			.setStyle(TextInputStyle.Short)
			.setValue(String(getGuildVolume(guildId)))
			.setPlaceholder("0–200")
			.setMinLength(1)
			.setMaxLength(3)
			.setRequired(true);

		const modal = new ModalBuilder()
			.setCustomId(ID.volumeModal)
			.setTitle("Set volume")
			.addLabelComponents(
				new LabelBuilder()
					.setLabel("Volume percentage (0–200)")
					.setTextInputComponent(volumeInput),
			);

		await interaction.showModal(modal);
		return;
	}

	if (interaction.customId === ID.queue) {
		await interaction.reply({
			embeds: [buildQueueEmbed(guildId)],
			flags: MessageFlags.Ephemeral,
		});
		return;
	}

	if (interaction.customId === ID.previous) {
		if (!(await ensureControlAccess(interaction))) return;

		if (!previousTrack(guildId)) {
			await interaction.reply({
				content: "There is no previous song in history.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		await interaction.update(buildPlayerMenu(guildId));
		return;
	}

	if (interaction.customId === ID.pause) {
		if (!(await ensureControlAccess(interaction))) return;

		const paused = togglePause(guildId);
		if (paused === null) {
			await interaction.reply({
				content: "Nothing is playing right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		await interaction.update(buildPlayerMenu(guildId));
		return;
	}

	if (interaction.customId === ID.loop) {
		if (!(await ensureControlAccess(interaction))) return;

		const mode = cycleLoopMode(guildId);
		if (!mode) {
			await interaction.reply({
				content: "Nothing is playing right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		await interaction.update(buildPlayerMenu(guildId));
		return;
	}

	if (interaction.customId === ID.skip) {
		if (!(await ensureControlAccess(interaction))) return;

		const result = skipTrack(guildId);
		if (!result) {
			await interaction.reply({
				content: "Nothing is playing right now.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const timeoutLabel = formatMinutes(getGuildIdleTimeoutMinutes(guildId));
		await interaction.update(buildPlayerMenu(guildId));
		await interaction.followUp({
			content: result.hasNext
				? "Skipped! Playing the next song..."
				: `Skipped! Leaving voice in ${timeoutLabel} if nothing else is played.`,
			flags: MessageFlags.Ephemeral,
		});
		return;
	}

	if (interaction.customId === ID.stop) {
		if (!(await ensureControlAccess(interaction))) return;

		stopPlayback(guildId);
		await interaction.update(buildPlayerMenu(guildId));
		await interaction.followUp({
			content: "Stopped playback and cleared the queue.",
			flags: MessageFlags.Ephemeral,
		});
	}
}

async function handleModal(interaction: ModalSubmitInteraction) {
	if (!interaction.guild) return;
	const guildId = interaction.guild.id;

	if (interaction.customId === ID.playModal) {
		const voiceChannel = getMemberVoiceChannel(interaction);
		if (!voiceChannel) {
			await interaction.reply({
				content: "Join a voice channel first!",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const query = interaction.fields.getTextInputValue("query").trim();
		const requestedBy =
			interaction.member instanceof GuildMember
				? interaction.member.displayName
				: interaction.user.displayName;
		await interaction.deferReply({ flags: MessageFlags.Ephemeral });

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

			if (interaction.isFromMessage()) {
				await interaction.message
					.edit(buildPlayerMenu(guildId))
					.catch(() => {});
			}

			await interaction.followUp({
				content: startedNow
					? `Queued: **${track.title}**`
					: `Added to queue (#${position}): **${track.title}**`,
				flags: MessageFlags.Ephemeral,
			});
		} catch (error) {
			logger.error({ err: error, guildId }, "Failed to play track from menu");
			await interaction.followUp({
				content: "Could not play that track. Check the console for details.",
				flags: MessageFlags.Ephemeral,
			});
		}
		return;
	}

	if (interaction.customId === ID.playlistModal) {
		const voiceChannel = getMemberVoiceChannel(interaction);
		if (!voiceChannel) {
			await interaction.reply({
				content: "Join a voice channel first!",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const url = interaction.fields.getTextInputValue("url").trim();
		const requestedBy =
			interaction.member instanceof GuildMember
				? interaction.member.displayName
				: interaction.user.displayName;
		await interaction.deferReply({ flags: MessageFlags.Ephemeral });

		try {
			const textChannel = interaction.channel?.isSendable()
				? interaction.channel
				: null;
			const { playlistTitle, added, skipped } = await enqueuePlaylist(
				voiceChannel,
				textChannel,
				url,
				requestedBy,
			);

			if (interaction.isFromMessage()) {
				await interaction.message
					.edit(buildPlayerMenu(guildId))
					.catch(() => {});
			}

			const skippedText =
				skipped > 0 ? ` (skipped ${skipped} unavailable)` : "";
			await interaction.followUp({
				content: `Queued **${added} ${added === 1 ? "song" : "songs"}** from **${playlistTitle}**${skippedText}.`,
				flags: MessageFlags.Ephemeral,
			});
		} catch (error) {
			if (error instanceof UserFacingError) {
				await interaction.followUp({
					content: error.message,
					flags: MessageFlags.Ephemeral,
				});
				return;
			}

			logger.error(
				{ err: error, guildId },
				"Failed to load playlist from menu",
			);
			await interaction.followUp({
				content: "Could not load that playlist. Check the console for details.",
				flags: MessageFlags.Ephemeral,
			});
		}
		return;
	}

	if (interaction.customId === ID.volumeModal) {
		if (getMusicState(guildId)?.playing) {
			if (!(await ensureControlAccess(interaction))) return;
		} else if (!(await ensureDjPermission(interaction))) {
			return;
		}

		const raw = interaction.fields.getTextInputValue("level").trim();
		const parsed = Number(raw);
		if (!Number.isInteger(parsed) || parsed < 0 || parsed > 200) {
			await interaction.reply({
				content: "Please enter a whole number between 0 and 200.",
				flags: MessageFlags.Ephemeral,
			});
			return;
		}

		const saved = setVolume(guildId, parsed);

		if (interaction.isFromMessage()) {
			await interaction.message.edit(buildPlayerMenu(guildId)).catch(() => {});
		}

		await interaction.reply({
			content: `Volume set to **${saved}%** (saved).`,
			flags: MessageFlags.Ephemeral,
		});
	}
}

export async function handlePlayerComponent(
	interaction: ButtonInteraction | ModalSubmitInteraction,
) {
	if (interaction.isButton()) {
		await handleButton(interaction);
	} else {
		await handleModal(interaction);
	}
}
