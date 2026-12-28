import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { logger } from "../logger.js";

const DEFAULT_VOLUME = 100;
const DEFAULT_IDLE_TIMEOUT_MINUTES = 1;
const MIN_IDLE_TIMEOUT_MINUTES = 1;
const MAX_IDLE_TIMEOUT_MINUTES = 60;
const DEFAULT_PLAYER_TITLE = "Music Player";
const MAX_PLAYER_TITLE_LENGTH = 60;
const SETTINGS_FILE = resolve(process.cwd(), "data", "settings.json");

function clampVolume(volume: number): number {
	return Math.max(0, Math.min(200, Math.round(volume)));
}

function clampIdleTimeoutMinutes(minutes: number): number {
	return Math.max(
		MIN_IDLE_TIMEOUT_MINUTES,
		Math.min(MAX_IDLE_TIMEOUT_MINUTES, Math.round(minutes)),
	);
}

const playerTitleSchema = z.preprocess((value) => {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0
		? trimmed.slice(0, MAX_PLAYER_TITLE_LENGTH)
		: undefined;
}, z.string().min(1).default(DEFAULT_PLAYER_TITLE));

const guildSettingsSchema = z.object({
	volume: z.number().transform(clampVolume).default(DEFAULT_VOLUME),
	idleTimeoutMinutes: z
		.number()
		.transform(clampIdleTimeoutMinutes)
		.default(DEFAULT_IDLE_TIMEOUT_MINUTES),
	djRoleId: z.string().min(1).nullable().default(null),
	playerTitle: playerTitleSchema,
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

function getOrDefaultGuildSettings(guildId: string): GuildSettings {
	return (
		settings[guildId] ?? {
			volume: DEFAULT_VOLUME,
			idleTimeoutMinutes: DEFAULT_IDLE_TIMEOUT_MINUTES,
			djRoleId: null,
			playerTitle: DEFAULT_PLAYER_TITLE,
		}
	);
}

export function getGuildVolume(guildId: string): number {
	return getOrDefaultGuildSettings(guildId).volume;
}

export function setGuildVolume(guildId: string, volume: number): number {
	const clamped = clampVolume(volume);
	settings[guildId] = {
		...getOrDefaultGuildSettings(guildId),
		volume: clamped,
	};
	saveSettings(settings);
	return clamped;
}

export function getGuildIdleTimeoutMinutes(guildId: string): number {
	return getOrDefaultGuildSettings(guildId).idleTimeoutMinutes;
}

export function setGuildIdleTimeoutMinutes(
	guildId: string,
	minutes: number,
): number {
	const clamped = clampIdleTimeoutMinutes(minutes);
	settings[guildId] = {
		...getOrDefaultGuildSettings(guildId),
		idleTimeoutMinutes: clamped,
	};
	saveSettings(settings);
	return clamped;
}

export function getGuildDjRoleId(guildId: string): string | null {
	return getOrDefaultGuildSettings(guildId).djRoleId;
}

export function setGuildDjRoleId(
	guildId: string,
	roleId: string | null,
): string | null {
	settings[guildId] = {
		...getOrDefaultGuildSettings(guildId),
		djRoleId: roleId,
	};
	saveSettings(settings);
	return roleId;
}

export function getGuildPlayerTitle(guildId: string): string {
	return getOrDefaultGuildSettings(guildId).playerTitle;
}
