import { SITE_META, type Campaign } from '../types.js';
import { formatUsd, normalizePlatformList, toNumber, truncate } from '../utils/format.js';
import { fetchText } from '../utils/http.js';
import {
  extractBalancedJson,
  extractNextFlightPayload,
  findEnclosingObjectStart,
  unescapeRscString,
} from '../utils/nextRsc.js';
import type { CampaignScraper } from './types.js';

interface RawContentRewardsCampaign {
  id?: string;
  title?: string;
  brand?: string | null;
  category?: string | null;
  description?: string | null;
  thumbnail?: string | null;
  avatar?: string | null;
  type?: string | null;
  ratePer1kLabel?: string | null;
  payoutSortRaw?: number | null;
  budgetTotalRaw?: number | null;
  availableBudgetRaw?: number | null;
  budgetSpentRaw?: number | null;
  progressPercentage?: number | null;
  maxPayoutCents?: number | null;
  platforms?: unknown;
  launchedAtMs?: number | null;
  requiresApplication?: boolean;
  isVerified?: boolean;
  creatorCountRaw?: number | null;
  submissionCountRaw?: number | null;
}

export class ContentRewardsScraper implements CampaignScraper {
  readonly site = 'content_rewards' as const;
  readonly siteName = SITE_META.content_rewards.name;

  constructor(private readonly includeUgc = true) {}

  async scrape(): Promise<Campaign[]> {
    const urls = [
      'https://contentrewards.com/c/discover/clipping',
      'https://contentrewards.com/c/discover',
      'https://contentrewards.com/c/discover/high-paying',
      'https://contentrewards.com/c/discover/music',
      'https://contentrewards.com/c/discover/tiktok',
      'https://contentrewards.com/c/discover/youtube',
      'https://contentrewards.com/c/discover/instagram',
      'https://contentrewards.com/c/discover/x',
    ];
    if (this.includeUgc) {
      urls.push('https://contentrewards.com/c/discover/ugc');
    }

    const deduped = new Map<string, Campaign>();
    const settled = await Promise.allSettled(urls.map((url) => fetchText(url)));

    let successCount = 0;
    let firstError: unknown;

    for (const outcome of settled) {
      if (outcome.status === 'rejected') {
        firstError ??= outcome.reason;
        continue;
      }
      successCount++;
      const parsed = this.parseHtml(outcome.value);
      for (const campaign of parsed) {
        if (!deduped.has(campaign.externalId)) {
          deduped.set(campaign.externalId, campaign);
        }
      }
    }

    if (successCount === 0 && firstError) {
      throw firstError instanceof Error ? firstError : new Error(String(firstError));
    }

    return Array.from(deduped.values()).sort((a, b) => {
      const ta = a.launchedAt ? Date.parse(a.launchedAt) : 0;
      const tb = b.launchedAt ? Date.parse(b.launchedAt) : 0;
      return tb - ta;
    });
  }

  parseHtml(html: string): Campaign[] {
    const rsc = extractNextFlightPayload(html);
    if (!rsc) return [];

    const campaigns = new Map<string, Campaign>();
    const marker = '"availableBudgetRaw":';
    let pos = 0;

    while (true) {
      const idx = rsc.indexOf(marker, pos);
      if (idx === -1) break;
      pos = idx + marker.length;

      const objStart = findEnclosingObjectStart(rsc, idx);
      if (objStart === -1) continue;

      const jsonStr = extractBalancedJson(rsc, objStart);
      if (!jsonStr) continue;

      let raw: RawContentRewardsCampaign;
      try {
        raw = JSON.parse(jsonStr) as RawContentRewardsCampaign;
      } catch {
        continue;
      }

      const id = unescapeRscString(raw.id);
      const title = unescapeRscString(raw.title)?.trim();
      if (!id || !title) continue;
      if (campaigns.has(id)) continue;

      const budgetTotalUsd = toNumber(raw.budgetTotalRaw);
      const budgetRemainingUsd = toNumber(raw.availableBudgetRaw);
      const progressPercent = toNumber(raw.progressPercentage);

      // Skip fully depleted campaigns
      if (budgetRemainingUsd !== null && budgetRemainingUsd <= 0) continue;
      if (progressPercent !== null && progressPercent >= 100) continue;

      const rawType = unescapeRscString(raw.type)?.toLowerCase() ?? 'unknown';
      const payoutType = rawType === 'cpm' ? 'cpm' : rawType === 'pool' ? 'pool' : 'unknown';

      const rateLabelRaw = unescapeRscString(raw.ratePer1kLabel);
      const cpmUsd =
        payoutType === 'cpm'
          ? toNumber(raw.payoutSortRaw) ?? toNumber(rateLabelRaw)
          : null;

      let payoutLabel: string;
      if (cpmUsd !== null) {
        payoutLabel = `${formatUsd(cpmUsd, 2)} / 1K views`;
      } else if (payoutType === 'pool') {
        payoutLabel =
          budgetTotalUsd !== null ? `Prize Pool (${formatUsd(budgetTotalUsd)})` : 'Prize Pool';
      } else if (rateLabelRaw) {
        payoutLabel = rateLabelRaw;
      } else {
        payoutLabel = 'See campaign brief';
      }

      const maxPayoutUsd =
        typeof raw.maxPayoutCents === 'number' && raw.maxPayoutCents > 0
          ? raw.maxPayoutCents / 100
          : null;

      const metaParts: string[] = [];
      if (raw.isVerified) metaParts.push('Verified');
      if (typeof raw.creatorCountRaw === 'number' && raw.creatorCountRaw > 0) {
        metaParts.push(`${raw.creatorCountRaw} clippers`);
      }
      if (typeof raw.submissionCountRaw === 'number' && raw.submissionCountRaw > 0) {
        metaParts.push(`${raw.submissionCountRaw} clips`);
      }

      const launchedAt =
        typeof raw.launchedAtMs === 'number' && Number.isFinite(raw.launchedAtMs)
          ? new Date(raw.launchedAtMs).toISOString()
          : null;

      campaigns.set(id, {
        uid: `${this.site}:${id}`,
        site: this.site,
        siteName: this.siteName,
        externalId: id,
        title,
        brand: unescapeRscString(raw.brand),
        url: `https://contentrewards.com/c/campaigns/${encodeURIComponent(id)}`,
        thumbnailUrl: unescapeRscString(raw.thumbnail) ?? unescapeRscString(raw.avatar),
        description: truncate(unescapeRscString(raw.description), 280) || null,
        category: unescapeRscString(raw.category),
        payoutType,
        cpmUsd,
        payoutLabel,
        budgetTotalUsd,
        budgetRemainingUsd,
        progressPercent,
        platforms: normalizePlatformList(raw.platforms),
        minViews: null,
        maxPayoutUsd,
        requiresApplication: Boolean(raw.requiresApplication),
        metaBadge: metaParts.length > 0 ? metaParts.join(' • ') : null,
        launchedAt,
      });
    }

    return Array.from(campaigns.values());
  }
}
