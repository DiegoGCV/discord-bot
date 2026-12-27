import 'dotenv/config';
import { Client, Collection, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import { commands } from './commands/index.js';
import { buildPlayerMenu, handlePlayerComponent } from './music/menu.js';
import { setTrackStartMenuBuilder } from './music/player.js';
import type { Command } from './types.js';
import { initMusicIcon } from './music/icon.js';

const token = process.env.DISCORD_TOKEN;
if (!token) {
  throw new Error('Missing DISCORD_TOKEN in .env');
}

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
  console.log(`Logged in as ${readyClient.user.tag}!`);
  await initMusicIcon(readyClient);
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isButton() || interaction.isModalSubmit()) {
    if (interaction.customId.startsWith('music:')) {
      try {
        await handlePlayerComponent(interaction);
      } catch (error) {
        console.error(`Error handling component ${interaction.customId}:`, error);
        const reply = {
          content: 'There was an error handling that action.',
          flags: MessageFlags.Ephemeral as const,
        };

        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(reply).catch(console.error);
        } else {
          await interaction.reply(reply).catch(console.error);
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
    console.error(`Error executing /${interaction.commandName}:`, error);
    const reply = {
      content: 'There was an error executing that command.',
      flags: MessageFlags.Ephemeral as const,
    };

    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(reply).catch(console.error);
    } else {
      await interaction.reply(reply).catch(console.error);
    }
  }
});

client.login(token);