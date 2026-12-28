import {
	Client,
	Collection,
	Events,
	GatewayIntentBits,
	MessageFlags,
} from "discord.js";
import { commands } from "./commands/index.js";
import { env } from "./env.js";
import { logger } from "./logger.js";
import { initMusicIcon } from "./music/icon.js";
import { buildPlayerMenu, handlePlayerComponent } from "./music/menu.js";
import {
	handleVoiceStateUpdate,
	setTrackStartMenuBuilder,
	shutdownAllPlayback,
} from "./music/player.js";
import type { Command } from "./types.js";

setTrackStartMenuBuilder(buildPlayerMenu);

const commandMap = new Collection<string, Command>();
for (const command of commands) {
	commandMap.set(command.data.name, command);
}

const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.MessageContent,
		GatewayIntentBits.GuildVoiceStates,
	],
});

client.once(Events.ClientReady, async (readyClient) => {
	logger.info({ tag: readyClient.user.tag }, "Bot logged in");
	await initMusicIcon(readyClient);
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
	handleVoiceStateUpdate(oldState, newState);
});

client.on(Events.InteractionCreate, async (interaction) => {
	if (
		interaction.isButton() ||
		interaction.isStringSelectMenu() ||
		interaction.isModalSubmit()
	) {
		if (interaction.customId.startsWith("music:")) {
			try {
				await handlePlayerComponent(interaction);
			} catch (error) {
				logger.error(
					{ err: error, customId: interaction.customId },
					"Error handling music component",
				);
				const reply = {
					content: "There was an error handling that action.",
					flags: MessageFlags.Ephemeral as const,
				};

				if (interaction.replied || interaction.deferred) {
					await interaction.followUp(reply).catch((err) => {
						logger.error({ err }, "Failed to send component error follow-up");
					});
				} else {
					await interaction.reply(reply).catch((err) => {
						logger.error({ err }, "Failed to send component error reply");
					});
				}
			}
		}
		return;
	}

	if (!interaction.isChatInputCommand()) return;

	const command = commandMap.get(interaction.commandName);
	if (!command) return;

	try {
		await command.execute(interaction);
	} catch (error) {
		logger.error(
			{ err: error, command: interaction.commandName },
			"Error executing slash command",
		);
		const reply = {
			content: "There was an error executing that command.",
			flags: MessageFlags.Ephemeral as const,
		};

		if (interaction.replied || interaction.deferred) {
			await interaction.followUp(reply).catch((err) => {
				logger.error({ err }, "Failed to send command error follow-up");
			});
		} else {
			await interaction.reply(reply).catch((err) => {
				logger.error({ err }, "Failed to send command error reply");
			});
		}
	}
});

let shuttingDown = false;

function shutdown(signal: string) {
	if (shuttingDown) return;
	shuttingDown = true;

	logger.info({ signal }, "Shutting down gracefully");
	shutdownAllPlayback();
	client.destroy();
	process.exit(0);
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

client.login(env.DISCORD_TOKEN);
