import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  GuildMember,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
} from 'discord.js';
import {
  enqueueTrack,
  getMusicState,
  getQueueSnapshot,
  setVolume,
  skipTrack,
  stopPlayback,
} from './player.js';
import { getGuildVolume } from './settings.js';
import { getMusicIcon } from './icon.js';

const ID = {
  play: 'music:play',
  skip: 'music:skip',
  stop: 'music:stop',
  volume: 'music:volume',
  queue: 'music:queue',
  playModal: 'music:modal:play',
  volumeModal: 'music:modal:volume',
} as const;

export function buildPlayerMenu(guildId: string) {
  const snapshot = getQueueSnapshot(guildId);
  const icon = getMusicIcon();
  const title = icon ? `${icon} Music Player` : 'Music Player';

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(snapshot.playing ? 0x57f287 : 0x5865f2)
    .setDescription(
      snapshot.currentTrack
        ? `**Now playing:** [${snapshot.currentTrack.title}](${snapshot.currentTrack.url})`
        : snapshot.connected
          ? 'Idle — leaving voice in 1 minute if nothing else is played.'
          : 'Nothing is playing right now. Press **Play** to start!',
    )
    .addFields(
      { name: 'Volume', value: `${snapshot.volume}%`, inline: true },
      { name: 'In queue', value: `${snapshot.queue.length}`, inline: true },
    );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(ID.play)
      .setLabel('Play')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(ID.skip)
      .setLabel('Skip')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!snapshot.playing),
    new ButtonBuilder()
      .setCustomId(ID.stop)
      .setLabel('Stop')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(!snapshot.connected),
    new ButtonBuilder()
      .setCustomId(ID.volume)
      .setLabel('Volume')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(ID.queue)
      .setLabel('Queue')
      .setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row] };
}

function buildQueueEmbed(guildId: string) {
  const snapshot = getQueueSnapshot(guildId);
  const lines: string[] = [];

  if (snapshot.currentTrack) {
    lines.push(`**Now playing:** ${snapshot.currentTrack.title}`);
  }

  if (snapshot.queue.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push('**Up next:**');

    const limit = 15;
    for (const [index, track] of snapshot.queue.slice(0, limit).entries()) {
      const title = track.title.length > 100 ? `${track.title.slice(0, 97)}...` : track.title;
      lines.push(`${index + 1}. ${title}`);
    }

    if (snapshot.queue.length > limit) {
      lines.push(`...and ${snapshot.queue.length - limit} more`);
    }
  }

  return new EmbedBuilder()
    .setTitle('Playback Queue')
    .setColor(0x5865f2)
    .setDescription(lines.length > 0 ? lines.join('\n') : 'The queue is empty.')
    .setFooter({ text: `Volume: ${snapshot.volume}%` });
}

function getMemberVoiceChannel(interaction: ButtonInteraction | ModalSubmitInteraction) {
  const member = interaction.member;
  return member instanceof GuildMember ? member.voice.channel : null;
}

async function ensureSameVoiceChannel(
  interaction: ButtonInteraction | ModalSubmitInteraction,
): Promise<boolean> {
  if (!interaction.guild) return false;

  const state = getMusicState(interaction.guild.id);
  if (!state) return true;

  const voiceChannel = getMemberVoiceChannel(interaction);
  if (!voiceChannel || voiceChannel.id !== state.connection.joinConfig.channelId) {
    await interaction.reply({
      content: 'You need to be in the same voice channel as the bot!',
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }

  return true;
}

async function handleButton(interaction: ButtonInteraction) {
  if (!interaction.guild) return;
  const guildId = interaction.guild.id;

  if (interaction.customId === ID.play) {
    if (!getMemberVoiceChannel(interaction)) {
      await interaction.reply({
        content: 'Join a voice channel first!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const queryInput = new TextInputBuilder()
      .setCustomId('query')
      .setStyle(TextInputStyle.Short)
      .setPlaceholder('e.g., uma samba or https://www.youtube.com/watch?v=...')
      .setRequired(true);

    const modal = new ModalBuilder()
      .setCustomId(ID.playModal)
      .setTitle('Play a song')
      .addLabelComponents(
        new LabelBuilder()
          .setLabel('Song name or YouTube URL')
          .setTextInputComponent(queryInput),
      );

    await interaction.showModal(modal);
    return;
  }

  if (interaction.customId === ID.volume) {
    if (getMusicState(guildId)?.playing && !(await ensureSameVoiceChannel(interaction))) {
      return;
    }

    const volumeInput = new TextInputBuilder()
      .setCustomId('level')
      .setStyle(TextInputStyle.Short)
      .setValue(String(getGuildVolume(guildId)))
      .setPlaceholder('0–200')
      .setMinLength(1)
      .setMaxLength(3)
      .setRequired(true);

    const modal = new ModalBuilder()
      .setCustomId(ID.volumeModal)
      .setTitle('Set volume')
      .addLabelComponents(
        new LabelBuilder()
          .setLabel('Volume percentage (0–200)')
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

  if (interaction.customId === ID.skip) {
    if (!(await ensureSameVoiceChannel(interaction))) return;

    const result = skipTrack(guildId);
    if (!result) {
      await interaction.reply({
        content: 'Nothing is playing right now.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.update(buildPlayerMenu(guildId));
    await interaction.followUp({
      content: result.hasNext
        ? 'Skipped! Playing the next song...'
        : 'Skipped! Leaving voice in 1 minute if nothing else is played.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (interaction.customId === ID.stop) {
    if (!(await ensureSameVoiceChannel(interaction))) return;

    stopPlayback(guildId);
    await interaction.update(buildPlayerMenu(guildId));
    await interaction.followUp({
      content: 'Stopped playback and cleared the queue.',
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
        content: 'Join a voice channel first!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const query = interaction.fields.getTextInputValue('query').trim();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const textChannel = interaction.channel?.isSendable() ? interaction.channel : null;
      const { track, position, startedNow } = await enqueueTrack(
        voiceChannel,
        textChannel,
        query,
      );

      if (interaction.isFromMessage()) {
        await interaction.message.edit(buildPlayerMenu(guildId)).catch(() => {});
      }

      await interaction.followUp({
        content: startedNow
          ? `Queued: **${track.title}**`
          : `Added to queue (#${position}): **${track.title}**`,
        flags: MessageFlags.Ephemeral,
      });
    } catch (error) {
      console.error('Failed to play track from menu:', error);
      await interaction.followUp({
        content: 'Could not play that track. Check the console for details.',
        flags: MessageFlags.Ephemeral,
      });
    }
    return;
  }

  if (interaction.customId === ID.volumeModal) {
    if (getMusicState(guildId)?.playing && !(await ensureSameVoiceChannel(interaction))) {
      return;
    }

    const raw = interaction.fields.getTextInputValue('level').trim();
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 200) {
      await interaction.reply({
        content: 'Please enter a whole number between 0 and 200.',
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