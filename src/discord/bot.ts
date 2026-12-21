import { ActivityType, Client, Events, GatewayIntentBits, MessageFlags } from 'discord.js';
import type { BotConfig } from '../config.js';
import { CampaignScheduler } from '../scheduler.js';
import type { CampaignScraper } from '../scrapers/types.js';
import type { LicensingService } from '../services/licensing.js';
import type { CampaignStore } from '../storage/store.js';
import type { SiteId } from '../types.js';
import { handleButtonInteraction } from './buttons.js';
import { handleSlashCommand } from './commands.js';
import { registerSlashCommands } from './deployCommands.js';

export function createDiscordBot(params: {
  config: BotConfig;
  store: CampaignStore;
  scrapers: Map<SiteId, CampaignScraper>;
  licensing: LicensingService;
}): { client: Client; scheduler: CampaignScheduler } {
  const { config, store, scrapers, licensing } = params;

  const client = new Client({
    intents: [GatewayIntentBits.Guilds],
  });

  const scheduler = new CampaignScheduler(client, config, scrapers, store, licensing);

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`[Discord] Logged in as ${readyClient.user.tag}`);

    const cachedCount = store.getTotalCampaignCount();
    readyClient.user.setActivity(
      cachedCount > 0
        ? `${cachedCount} live campaigns • ${config.brandName}`
        : `clipping campaigns • ${config.brandName}`,
      { type: ActivityType.Watching },
    );

    try {
      await registerSlashCommands(config);
    } catch (err) {
      console.error('[Discord] Failed to auto-register slash commands:', err);
    }

    scheduler.start();
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (interaction.isButton()) {
        await handleButtonInteraction(interaction, store);
        return;
      }

      if (interaction.isChatInputCommand()) {
        await handleSlashCommand(interaction, { config, store, scheduler, licensing });
      }
    } catch (err) {
      const label = interaction.isChatInputCommand()
        ? `/${interaction.commandName}`
        : interaction.isButton()
          ? `button:${interaction.customId}`
          : 'interaction';
      console.error(`[Discord] Error handling ${label}:`, err);

      if (interaction.isRepliable()) {
        const replyPayload = {
          content: 'Something went wrong while handling that action. Check the bot logs for details.',
          flags: MessageFlags.Ephemeral as const,
        };
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp(replyPayload).catch(() => {});
        } else {
          await interaction.reply(replyPayload).catch(() => {});
        }
      }
    }
  });

  return { client, scheduler };
}
