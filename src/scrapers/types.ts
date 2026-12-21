import type { Campaign, SiteId } from '../types.js';

export interface CampaignScraper {
  readonly site: SiteId;
  readonly siteName: string;
  scrape(): Promise<Campaign[]>;
}
