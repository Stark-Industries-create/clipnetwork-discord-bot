import * as cheerio from 'cheerio';
import { SITE_META, type Campaign } from '../types.js';
import { fetchText } from '../utils/http.js';
import type { CampaignScraper } from './types.js';

export class VuesScraper implements CampaignScraper {
  readonly site = 'vues' as const;
  readonly siteName = SITE_META.vues.name;

  async scrape(): Promise<Campaign[]> {
    const html = await fetchText('https://vues.app/campaigns');
    return this.parseHtml(html);
  }

  parseHtml(html: string): Campaign[] {
    const $ = cheerio.load(html);
    const campaigns = new Map<string, Campaign>();

    $('a[href^="/campaigns/"]').each((_idx, el) => {
      const href = $(el).attr('href')?.trim();
      if (!href || href === '/campaigns/') return;

      const slug = href.replace(/^\/campaigns\//, '').replace(/\/$/, '');
      if (!slug || slug.includes('/') || campaigns.has(slug)) return;

      const text = $(el).text().replace(/\s+/g, ' ').trim();
      const liveMatch = text.match(/(\d+)\s*live/i);
      const liveCount = liveMatch ? Number(liveMatch[1]) : 0;

      // Only report brands with at least 1 active live campaign
      if (liveCount <= 0) return;

      const brandName =
        $(el).find('div.font-semibold').first().text().trim() ||
        slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

      const thumbnailUrl = $(el).find('img').first().attr('src') || null;

      // Extract stat columns ("10.7B views", "$690k+ paid out", "105K clips")
      const stats: string[] = [`${liveCount} live campaign${liveCount === 1 ? '' : 's'}`];
      $(el)
        .find('div.font-mono')
        .each((_i, statEl) => {
          const val = $(statEl).text().trim();
          const label = $(statEl).next().text().trim().toLowerCase();
          if (val && ['views', 'paid out', 'clips'].includes(label)) {
            stats.push(`${val} ${label}`);
          }
        });

      const metaBadge = stats.join(' • ');

      campaigns.set(slug, {
        uid: `${this.site}:${slug}`,
        site: this.site,
        siteName: this.siteName,
        externalId: slug,
        title: `${brandName} — Clipping Campaigns (${liveCount} Live)`,
        brand: brandName,
        url: `https://vues.app/campaigns/${encodeURIComponent(slug)}`,
        thumbnailUrl,
        description: `Active pay-per-view clipping program on Vues (${metaBadge}). Open Vues to view exact CPM rates and briefs.`,
        category: 'Clipping',
        payoutType: 'cpm',
        cpmUsd: null,
        payoutLabel: 'Pay-per-view (inside Vues)',
        budgetTotalUsd: null,
        budgetRemainingUsd: null,
        progressPercent: null,
        platforms: ['tiktok', 'instagram', 'youtube', 'x'],
        minViews: null,
        maxPayoutUsd: null,
        requiresApplication: false,
        metaBadge,
        launchedAt: null,
      });
    });

    return Array.from(campaigns.values());
  }
}
