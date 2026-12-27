import type {
  MessageCreateOptions,
  SendableChannels,
  VoiceBasedChannel,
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
  type AudioResource,
  type VoiceConnection,
} from '@discordjs/voice';
import { spawn, type ChildProcess } from 'node:child_process';
import { getGuildVolume, setGuildVolume } from './settings.js';

const IDLE_TIMEOUT_MS = 60_000; // 1 minute

export interface Track {
  title: string;
  url: string;
}

interface GuildMusicState {
  connection: VoiceConnection;
  audioPlayer: AudioPlayer;
  queue: Track[];
  currentTrack: Track | null;
  textChannel: SendableChannels | null;
  currentProcess: ChildProcess | null;
  currentResource: AudioResource | null;
  idleTimeout: ReturnType<typeof setTimeout> | null;
  playing: boolean;
}

const musicStates = new Map<string, GuildMusicState>();
let trackStartMenuBuilder: ((guildId: string) => MessageCreateOptions) | null = null;

export function setTrackStartMenuBuilder(
  builder: (guildId: string) => MessageCreateOptions,
): void {
  trackStartMenuBuilder = builder;
}

function clearIdleTimeout(state: GuildMusicState) {
  if (state.idleTimeout) {
    clearTimeout(state.idleTimeout);
    state.idleTimeout = null;
  }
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
  state.queue.length = 0;
  state.currentTrack = null;
  state.currentResource = null;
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

  clearIdleTimeout(state);
  killCurrentProcess(state);

  const track = state.queue.shift();
  if (!track) {
    state.playing = false;
    state.currentTrack = null;
    state.currentResource = null;
    state.idleTimeout = setTimeout(() => {
      if (musicStates.get(guildId) === state && !state.playing) {
        destroyMusicState(guildId);
      }
    }, IDLE_TIMEOUT_MS);
    return;
  }

  state.playing = true;
  state.currentTrack = track;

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
    inlineVolume: true,
  });

  resource.volume?.setVolume(getGuildVolume(guildId) / 100);
  state.currentResource = resource;
  state.audioPlayer.play(resource);

  const menu = trackStartMenuBuilder?.(guildId);
  if (menu) {
    state.textChannel?.send(menu).catch(console.error);
  } else {
    state.textChannel?.send(`Now playing: **${track.title}**`).catch(console.error);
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
    queue: state ? [...state.queue] : [],
    volume: getGuildVolume(guildId),
  };
}

export async function enqueueTrack(
  voiceChannel: VoiceBasedChannel,
  textChannel: SendableChannels | null,
  query: string,
): Promise<{ track: Track; position: number; startedNow: boolean }> {
  const track = await resolveTrack(query);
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
      currentProcess: null,
      currentResource: null,
      idleTimeout: null,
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
  if (!state || !state.playing) return null;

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