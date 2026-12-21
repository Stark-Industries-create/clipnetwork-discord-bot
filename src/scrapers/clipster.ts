import { SITE_META, type Campaign } from '../types.js';
import {
  formatEnumLabel,
  formatUsd,
  normalizePlatformList,
  toNumber,
  truncate,
} from '../utils/format.js';
import { fetchJson } from '../utils/http.js';
import type { CampaignScraper } from './types.js';

interface ClipsterGuideline {
  kind?: string;
  content?: string;
}

interface ClipsterSound {
  sound_name?: string;
}

interface RawClipsterCampaign {
  id: string;
  name: string;
  description?: string | null;
  thumbnail_url?: string | null;
  status?: string;
  type?: string;
  category?: string;
  guidelines?: ClipsterGuideline[];
  is_application_only?: boolean;
  max_earnings?: string | number | null;
  max_earnings_per_user?: string | number | null;
  max_earnings_per_submission?: string | number | null;
  rate_per_one_thousand_views?: string | number | null;
  minimum_views_for_earnings?: number | null;
  allowed_platforms?: string[];
  pay_summary?: {
    max_base_pay_per_post?: string | number | null;
    max_rate_per_one_thousand_views?: string | number | null;
    varies_by_platform?: boolean;
    mode?: string;
  };
  niche_data?: {
    niches?: string[];
  };
  sounds?: ClipsterSound[];
  launched_at?: string | null;
  organization?: {
    name?: string;
  };
  statistics?: {
    potential_earnings?: string | number | null;
    creator_count?: number;
    total_submissions?: number;
  };
}

interface ClipsterApiResponse {
  success?: boolean;
  data?: {
    campaigns?: RawClipsterCampaign[];
  };
  metadata?: {
    pagination?: {
      page: number;
      page_size: number;
      total_pages: number;
      total_items: number;
    };
  };
}

export class ClipsterScraper implements CampaignScraper {
  readonly site = 'clipster' as const;
  readonly siteName = SITE_META.clipster.name;

  private readonly apiBase = 'https://api.clipster.com';
  private readonly pageSize = 50;
  private readonly maxPages = 3;

  async scrape(): Promise<Campaign[]> {
    const campaigns = new Map<string, Campaign>();

    for (let page = 1; page <= this.maxPages; page++) {
      const url = `${this.apiBase}/campaigns/public?limit=${this.pageSize}&page=${page}`;
      const res = await fetchJson<ClipsterApiResponse>(url, {
        headers: {
          'X-Fee-Model': 'v2',
          Origin: 'https://www.clipster.com',
          Referer: 'https://www.clipster.com/discover',
        },
      });

      const list = res.data?.campaigns ?? [];
      for (const raw of list) {
        const mapped = this.mapCampaign(raw);
        if (mapped && !campaigns.has(mapped.externalId)) {
          campaigns.set(mapped.externalId, mapped);
        }
      }

      const totalPages = res.metadata?.pagination?.total_pages ?? 1;
      if (page >= totalPages || list.length < this.pageSize) break;
    }

    return Array.from(campaigns.values()).sort((a, b) => {
      const ta = a.launchedAt ? Date.parse(a.launchedAt) : 0;
      const tb = b.launchedAt ? Date.parse(b.launchedAt) : 0;
      return tb - ta;
    });
  }

  mapCampaign(raw: RawClipsterCampaign): Campaign | null {
    if (!raw.id || !raw.name) return null;
    if (raw.status && raw.status !== 'CAMPAIGN_STATUS_ACTIVE') return null;

    const cpmUsd = toNumber(
      raw.pay_summary?.max_rate_per_one_thousand_views ?? raw.rate_per_one_thousand_views,
    );
    const basePayUsd = toNumber(raw.pay_summary?.max_base_pay_per_post);

    const payoutType = cpmUsd !== null ? 'cpm' : basePayUsd !== null ? 'fixed' : 'unknown';

    let payoutLabel: string;
    if (cpmUsd !== null && basePayUsd !== null) {
      payoutLabel = `${formatUsd(basePayUsd, 2)}/post + ${formatUsd(cpmUsd, 2)} / 1K views`;
    } else if (cpmUsd !== null) {
      const prefix = raw.pay_summary?.varies_by_platform ? 'Up to ' : '';
      payoutLabel = `${prefix}${formatUsd(cpmUsd, 2)} / 1K views`;
    } else if (basePayUsd !== null) {
      payoutLabel = `${formatUsd(basePayUsd, 2)} / post`;
    } else {
      payoutLabel = 'See campaign brief';
    }

    const budgetTotalUsd = toNumber(raw.max_earnings);
    const spentUsd = toNumber(raw.statistics?.potential_earnings);
    const budgetRemainingUsd =
      budgetTotalUsd !== null && spentUsd !== null
        ? Math.max(0, Number((budgetTotalUsd - spentUsd).toFixed(2)))
        : null;
    const progressPercent =
      budgetTotalUsd !== null && budgetTotalUsd > 0 && spentUsd !== null
        ? Math.min(100, Number(((spentUsd / budgetTotalUsd) * 100).toFixed(2)))
        : null;

    if (budgetRemainingUsd !== null && budgetRemainingUsd <= 0) return null;

    // Build informative description from description or DO guidelines
    let description = raw.description?.trim() || '';
    if (!description && Array.isArray(raw.guidelines) && raw.guidelines.length > 0) {
      const doRules = raw.guidelines
        .filter((g) => g.kind === 'DO' && g.content)
        .slice(0, 2)
        .map((g) => `• ${g.content!.trim()}`);
      if (doRules.length > 0) {
        description = doRules.join('\n');
      }
    }

    const niches = (raw.niche_data?.niches ?? [])
      .slice(0, 3)
      .map((n) => formatEnumLabel(n))
      .filter((n): n is string => Boolean(n));

    const soundName = raw.sounds?.[0]?.sound_name;
    const metaParts: string[] = [];
    if (niches.length > 0) metaParts.push(niches.join(', '));
    if (soundName) metaParts.push(`Audio: ${truncate(soundName, 50)}`);

    return {
      uid: `${this.site}:${raw.id}`,
      site: this.site,
      siteName: this.siteName,
      externalId: raw.id,
      title: raw.name.trim(),
      brand: raw.organization?.name?.trim() || null,
      url: `https://www.clipster.com/discover?openedCampaignId=${encodeURIComponent(raw.id)}`,
      thumbnailUrl: raw.thumbnail_url || null,
      description: truncate(description, 280) || null,
      category: formatEnumLabel(raw.category) ?? formatEnumLabel(raw.type),
      payoutType,
      cpmUsd,
      payoutLabel,
      budgetTotalUsd,
      budgetRemainingUsd,
      progressPercent,
      platforms: normalizePlatformList(raw.allowed_platforms),
      minViews: toNumber(raw.minimum_views_for_earnings),
      maxPayoutUsd: toNumber(raw.max_earnings_per_user ?? raw.max_earnings_per_submission),
      requiresApplication: Boolean(raw.is_application_only),
      metaBadge: metaParts.length > 0 ? metaParts.join(' • ') : null,
      launchedAt: typeof raw.launched_at === 'string' ? raw.launched_at : null,
    };
  }
}
