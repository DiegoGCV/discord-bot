import { existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import type { Client } from 'discord.js';
import ffmpegStatic from 'ffmpeg-static';

const PNG_PATH = resolve(process.cwd(), 'assets', 'icon.png');
const GIF_PATH = resolve(process.cwd(), 'data', 'music-spin.gif');
const EMOJI_NAME = 'music_spin';
const MAX_EMOJI_BYTES = 256 * 1024;

let musicIcon = '';

function generateSpinningGif(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    if (!ffmpegStatic) {
      reject(new Error('ffmpeg-static binary not found.'));
      return;
    }

    mkdirSync(dirname(outputPath), { recursive: true });

    const filter = [
      '[0:v]trim=end_frame=24',
      'setpts=PTS-STARTPTS',
      'format=rgba',
      'scale=104:104:force_original_aspect_ratio=decrease',
      'pad=128:128:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
      'rotate=2*PI*t/2:c=0x00000000:ow=128:oh=128',
      'split[s0][s1]',
    ].join(',')
      + ';[s0]palettegen=reserve_transparent=1[p];'
      + '[s1][p]paletteuse=alpha_threshold=128:dither=bayer[out]';

    const proc = spawn(
      ffmpegStatic,
      [
        '-y',
        '-loglevel', 'error',
        '-loop', '1',
        '-framerate', '12',
        '-t', '2',
        '-i', inputPath,
        '-filter_complex', filter,
        '-map', '[out]',
        '-gifflags', '-offsetting',
        '-f', 'gif',
        '-loop', '0',
        outputPath,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );

    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        if (existsSync(outputPath)) {
          try {
            unlinkSync(outputPath);
          } catch {
            // ignore cleanup error
          }
        }
        reject(new Error(stderr.trim() || `FFmpeg exited with code ${code}`));
        return;
      }
      resolvePromise();
    });
  });
}

export async function initMusicIcon(client: Client<true>): Promise<void> {
  try {
    console.log(`[ICON] Checking emoji "${EMOJI_NAME}"...`);
    const emojis = await client.application.emojis.fetch();
    const existing = emojis.find((emoji) => emoji.name === EMOJI_NAME);

    if (existing) {
      musicIcon = existing.toString();
      console.log(`[ICON] Loaded existing emoji: ${musicIcon}`);
      return;
    }

    if (!existsSync(PNG_PATH)) {
      console.error(`[ICON] PNG not found at: ${PNG_PATH}`);
      return;
    }

    console.log(`[ICON] Generating spinning GIF from: ${PNG_PATH}`);
    await generateSpinningGif(PNG_PATH, GIF_PATH);

    const size = statSync(GIF_PATH).size;
    console.log(`[ICON] Generated GIF (${Math.round(size / 1024)} KB)`);

    if (size === 0) {
      console.error('[ICON] Generated GIF is empty.');
      return;
    }

    if (size > MAX_EMOJI_BYTES) {
      console.error(
        `[ICON] GIF is too large (${Math.round(size / 1024)} KB > 256 KB). Try a simpler PNG.`,
      );
      return;
    }

    const created = await client.application.emojis.create({
      attachment: GIF_PATH,
      name: EMOJI_NAME,
    });

    musicIcon = created.toString();
    console.log(`[ICON] Uploaded emoji: ${musicIcon}`);
  } catch (error) {
    console.error('[ICON] Failed to initialize spinning music icon:', error);
  }
}

export function getMusicIcon(): string {
  return musicIcon;
}