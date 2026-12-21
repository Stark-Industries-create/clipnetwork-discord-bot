import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { SITE_META, type Campaign } from '../types.js';
import { formatUsd, normalizePlatformList, toNumber, truncate } from '../utils/format.js';
import { fetchText } from '../utils/http.js';
import type { CampaignScraper } from './types.js';

type UnknownRecord = Record<string, unknown>;

function firstString(obj: UnknownRecord, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

function stableId(seed: string): string {
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

export class CustomFeedScraper implements CampaignScraper {
  readonly site = 'custom' as const;
  readonly siteName = SITE_META.custom.name;

  constructor(private readonly feedUrls: string[]) {}

  async scrape(): Promise<Campaign[]> {
    if (this.feedUrls.length === 0) return [];

    const campaigns = new Map<string, Campaign>();
    for (const feedUrl of this.feedUrls) {
      const body = await fetchText(feedUrl);
      const trimmed = body.trim();
      const parsed =
        trimmed.startsWith('{') || trimmed.startsWith('[')
          ? this.parseJsonFeed(trimmed, feedUrl)
          : this.parseXmlFeed(trimmed, feedUrl);

      for (const c of parsed) {
        if (!campaigns.has(c.externalId)) {
          campaigns.set(c.externalId, c);
        }
      }
    }

    return Array.from(campaigns.values());
  }

  private parseJsonFeed(text: string, feedUrl: string): Campaign[] {
    const raw = JSON.parse(text) as unknown;
    const host = new URL(feedUrl).hostname.replace(/^www\./, '');

    let items: unknown[] = [];
    if (Array.isArray(raw)) {
      items = raw;
    } else if (raw && typeof raw === 'object') {
      const obj = raw as UnknownRecord;
      const candidate = obj.campaigns ?? obj.items ?? obj.data ?? obj.results;
      if (Array.isArray(candidate)) items = candidate;
    }

    const out: Campaign[] = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as UnknownRecord;

      const title = firstString(rec, ['title', 'name', 'campaignName']);
      if (!title) continue;

      const url = firstString(rec, ['url', 'link', 'campaignUrl', 'href']) ?? feedUrl;
      const rawId = firstString(rec, ['id', 'uid', 'slug', 'externalId']) ?? stableId(`${feedUrl}:${title}:${url}`);
      const externalId = `${host}:${rawId}`;

      const cpmUsd = toNumber(rec.cpm ?? rec.cpmUsd ?? rec.rate ?? rec.ratePer1k ?? rec.payRate);
      const budgetTotalUsd = toNumber(rec.budget ?? rec.budgetTotal ?? rec.budgetTotalUsd ?? rec.maxPayout);
      const budgetRemainingUsd = toNumber(rec.budgetRemaining ?? rec.remainingBudget ?? rec.availableBudget);

      out.push({
        uid: `${this.site}:${externalId}`,
        site: this.site,
        siteName: host,
        externalId,
        title,
        brand: firstString(rec, ['brand', 'creator', 'organization', 'author']) ?? host,
        url,
        thumbnailUrl: firstString(rec, ['thumbnail', 'thumbnailUrl', 'image', 'imageUrl']),
        description: truncate(firstString(rec, ['description', 'summary', 'brief']), 280) || null,
        category: firstString(rec, ['category', 'niche', 'type']),
        payoutType: cpmUsd !== null ? 'cpm' : 'unknown',
        cpmUsd,
        payoutLabel: cpmUsd !== null ? `${formatUsd(cpmUsd, 2)} / 1K views` : firstString(rec, ['payoutLabel', 'payout']) ?? 'See campaign brief',
        budgetTotalUsd,
        budgetRemainingUsd,
        progressPercent: null,
        platforms: normalizePlatformList(rec.platforms),
        minViews: toNumber(rec.minViews ?? rec.minimumViews),
        maxPayoutUsd: toNumber(rec.maxPayoutUsd ?? rec.maxEarnings),
        requiresApplication: Boolean(rec.requiresApplication),
        metaBadge: `Feed: ${host}`,
        launchedAt: firstString(rec, ['launchedAt', 'createdAt', 'publishedAt', 'pubDate']),
      });
    }

    return out;
  }

  private parseXmlFeed(xml: string, feedUrl: string): Campaign[] {
    const $ = cheerio.load(xml, { xmlMode: true });
    const host = new URL(feedUrl).hostname.replace(/^www\./, '');
    const out: Campaign[] = [];

    const nodes = $('item').length > 0 ? $('item') : $('entry');
    nodes.each((_idx, el) => {
      const title = $(el).find('title').first().text().trim();
      if (!title) return;

      const link =
        $(el).find('link').first().attr('href')?.trim() ||
        $(el).find('link').first().text().trim() ||
        feedUrl;

      const guid =
        $(el).find('guid, id').first().text().trim() ||
        stableId(`${feedUrl}:${title}:${link}`);
      const externalId = `${host}:${guid}`;

      const rawDesc =
        $(el).find('description, summary, content').first().text().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const pubDate = $(el).find('pubDate, published, updated').first().text().trim();
      const parsedDate = pubDate && !Number.isNaN(Date.parse(pubDate)) ? new Date(pubDate).toISOString() : null;

      out.push({
        uid: `${this.site}:${externalId}`,
        site: this.site,
        siteName: host,
        externalId,
        title,
        brand: host,
        url: link,
        thumbnailUrl: $(el).find('media\\:thumbnail, enclosure').first().attr('url') || null,
        description: truncate(rawDesc, 280) || null,
        category: $(el).find('category').first().text().trim() || null,
        payoutType: 'unknown',
        cpmUsd: null,
        payoutLabel: 'See campaign brief',
        budgetTotalUsd: null,
        budgetRemainingUsd: null,
        progressPercent: null,
        platforms: [],
        minViews: null,
        maxPayoutUsd: null,
        requiresApplication: false,
        metaBadge: `RSS: ${host}`,
        launchedAt: parsedDate,
      });
    });

    return out;
  }
}
