import 'dotenv/config';
import { REST, Routes } from 'discord.js';
import { commands } from './commands/index.js';

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.CLIENT_ID;
const guildId = process.env.GUILD_ID;

if (!token || !clientId) {
  throw new Error('Missing DISCORD_TOKEN or CLIENT_ID in .env');
}

const rest = new REST({ version: '10' }).setToken(token);
const body = commands.map((command) => command.data.toJSON());

async function deploy(appId: string) {
  console.log(`Registering ${body.length} slash command(s)...`);

  const route = guildId
    ? Routes.applicationGuildCommands(appId, guildId)
    : Routes.applicationCommands(appId);

  await rest.put(route, { body });
  console.log('Successfully registered slash commands.');
}

deploy(clientId).catch(console.error);