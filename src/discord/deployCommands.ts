import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REST, Routes } from 'discord.js';
import { loadBotConfig, type BotConfig } from '../config.js';
import { slashCommands } from './commands.js';

export async function registerSlashCommands(config: BotConfig): Promise<void> {
  const rest = new REST({ version: '10' }).setToken(config.discordToken);
  const body = slashCommands.map((cmd) => cmd.toJSON());

  if (config.discordGuildId) {
    await rest.put(
      Routes.applicationGuildCommands(config.discordClientId, config.discordGuildId),
      { body },
    );
    console.log(
      `[Discord] Registered ${body.length} guild slash command(s) for server ${config.discordGuildId}.`,
    );
  } else {
    await rest.put(Routes.applicationCommands(config.discordClientId), { body });
    console.log(`[Discord] Registered ${body.length} global slash command(s).`);
  }
}

// Allow running directly via `npm run deploy-commands`
const isDirectRun =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const config = loadBotConfig();
  registerSlashCommands(config)
    .then(() => {
      console.log('Done.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Failed to register slash commands:', err);
      process.exit(1);
    });
}
