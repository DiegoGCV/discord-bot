import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { logger } from "../logger.js";

const DEFAULT_VOLUME = 100;
const SETTINGS_FILE = resolve(process.cwd(), "data", "settings.json");

function clampVolume(volume: number): number {
	return Math.max(0, Math.min(200, Math.round(volume)));
}

const guildSettingsSchema = z.object({
	volume: z.number().transform(clampVolume),
});

const settingsFileSchema = z.record(z.string(), guildSettingsSchema);

type GuildSettings = z.infer<typeof guildSettingsSchema>;

function loadSettings(): Record<string, GuildSettings> {
	if (!existsSync(SETTINGS_FILE)) return {};

	try {
		const raw = readFileSync(SETTINGS_FILE, "utf8");
		const json = JSON.parse(raw) as unknown;
		const parsed = settingsFileSchema.safeParse(json);

		if (!parsed.success) {
			logger.warn(
				{ details: z.prettifyError(parsed.error) },
				"Invalid settings.json format, using defaults",
			);
			return {};
		}

		return parsed.data;
	} catch (error) {
		logger.error(
			{ err: error },
			"Failed to read settings.json, using defaults",
		);
		return {};
	}
}

function saveSettings(data: Record<string, GuildSettings>): void {
	try {
		mkdirSync(dirname(SETTINGS_FILE), { recursive: true });
		writeFileSync(SETTINGS_FILE, JSON.stringify(data, null, 2), "utf8");
	} catch (error) {
		logger.error({ err: error }, "Failed to save settings.json");
	}
}

const settings = loadSettings();

export function getGuildVolume(guildId: string): number {
	const saved = settings[guildId]?.volume;
	return typeof saved === "number" && Number.isFinite(saved)
		? clampVolume(saved)
		: DEFAULT_VOLUME;
}

export function setGuildVolume(guildId: string, volume: number): number {
	const clamped = clampVolume(volume);
	settings[guildId] = { ...settings[guildId], volume: clamped };
	saveSettings(settings);
	return clamped;
}
