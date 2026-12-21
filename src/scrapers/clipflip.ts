import * as cheerio from 'cheerio';
import { SITE_META, type Campaign } from '../types.js';
import { formatUsd, toNumber } from '../utils/format.js';
import { fetchText } from '../utils/http.js';
import { extractBalancedJson, extractNextFlightPayload } from '../utils/nextRsc.js';
import type { CampaignScraper } from './types.js';

interface ClipFlipRscItem {
  category?: string;
  searchText?: string;
  ratePerMillion?: number;
  remaining?: number;
  createdAt?: number;
}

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
        : 1;
  return Number((base * mult).toFixed(2));
}

export class ClipFlipScraper implements CampaignScraper {
  readonly site = 'clipflip' as const;
  readonly siteName = SITE_META.clipflip.name;

  async scrape(): Promise<Campaign[]> {
    const html = await fetchText('https://www.clipflip.io/campaigns');
    return this.parseHtml(html);
  }

  parseHtml(html: string): Campaign[] {
    const rsc = extractNextFlightPayload(html);
    let rscItems: ClipFlipRscItem[] = [];

    if (rsc) {
      const idx = rsc.indexOf('"items":[{"category":');
      if (idx >= 0) {
        const arrStr = extractBalancedJson(rsc, idx + '"items":'.length);
        if (arrStr) {
          try {
            rscItems = JSON.parse(arrStr) as ClipFlipRscItem[];
          } catch {
            // Fallback to HTML-only parsing
          }
        }
      }
    }

    const $ = cheerio.load(html);
    const out: Campaign[] = [];

    $('a.cfcp-card').each((index, el) => {
      const anchorId = $(el).attr('id')?.trim() || `campaign-${index + 1}`;
      const title = $(el).find('h3').first().text().trim();
      if (!title) return;

      const subtitle = $(el).find('p').first().text().trim();
      const [brandPart, catPart] = subtitle.split('·').map((s) => s.trim());

      const cardText = $(el).text().replace(/\s+/g, ' ');
      const rscItem = rscItems[index];

      // Rate is shown per 1M views (e.g. "$1,000 / 1M views" = $1.00 / 1K views)
      let cpmUsd: number | null = null;
      if (typeof rscItem?.ratePerMillion === 'number' && rscItem.ratePerMillion > 0) {
        cpmUsd = Number((rscItem.ratePerMillion / 1_000).toFixed(2));
      } else {
        const mRate = cardText.match(/\$([0-9,.]+)\s*\/\s*1M/i);
        if (mRate) {
          const perM = toNumber(mRate[1]);
          if (perM !== null && perM > 0) cpmUsd = Number((perM / 1_000).toFixed(2));
        }
      }

      const budgetMatch = cardText.match(/(\$[0-9.,]+[kmb]?)\s+left\s+of\s+(\$[0-9.,]+[kmb]?)/i);
      const budgetRemainingUsd =
        typeof rscItem?.remaining === 'number'
          ? Number(rscItem.remaining.toFixed(2))
          : budgetMatch
            ? parseCompactUsd(budgetMatch[1])
            : null;
      const budgetTotalUsd = budgetMatch ? parseCompactUsd(budgetMatch[2]) : null;

      if (budgetRemainingUsd !== null && budgetRemainingUsd <= 0) return;

      const widthStyle = $(el).find('i[style*="width"]').first().attr('style') || '';
      const pctMatch = widthStyle.match(/width\s*:\s*(\d+(?:\.\d+)?)%/i);
      const progressPercent = pctMatch ? Number(pctMatch[1]) : null;

      const thumb = $(el).find('img').first().attr('src') || null;
      const slugId = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');

      const launchedAt =
        typeof rscItem?.createdAt === 'number' && Number.isFinite(rscItem.createdAt)
          ? new Date(rscItem.createdAt).toISOString()
          : null;

      out.push({
        uid: `${this.site}:${slugId}`,
        site: this.site,
        siteName: this.siteName,
        externalId: slugId,
        title,
        brand: brandPart || null,
        url: `https://www.clipflip.io/campaigns#${anchorId}`,
        thumbnailUrl: thumb && thumb.startsWith('http') ? thumb : null,
        description: null,
        category: rscItem?.category || catPart || 'Clipping',
        payoutType: cpmUsd !== null ? 'cpm' : 'unknown',
        cpmUsd,
        payoutLabel:
          cpmUsd !== null
            ? `${formatUsd(cpmUsd, 2)} / 1K views (${formatUsd(cpmUsd * 1_000)}/1M)`
            : 'See brief',
        budgetTotalUsd,
        budgetRemainingUsd,
        progressPercent,
        platforms: ['tiktok', 'instagram', 'youtube'],
        minViews: null,
        maxPayoutUsd: null,
        requiresApplication: false,
        metaBadge: 'Verified Views',
        launchedAt,
      });
    });

    return out;
  }
}
