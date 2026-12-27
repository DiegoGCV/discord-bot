import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import type { Command } from '../types.js';

interface GiphyRandomResponse {
  data?: {
    images?: {
      original?: {
        url?: string;
      };
    };
  };
}

const ping: Command = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Replies with Pong!'),

  async execute(interaction) {
    await interaction.reply('Pong!');
  },
};

const gif: Command = {
  data: new SlashCommandBuilder()
    .setName('gif')
    .setDescription('Sends a random GIF from GIPHY matching your search')
    .addStringOption((option) =>
      option
        .setName('query')
        .setDescription('Search term (e.g., cat, dance, fail)')
        .setRequired(true),
    ),

  async execute(interaction) {
    const apiKey = process.env.GIPHY_API_KEY;
    if (!apiKey) {
      await interaction.reply({
        content: 'GIPHY_API_KEY is not configured in .env.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const query = interaction.options.getString('query', true);
    await interaction.deferReply();

    try {
      const params = new URLSearchParams({
        api_key: apiKey,
        tag: query,
        rating: 'pg-13',
      });

      const response = await fetch(`https://api.giphy.com/v1/gifs/random?${params}`);
      if (!response.ok) {
        throw new Error(`GIPHY API returned ${response.status}`);
      }

      const json = (await response.json()) as GiphyRandomResponse;
      const gifUrl = json.data?.images?.original?.url;

      if (!gifUrl) {
        await interaction.followUp(`No GIF found for **${query}**.`);
        return;
      }

      await interaction.followUp(gifUrl);
    } catch (error) {
      console.error('[GIF] Failed to fetch GIF:', error);
      await interaction.followUp('Could not fetch a GIF right now.');
    }
  },
};

export const miscCommands: Command[] = [ping, gif];