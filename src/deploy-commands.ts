import 'dotenv/config';
import { REST, Routes, SlashCommandBuilder } from 'discord.js';

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.CLIENT_ID;

if (!token || !clientId) {
  throw new Error('Missing DISCORD_TOKEN or CLIENT_ID in .env');
}

const commands = [
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Replies with Pong!')
    .toJSON(),
  new SlashCommandBuilder()
    .setName('play')
    .setDescription('Plays a song in your voice channel')
    .addStringOption((option) =>
      option
        .setName('query')
        .setDescription('Song name or URL')
        .setRequired(true),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('skip')
    .setDescription('Skips the current song')
    .toJSON(),
  new SlashCommandBuilder()
    .setName('stop')
    .setDescription('Stops playback, clears the queue, and leaves voice')
    .toJSON(),
];

const rest = new REST({ version: '10' }).setToken(token);

async function deploy(botToken: string, appId: string) {
  console.log('Registering slash commands...');
  await rest.put(Routes.applicationCommands(appId), { body: commands });
  console.log('Successfully registered slash commands.');
}

deploy(token, clientId).catch(console.error);