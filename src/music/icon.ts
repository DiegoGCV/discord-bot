import { spawn } from "node:child_process";
import { existsSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Client } from "discord.js";
import ffmpegStatic from "ffmpeg-static";
import { logger } from "../logger.js";

const PNG_PATH = resolve(process.cwd(), "assets", "icon.png");
const GIF_PATH = resolve(process.cwd(), "data", "music-spin.gif");
const EMOJI_NAME = "music_spin";
const MAX_EMOJI_BYTES = 256 * 1024;

let musicIcon = "";

function generateSpinningGif(
	inputPath: string,
	outputPath: string,
): Promise<void> {
	return new Promise((resolvePromise, reject) => {
		if (!ffmpegStatic) {
			reject(new Error("ffmpeg-static binary not found."));
			return;
		}

		mkdirSync(dirname(outputPath), { recursive: true });

		const filter =
			[
				"[0:v]trim=end_frame=24",
				"setpts=PTS-STARTPTS",
				"format=rgba",
				"scale=104:104:force_original_aspect_ratio=decrease",
				"pad=128:128:(ow-iw)/2:(oh-ih)/2:color=0x00000000",
				"rotate=2*PI*t/2:c=0x00000000:ow=128:oh=128",
				"split[s0][s1]",
			].join(",") +
			";[s0]palettegen=reserve_transparent=1[p];" +
			"[s1][p]paletteuse=alpha_threshold=128:dither=bayer[out]";

		const proc = spawn(
			ffmpegStatic,
			[
				"-y",
				"-loglevel",
				"error",
				"-loop",
				"1",
				"-framerate",
				"12",
				"-t",
				"2",
				"-i",
				inputPath,
				"-filter_complex",
				filter,
				"-map",
				"[out]",
				"-gifflags",
				"-offsetting",
				"-f",
				"gif",
				"-loop",
				"0",
				outputPath,
			],
			{ stdio: ["ignore", "ignore", "pipe"] },
		);

		let stderr = "";
		proc.stderr.on("data", (chunk) => {
			stderr += chunk.toString("utf8");
		});
		proc.on("error", reject);
		proc.on("close", (code) => {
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
		logger.info({ name: EMOJI_NAME }, "Checking music icon emoji");
		const emojis = await client.application.emojis.fetch();
		const existing = emojis.find((emoji) => emoji.name === EMOJI_NAME);

		if (existing) {
			musicIcon = existing.toString();
			logger.info({ emoji: musicIcon }, "Loaded existing music icon emoji");
			return;
		}

		if (!existsSync(PNG_PATH)) {
			logger.warn({ path: PNG_PATH }, "Music icon PNG not found");
			return;
		}

		logger.info({ path: PNG_PATH }, "Generating spinning GIF for music icon");
		await generateSpinningGif(PNG_PATH, GIF_PATH);

		const size = statSync(GIF_PATH).size;
		const sizeKb = Math.round(size / 1024);
		logger.info({ sizeKb }, "Generated spinning music icon GIF");

		if (size === 0) {
			logger.error("Generated music icon GIF is empty");
			return;
		}

		if (size > MAX_EMOJI_BYTES) {
			logger.error(
				{ sizeKb, limitKb: MAX_EMOJI_BYTES / 1024 },
				"Generated music icon GIF exceeds Discord emoji size limit — try a simpler PNG",
			);
			return;
		}

		const created = await client.application.emojis.create({
			attachment: GIF_PATH,
			name: EMOJI_NAME,
		});

		musicIcon = created.toString();
		logger.info({ emoji: musicIcon }, "Uploaded music icon emoji");
	} catch (error) {
		logger.error({ err: error }, "Failed to initialize spinning music icon");
	}
}

export function getMusicIcon(): string {
	return musicIcon;
}
