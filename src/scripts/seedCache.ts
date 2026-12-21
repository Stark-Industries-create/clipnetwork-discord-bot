import { loadBotConfig } from '../config.js';
import { createScrapers, runScrapers } from '../scrapers/index.js';
import { CampaignStore } from '../storage/store.js';

/**
 * Silently indexes all currently active campaigns from enabled sites into SQLite
 * and marks them as seen for existing configured channels so adding new sites
 * doesn't flood channels with back-catalog alerts.
 */
async function main(): Promise<void> {
  const config = loadBotConfig();
  const store = new CampaignStore(config.databasePath);
  try {
    const scrapers = createScrapers(config);
    const sites = config.enabledSites.filter(
      (s) => s !== 'custom' || config.customFeedUrls.length > 0,
    );

    const results = await runScrapers(scrapers, sites);
    const allUids: string[] = [];

    for (const res of results) {
      if (res.error) {
        console.warn(`[Seed:${res.site}] Error: ${res.error}`);
        continue;
      }
      const { newlyDiscovered } = store.upsertCampaigns(res.campaigns);
      store.recordScrapeRun({
        site: res.site,
        durationMs: res.durationMs,
        fetchedCount: res.campaigns.length,
        newCount: newlyDiscovered.length,
        error: null,
      });
      allUids.push(...res.campaigns.map((c) => c.uid));
      console.log(`[Seed:${res.site}] Indexed ${res.campaigns.length} active (${newlyDiscovered.length} new).`);
    }

    const channelIds = new Set<string>(store.getAllRoutes().map((r) => r.channelId));
    if (config.defaultChannelId) channelIds.add(config.defaultChannelId);

    for (const channelId of channelIds) {
      if (store.hasChannelHistory(channelId)) {
        store.markPostedToChannel(channelId, allUids);
        console.log(`[Seed] Marked ${allUids.length} back-catalog campaigns as seen for channel ${channelId}.`);
      }
    }

    console.log(`Total cached campaigns in DB: ${store.getTotalCampaignCount()}`);
  } finally {
    store.close();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
