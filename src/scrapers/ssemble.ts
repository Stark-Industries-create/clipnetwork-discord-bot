import { SITE_META, type Campaign } from '../types.js';
import {
  formatCompactNumber,
  formatEnumLabel,
  formatUsd,
  normalizePlatformList,
  toNumber,
  truncate,
} from '../utils/format.js';
import { fetchJson } from '../utils/http.js';
import type { CampaignScraper } from './types.js';

interface RawSsembleCampaign {
  source?: string;
  externalId?: string;
  status?: string;
  creatorName?: string | null;
  title?: string;
  category?: string | null;
  avatarUrl?: string | null;
  thumbnailUrl?: string | null;
  channelUrl?: string | null;
  ctaText?: string | null;
  captionLanguage?: string | null;
  pricePerViewCents?: number | null;
  totalBudgetCents?: number | null;
  budgetSpentCents?: number | null;
  progressPercentage?: number | null;
  socialPlatforms?: unknown;
  creatorsCount?: number | null;
  stats?: {
    viewCount?: number | null;
  };
  firstSeenAt?: string | null;
  fundedAt?: string | null;
}

interface SsemblePromoResponse {
  campaigns?: RawSsembleCampaign[];
}

export class SsembleScraper implements CampaignScraper {
  readonly site = 'ssemble' as const;
  readonly siteName = SITE_META.ssemble.name;

  private readonly endpoint = 'https://plugin-shortsmaker.ssemble.com/clip-rewards/home-promo';

  async scrape(): Promise<Campaign[]> {
    const data = await fetchJson<SsemblePromoResponse>(this.endpoint, {
      headers: {
        Origin: 'https://www.ssemble.com',
        Referer: 'https://www.ssemble.com/clip-rewards',
      },
    });

    const out: Campaign[] = [];
    for (const raw of data.campaigns ?? []) {
      const id = raw.externalId?.trim();
      const title = raw.title?.trim();
      if (!id || !title) continue;
      if (raw.status && raw.status.toLowerCase() !== 'active') continue;

      const cpmCents = toNumber(raw.pricePerViewCents);
      const cpmUsd = cpmCents !== null && cpmCents > 0 ? Number((cpmCents / 100).toFixed(2)) : null;

      const totalCents = toNumber(raw.totalBudgetCents);
      const spentCents = toNumber(raw.budgetSpentCents);
      const budgetTotalUsd = totalCents !== null ? Number((totalCents / 100).toFixed(2)) : null;
      const budgetRemainingUsd =
        totalCents !== null && spentCents !== null
          ? Math.max(0, Number(((totalCents - spentCents) / 100).toFixed(2)))
          : budgetTotalUsd;

      if (budgetRemainingUsd !== null && budgetRemainingUsd <= 0) continue;

      const progressPercent =
        toNumber(raw.progressPercentage) ??
        (totalCents && totalCents > 0 && spentCents !== null
          ? Math.min(100, Number(((spentCents / totalCents) * 100).toFixed(2)))
          : null);

      const cleanId = id.replace(/^ssemble-/, '');
      const url = `https://app.ssemble.com/clip-rewards/${encodeURIComponent(cleanId)}`;

      const metaParts: string[] = [];
      if (typeof raw.creatorsCount === 'number' && raw.creatorsCount > 0) {
        metaParts.push(`${raw.creatorsCount} clippers`);
      }
      if (typeof raw.stats?.viewCount === 'number' && raw.stats.viewCount > 0) {
        metaParts.push(`${formatCompactNumber(raw.stats.viewCount)} views`);
      }
      if (raw.captionLanguage) {
        metaParts.push(`Lang: ${raw.captionLanguage.toUpperCase()}`);
      }

      const descParts: string[] = [];
      if (raw.ctaText?.trim()) descParts.push(raw.ctaText.trim());
      if (raw.channelUrl?.trim()) descParts.push(`Source channel: ${raw.channelUrl.trim()}`);

      out.push({
        uid: `${this.site}:${id}`,
        site: this.site,
        siteName: this.siteName,
        externalId: id,
        title,
        brand: raw.creatorName?.trim() || null,
        url,
        thumbnailUrl: raw.thumbnailUrl || raw.avatarUrl || null,
        description: truncate(descParts.join(' • '), 280) || null,
        category: raw.category && raw.category !== 'other' ? formatEnumLabel(raw.category) : 'Clipping',
        payoutType: cpmUsd !== null ? 'cpm' : 'unknown',
        cpmUsd,
        payoutLabel: cpmUsd !== null ? `${formatUsd(cpmUsd, 2)} / 1K views` : 'See brief',
        budgetTotalUsd,
        budgetRemainingUsd,
        progressPercent,
        platforms: normalizePlatformList(raw.socialPlatforms),
        minViews: 1000,
        maxPayoutUsd: null,
        requiresApplication: false,
        metaBadge: metaParts.length > 0 ? metaParts.join(' • ') : null,
        launchedAt: raw.fundedAt || raw.firstSeenAt || null,
      });
    }

    return out.sort((a, b) => {
      const ta = a.launchedAt ? Date.parse(a.launchedAt) : 0;
      const tb = b.launchedAt ? Date.parse(b.launchedAt) : 0;
      return tb - ta;
    });
  }
}
