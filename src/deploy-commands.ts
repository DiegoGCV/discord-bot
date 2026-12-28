import { REST, Routes } from "discord.js";
import { commands } from "./commands/index.js";
import { env } from "./env.js";
import { logger } from "./logger.js";

const rest = new REST({ version: "10" }).setToken(env.DISCORD_TOKEN);
const body = commands.map((command) => command.data.toJSON());

async function deploy() {
	const scope = env.GUILD_ID ? `guild ${env.GUILD_ID}` : "global";
	logger.info({ count: body.length, scope }, "Registering slash commands");

	const route = env.GUILD_ID
		? Routes.applicationGuildCommands(env.CLIENT_ID, env.GUILD_ID)
		: Routes.applicationCommands(env.CLIENT_ID);

	await rest.put(route, { body });
	logger.info(
		{ count: body.length, scope },
		"Successfully registered slash commands",
	);
}

deploy().catch((err) => {
	logger.error({ err }, "Failed to register slash commands");
	process.exitCode = 1;
});
