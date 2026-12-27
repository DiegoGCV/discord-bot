import 'dotenv/config';
import {
  Client,
  Events,
  GatewayIntentBits,
  GuildMember,
  MessageFlags,
  type SendableChannels,
} from 'discord.js';
import {
  AudioPlayerStatus,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  type AudioPlayer,
  type VoiceConnection,
} from '@discordjs/voice';
import { spawn, type ChildProcess } from 'node:child_process';

const token = process.env.DISCORD_TOKEN;
if (!token) {
  throw new Error('Missing DISCORD_TOKEN in .env');
}

interface Track {
  title: string;
  url: string;
}

interface GuildMusicState {
  connection: VoiceConnection;
  audioPlayer: AudioPlayer;
  queue: Track[];
  textChannel: SendableChannels | null;
  currentProcess: ChildProcess | null;
  playing: boolean;
}

const musicStates = new Map<string, GuildMusicState>();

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
  state.queue.length = 0;
  killCurrentProcess(state);
  state.audioPlayer.stop(true);
  if (state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
    state.connection.destroy();
  }
}

function resolveTrack(query: string): Promise<Track> {
  const target = /^https?:\/\//i.test(query) ? query : `ytsearch1:${query}`;

  return new Promise((resolve, reject) => {
    const proc = spawn(
      'yt-dlp',
      [
        '--encoding', 'utf-8',
        '--no-playlist',
        '--no-warnings',
        '--print', '%(title)s',
        '--print', '%(webpage_url)s',
        target,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `yt-dlp exited with code ${code}`));
        return;
      }

      const [title, url] = stdout.trim().split(/\r?\n/);
      if (!title || !url) {
        reject(new Error('No track found for that query.'));
        return;
      }

      resolve({ title, url });
    });
  });
}

async function playNext(guildId: string) {
  const state = musicStates.get(guildId);
  if (!state) return;

  killCurrentProcess(state);

  const track = state.queue.shift();
  if (!track) {
    state.playing = false;
    destroyMusicState(guildId);
    return;
  }

  state.playing = true;

  try {
    await entersState(state.connection, VoiceConnectionStatus.Ready, 15_000);
  } catch (error) {
    console.error('[VOICE] Failed to become ready:', error);
    destroyMusicState(guildId);
    return;
  }

  if (musicStates.get(guildId) !== state) return;

  const ytdlp = spawn(
    'yt-dlp',
    [
      '-f', 'bestaudio[ext=webm][acodec=opus]',
      '--no-playlist',
      '--no-warnings',
      '--no-progress',
      '-o', '-',
      track.url,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  state.currentProcess = ytdlp;

  ytdlp.stderr.on('data', (chunk) => {
    console.error(`[yt-dlp] ${chunk.toString('utf8').trim()}`);
  });
  ytdlp.on('error', (err) => {
    console.error('[yt-dlp spawn error]', err);
  });
  ytdlp.on('close', () => {
    if (state.currentProcess === ytdlp) {
      state.currentProcess = null;
    }
  });
  ytdlp.stdout.on('error', () => {});

  const resource = createAudioResource(ytdlp.stdout, {
    inputType: StreamType.WebmOpus,
  });

  state.audioPlayer.play(resource);
  state.textChannel?.send(`Now playing: **${track.title}**`).catch(console.error);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}!`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === 'ping') {
    await interaction.reply('Pong!');
    return;
  }

  if (interaction.commandName === 'play') {
    if (!interaction.guild) return;

    const member = interaction.member;
    const channel = member instanceof GuildMember ? member.voice.channel : null;

    if (!channel) {
      await interaction.reply({
        content: 'Join a voice channel first!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const query = interaction.options.getString('query', true);
    await interaction.deferReply();

    try {
      const track = await resolveTrack(query);
      const guildId = interaction.guild.id;

      let state = musicStates.get(guildId);
      if (!state) {
        const connection = joinVoiceChannel({
          channelId: channel.id,
          guildId,
          adapterCreator: channel.guild.voiceAdapterCreator,
        });

        const audioPlayer = createAudioPlayer();
        connection.subscribe(audioPlayer);

        state = {
          connection,
          audioPlayer,
          queue: [],
          textChannel: interaction.channel?.isSendable() ? interaction.channel : null,
          currentProcess: null,
          playing: false,
        };

        musicStates.set(guildId, state);

        audioPlayer.on(AudioPlayerStatus.Idle, () => {
          void playNext(guildId);
        });

        audioPlayer.on('error', (err) => {
          console.error('[AUDIO ERROR]', err);
        });

        connection.on('error', (err) => {
          console.error('[VOICE ERROR]', err);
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

      if (interaction.channel?.isSendable()) {
        state.textChannel = interaction.channel;
      }

      state.queue.push(track);

      if (!state.playing) {
        state.playing = true;
        await interaction.followUp(`Queued: **${track.title}**`);
        void playNext(guildId);
      } else {
        await interaction.followUp(`Added to queue (#${state.queue.length}): **${track.title}**`);
      }
    } catch (error) {
      console.error('Failed to play track:', error);
      await interaction.followUp('Could not play that track. Check the console for details.');
    }
    return;
  }

  if (interaction.commandName === 'skip') {
    if (!interaction.guild) return;

    const state = musicStates.get(interaction.guild.id);
    if (!state || !state.playing) {
      await interaction.reply({
        content: 'Nothing is playing right now.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const member = interaction.member;
    const channel = member instanceof GuildMember ? member.voice.channel : null;
    if (!channel || channel.id !== state.connection.joinConfig.channelId) {
      await interaction.reply({
        content: 'You need to be in the same voice channel as the bot to skip!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const hasNext = state.queue.length > 0;
    state.audioPlayer.stop();

    await interaction.reply(
      hasNext
        ? 'Skipped! Playing the next song...'
        : 'Skipped! No more songs in the queue, leaving voice.',
    );
    return;
  }

  if (interaction.commandName === 'stop') {
    if (!interaction.guild) return;

    const state = musicStates.get(interaction.guild.id);
    if (!state) {
      await interaction.reply({
        content: 'Nothing is playing right now.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const member = interaction.member;
    const channel = member instanceof GuildMember ? member.voice.channel : null;
    if (!channel || channel.id !== state.connection.joinConfig.channelId) {
      await interaction.reply({
        content: 'You need to be in the same voice channel as the bot to stop it!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    destroyMusicState(interaction.guild.id);
    await interaction.reply('Stopped playback and cleared the queue.');
    return;
  }
});

client.login(token);