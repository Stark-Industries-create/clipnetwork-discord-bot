import * as cheerio from 'cheerio';
import { SITE_META, type Campaign } from '../types.js';
import { formatUsd } from '../utils/format.js';
import { fetchText } from '../utils/http.js';
import type { CampaignScraper } from './types.js';

function parseCompactUsd(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.replace(/,/g, '').match(/\$?\s*(\d+(?:\.\d+)?)\s*([kmb])?/i);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const mult =
    m[2]?.toLowerCase() === 'k'
      ? 1_000
      : m[2]?.toLowerCase() === 'm'
        ? 1_000_000
        : m[2]?.toLowerCase() === 'b'
          ? 1_000_000_000
          : 1;
  return Number((base * mult).toFixed(2));
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\$[0-9,.]+[kmb]?/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export class ReachScraper implements CampaignScraper {
  readonly site = 'reach' as const;
  readonly siteName = SITE_META.reach.name;

  async scrape(): Promise<Campaign[]> {
    const [whopRes, comRes] = await Promise.allSettled([
      fetchText('https://reachclipping.whop.site/campaigns'),
      fetchText('https://reachclipping.com/campaigns'),
    ]);

    if (whopRes.status === 'rejected' && comRes.status === 'rejected') {
      throw whopRes.reason instanceof Error ? whopRes.reason : new Error(String(whopRes.reason));
    }

    const byKey = new Map<string, Campaign>();

    // 1. Parse reachclipping.whop.site/campaigns (richer: has CPM, spent/total, progress %)
    if (whopRes.status === 'fulfilled') {
      for (const c of this.parseWhopSiteHtml(whopRes.value)) {
        byKey.set(normalizeTitleKey(c.title) || c.externalId, c);
      }
    }

    // 2. Parse reachclipping.com/campaigns (adds exclusive Reach campaigns + MVR min views)
    if (comRes.status === 'fulfilled') {
      for (const c of this.parseReachComHtml(comRes.value)) {
        const key = normalizeTitleKey(c.title) || c.externalId;
        const existing = byKey.get(key);
        if (existing) {
          // Enrich existing whop.site entry with MVR & brand name if missing
          if (existing.minViews === null && c.minViews !== null) {
            existing.minViews = c.minViews;
          }
          if (!existing.brand && c.brand) {
            existing.brand = c.brand;
          }
        } else {
          byKey.set(key, c);
        }
      }
    }

    return Array.from(byKey.values());
  }

  private parseWhopSiteHtml(html: string): Campaign[] {
    const $ = cheerio.load(html);
    const out: Campaign[] = [];
    const seenIds = new Set<string>();

    // Featured banner campaign (e.g. Clixmas $25,000 campaign)
    $('a[href^="/campaigns/"]').each((_i, el) => {
      const href = $(el).attr('href')?.trim();
      if (!href) return;
      const prodId = href.replace(/^\/campaigns\//, '').split('?')[0];
      if (!prodId || seenIds.has(prodId)) return;

      const section = $(el).closest('section');
      const bannerImg = section.find('img[alt]').first();
      const title = bannerImg.attr('alt')?.trim() || '';
      if (!title || /^join campaign/i.test(title)) return;

      const thumb = bannerImg.attr('src');
      const budgetTotalUsd = parseCompactUsd(title);

      seenIds.add(prodId);
      out.push({
        uid: `${this.site}:${prodId}`,
        site: this.site,
        siteName: this.siteName,
        externalId: prodId,
        title,
        brand: 'Reach',
        url: `https://reachclipping.whop.site${href}`,
        thumbnailUrl: thumb ? new URL(thumb, 'https://reachclipping.whop.site').toString() : null,
        description: 'Featured campaign on Reach Clipping.',
        category: 'Featured',
        payoutType: 'cpm',
        cpmUsd: null,
        payoutLabel: 'See Reach campaign brief',
        budgetTotalUsd,
        budgetRemainingUsd: budgetTotalUsd,
        progressPercent: null,
        platforms: ['tiktok', 'instagram', 'youtube', 'x'],
        minViews: null,
        maxPayoutUsd: null,
        requiresApplication: false,
        metaBadge: 'Featured on Reach',
        launchedAt: null,
      });
    });

    // Live campaign cards (.cm-vcard)
    $('a.cm-vcard').each((_i, el) => {
      const rawHref = $(el).attr('href')?.trim();
      const title = $(el).find('.cm-vcard__name').first().text().trim();
      if (!rawHref || !title) return;

      const url = rawHref.startsWith('http')
        ? rawHref
        : new URL(rawHref, 'https://reachclipping.whop.site').toString();

      const uuidMatch = url.match(/\/campaigns\/([0-9a-f-]{36})/i);
      const externalId = uuidMatch ? uuidMatch[1] : `reach-${normalizeTitleKey(title).replace(/\s+/g, '-')}`;
      if (seenIds.has(externalId)) return;

      const rateText = $(el).find('.cm-vcard__rate').first().text().replace(/\s+/g, ' ').trim();
      const poolText = $(el).find('.cm-vcard__pool').first().text().replace(/\s+/g, ' ').trim();
      const subText = $(el).find('.cm-vcard__brand').first().text().replace(/\s+/g, ' ').trim();
      const progressAttr = $(el).find('.cm-progress').first().attr('aria-valuenow');
      const thumb = $(el).find('img').first().attr('src') || null;

      const cpmUsd = /1k|1,000/i.test(rateText) ? parseCompactUsd(rateText) : null;
      const poolMatch = poolText.match(/(\$[0-9.,]+[kmb]?)\s+of\s+(\$[0-9.,]+[kmb]?)/i);
      const spentUsd = poolMatch ? parseCompactUsd(poolMatch[1]) : null;
      const budgetTotalUsd = poolMatch ? parseCompactUsd(poolMatch[2]) : parseCompactUsd(poolText);
      const budgetRemainingUsd =
        budgetTotalUsd !== null && spentUsd !== null
          ? Math.max(0, Number((budgetTotalUsd - spentUsd).toFixed(2)))
          : budgetTotalUsd;

      const progressPercent =
        progressAttr && Number.isFinite(Number(progressAttr)) ? Number(progressAttr) : null;

      if (progressPercent !== null && progressPercent >= 100) return;
      if (budgetRemainingUsd !== null && budgetRemainingUsd <= 0) return;

      seenIds.add(externalId);
      out.push({
        uid: `${this.site}:${externalId}`,
        site: this.site,
        siteName: this.siteName,
        externalId,
        title,
        brand: 'Reach',
        url,
        thumbnailUrl: thumb,
        description: null,
        category: 'Clipping',
        payoutType: cpmUsd !== null ? 'cpm' : 'unknown',
        cpmUsd,
        payoutLabel: cpmUsd !== null ? `${formatUsd(cpmUsd, 2)} / 1K views` : rateText || 'See brief',
        budgetTotalUsd,
        budgetRemainingUsd,
        progressPercent,
        platforms: ['tiktok', 'instagram', 'youtube', 'x'],
        minViews: null,
        maxPayoutUsd: null,
        requiresApplication: false,
        metaBadge: subText || 'Reach Hub',
        launchedAt: null,
      });
    });

    return out;
  }

  private parseReachComHtml(html: string): Campaign[] {
    const $ = cheerio.load(html);
    const out: Campaign[] = [];

    $('a.campaign-card').each((_i, el) => {
      const href = $(el).attr('href')?.trim();
      const title = $(el).find('.campaign-card-title').first().text().trim();
      const status = $(el).find('.campaign-card-status').first().text().trim().toLowerCase();
      if (!href || !title) return;
      if (status && status !== 'live' && status !== 'active') return;

      const slug = href.replace(/^\//, '').replace(/\/$/, '');
      if (!slug) return;

      const owner = $(el).find('.campaign-card-owner span').first().text().trim() || 'Reach';
      const thumb = $(el).find('.campaign-card-thumb img').first().attr('src') || null;
      const metaText = $(el).find('.campaign-card-meta').text().replace(/\s+/g, ' ').trim();

      const mvrMatch = metaText.match(/([\d,]+)\s*MVR/i);
      const minViews = mvrMatch ? Number(mvrMatch[1].replace(/,/g, '')) : null;
      const budgetMatch = metaText.match(/(\$[0-9.,]+[kmb]?)\s*budget/i);
      const budgetTotalUsd = budgetMatch ? parseCompactUsd(budgetMatch[1]) : parseCompactUsd(title);

      out.push({
        uid: `${this.site}:com-${slug}`,
        site: this.site,
        siteName: this.siteName,
        externalId: `com-${slug}`,
        title,
        brand: owner,
        url: `https://reachclipping.com/${encodeURIComponent(slug)}`,
        thumbnailUrl: thumb,
        description: null,
        category: 'Clipping',
        payoutType: 'cpm',
        cpmUsd: null,
        payoutLabel: 'See Reach campaign brief',
        budgetTotalUsd,
        budgetRemainingUsd: budgetTotalUsd,
        progressPercent: null,
        platforms: ['tiktok', 'instagram', 'youtube', 'x'],
        minViews: minViews && Number.isFinite(minViews) ? minViews : null,
        maxPayoutUsd: null,
        requiresApplication: false,
        metaBadge: 'Reach Portal',
        launchedAt: null,
      });
    });

    return out;
  }
}
