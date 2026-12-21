import type { ScraperConfig } from '../config.js';
import type { ScraperResult, SiteId } from '../types.js';
import { Clip2EarnScraper } from './clip2earn.js';
import { ClipFlipScraper } from './clipflip.js';
import { ClipsterScraper } from './clipster.js';
import { ContentRewardsScraper } from './contentRewards.js';
import { CustomFeedScraper } from './customFeed.js';
import { Elev8orScraper } from './elev8or.js';
import { MetaClipScraper } from './metaclip.js';
import { ReachScraper } from './reach.js';
import { SsembleScraper } from './ssemble.js';
import type { CampaignScraper } from './types.js';
import { VuesScraper } from './vues.js';
import { VyroScraper } from './vyro.js';

export function createScrapers(config: ScraperConfig): Map<SiteId, CampaignScraper> {
  const map = new Map<SiteId, CampaignScraper>();
  map.set('content_rewards', new ContentRewardsScraper(config.contentRewardsIncludeUgc));
  map.set('clipster', new ClipsterScraper());
  map.set('reach', new ReachScraper());
  map.set('vyro', new VyroScraper());
  map.set('vues', new VuesScraper());
  map.set('metaclip', new MetaClipScraper());
  map.set('clipflip', new ClipFlipScraper());
  map.set('ssemble', new SsembleScraper());
  map.set('clip2earn', new Clip2EarnScraper());
  map.set('elev8or', new Elev8orScraper());
  map.set('custom', new CustomFeedScraper(config.customFeedUrls));
  return map;
}

export async function runScrapers(
  scrapers: Map<SiteId, CampaignScraper>,
  sites: SiteId[],
): Promise<ScraperResult[]> {
  const tasks = sites.map(async (site): Promise<ScraperResult> => {
    const scraper = scrapers.get(site);
    if (!scraper) {
      return {
        site,
        siteName: site,
        campaigns: [],
        durationMs: 0,
        error: `No scraper registered for site "${site}"`,
      };
    }

    const started = Date.now();
    try {
      const campaigns = await scraper.scrape();
      return {
        site: scraper.site,
        siteName: scraper.siteName,
        campaigns,
        durationMs: Date.now() - started,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        site: scraper.site,
        siteName: scraper.siteName,
        campaigns: [],
        durationMs: Date.now() - started,
        error: message,
      };
    }
  });

  return Promise.all(tasks);
}
