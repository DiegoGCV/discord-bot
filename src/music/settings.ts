import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

interface GuildSettings {
  volume: number;
}

const DEFAULT_VOLUME = 100;
const SETTINGS_FILE = resolve(process.cwd(), 'data', 'settings.json');

function clampVolume(volume: number): number {
  return Math.max(0, Math.min(200, Math.round(volume)));
}

function loadSettings(): Record<string, GuildSettings> {
  if (!existsSync(SETTINGS_FILE)) return {};

  try {
    const raw = readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, GuildSettings>)
      : {};
  } catch (error) {
    console.error('[SETTINGS] Failed to read settings.json, using defaults:', error);
    return {};
  }
}

function saveSettings(data: Record<string, GuildSettings>): void {
  try {
    mkdirSync(dirname(SETTINGS_FILE), { recursive: true });
    writeFileSync(SETTINGS_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (error) {
    console.error('[SETTINGS] Failed to save settings.json:', error);
  }
}

const settings = loadSettings();

export function getGuildVolume(guildId: string): number {
  const saved = settings[guildId]?.volume;
  return typeof saved === 'number' && Number.isFinite(saved)
    ? clampVolume(saved)
    : DEFAULT_VOLUME;
}

export function setGuildVolume(guildId: string, volume: number): number {
  const clamped = clampVolume(volume);
  settings[guildId] = { ...settings[guildId], volume: clamped };
  saveSettings(settings);
  return clamped;
}