import { loadBotConfig } from './config.js';
import { createDiscordBot } from './discord/bot.js';
import { startHealthServer } from './health.js';
import { createScrapers } from './scrapers/index.js';
import { LicensingService } from './services/licensing.js';
import { CampaignStore } from './storage/store.js';

async function main(): Promise<void> {
  const config = loadBotConfig();
  const store = new CampaignStore(config.databasePath);
  const scrapers = createScrapers(config);
  const licensing = new LicensingService(config, store);
  const { client, scheduler } = createDiscordBot({ config, store, scrapers, licensing });
  const healthServer = startHealthServer(client, store);

  process.on('unhandledRejection', (reason) => {
    console.error('[App] Unhandled promise rejection:', reason);
  });

  process.on('uncaughtException', (err) => {
    console.error('[App] Uncaught exception:', err);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[App] Received ${signal}, shutting down cleanly...`);
    scheduler.stop();
    healthServer?.close();
    client.destroy();
    store.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await client.login(config.discordToken);
}

main().catch((err) => {
  console.error('[App] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
