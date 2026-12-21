import { SITE_META, type Campaign } from '../types.js';
import {
  formatEnumLabel,
  formatUsd,
  normalizePlatformList,
  toNumber,
  truncate,
} from '../utils/format.js';
import { fetchText } from '../utils/http.js';
import {
  extractBalancedJson,
  extractNextFlightPayload,
  unescapeRscString,
} from '../utils/nextRsc.js';
import type { CampaignScraper } from './types.js';

interface RawVyroCampaign {
  id?: string;
  slug?: string;
  name?: string;
  type?: string;
  createdAt?: string;
  startDate?: string;
  endDate?: string;
  isLocked?: boolean;
  headlineRate?: number | null;
  headlineRateIsRange?: boolean;
  workspace?: {
    name?: string;
    image?: string;
  };
  targeting?: {
    platforms?: string[];
    languages?: string[];
  };
  payoutModel?: {
    model?: string;
    payRate?: number | null;
  };
  budget?: {
    value?: number | null;
    spent?: number | null;
    remaining?: number | null;
  };
  status?: {
    id?: string;
  };
  requirements?: {
    minViewsPerClip?: number | null;
    text?: {
      hashtags?: string[];
      ftcDisclosureHashtags?: string[];
    };
  };
}

interface VyroInitialPage {
  data?: RawVyroCampaign[];
  meta?: {
    page?: {
      current?: number;
      totalPages?: number;
    };
  };
}

export class VyroScraper implements CampaignScraper {
  readonly site = 'vyro' as const;
  readonly siteName = SITE_META.vyro.name;

  private readonly maxPages = 5;

  async scrape(): Promise<Campaign[]> {
    const campaigns = new Map<string, Campaign>();

    for (let page = 1; page <= this.maxPages; page++) {
      const url = page === 1 ? 'https://vyro.com/campaigns' : `https://vyro.com/campaigns?page=${page}`;
      const html = await fetchText(url);
      const parsed = this.parseHtml(html);

      for (const c of parsed.campaigns) {
        if (!campaigns.has(c.externalId)) {
          campaigns.set(c.externalId, c);
        }
      }

      if (page >= parsed.totalPages || parsed.campaigns.length === 0) break;
    }

    return Array.from(campaigns.values()).sort((a, b) => {
      const ta = a.launchedAt ? Date.parse(a.launchedAt) : 0;
      const tb = b.launchedAt ? Date.parse(b.launchedAt) : 0;
      return tb - ta;
    });
  }

  parseHtml(html: string): { campaigns: Campaign[]; totalPages: number } {
    const rsc = extractNextFlightPayload(html);
    if (!rsc) return { campaigns: [], totalPages: 1 };

    const marker = '"initialPage":';
    const idx = rsc.indexOf(marker);
    if (idx === -1) return { campaigns: [], totalPages: 1 };

    const jsonStr = extractBalancedJson(rsc, idx + marker.length);
    if (!jsonStr) return { campaigns: [], totalPages: 1 };

    let pageData: VyroInitialPage;
    try {
      pageData = JSON.parse(jsonStr) as VyroInitialPage;
    } catch {
      return { campaigns: [], totalPages: 1 };
    }

    const totalPages = pageData.meta?.page?.totalPages ?? 1;
    const campaigns: Campaign[] = [];

    for (const raw of pageData.data ?? []) {
      const id = unescapeRscString(raw.id);
      const title = unescapeRscString(raw.name)?.trim();
      if (!id || !title) continue;
      if (raw.status?.id && raw.status.id !== 'active') continue;
      if (raw.isLocked) continue;

      const budgetTotalUsd = toNumber(raw.budget?.value);
      const budgetSpentUsd = toNumber(raw.budget?.spent);
      const budgetRemainingUsd = toNumber(raw.budget?.remaining);
      if (budgetRemainingUsd !== null && budgetRemainingUsd <= 0) continue;

      const progressPercent =
        budgetTotalUsd !== null && budgetTotalUsd > 0 && budgetSpentUsd !== null
          ? Math.min(100, Number(((budgetSpentUsd / budgetTotalUsd) * 100).toFixed(2)))
          : null;

      const model = unescapeRscString(raw.payoutModel?.model)?.toUpperCase() ?? 'CPM';
      const cpmUsd = toNumber(raw.headlineRate ?? raw.payoutModel?.payRate);
      const payoutType = model === 'CPM' || cpmUsd !== null ? 'cpm' : 'unknown';

      let payoutLabel: string;
      if (cpmUsd !== null) {
        const prefix = raw.headlineRateIsRange ? 'Up to ' : '';
        payoutLabel = `${prefix}${formatUsd(cpmUsd, 2)} / 1K views`;
      } else {
        payoutLabel = model || 'See campaign brief';
      }

      const slug = unescapeRscString(raw.slug);
      const url = slug
        ? `https://app.vyro.com/campaigns?c=${encodeURIComponent(slug)}`
        : 'https://vyro.com/campaigns';

      const hashtags = [
        ...(raw.requirements?.text?.hashtags ?? []),
        ...(raw.requirements?.text?.ftcDisclosureHashtags ?? []),
      ]
        .map((t) => unescapeRscString(t))
        .filter((t): t is string => Boolean(t));

      const descParts: string[] = [];
      if (hashtags.length > 0) {
        descParts.push(`Required tags: ${hashtags.join(' ')}`);
      }
      if (raw.endDate) {
        const end = new Date(raw.endDate);
        if (!Number.isNaN(end.getTime())) {
          descParts.push(`Ends: ${end.toISOString().slice(0, 10)}`);
        }
      }

      campaigns.push({
        uid: `${this.site}:${id}`,
        site: this.site,
        siteName: this.siteName,
        externalId: id,
        title,
        brand: unescapeRscString(raw.workspace?.name),
        url,
        thumbnailUrl: unescapeRscString(raw.workspace?.image),
        description: truncate(descParts.join(' • '), 280) || null,
        category: formatEnumLabel(raw.type) ?? 'Clipping',
        payoutType,
        cpmUsd,
        payoutLabel,
        budgetTotalUsd,
        budgetRemainingUsd,
        progressPercent,
        platforms: normalizePlatformList(raw.targeting?.platforms),
        minViews: toNumber(raw.requirements?.minViewsPerClip),
        maxPayoutUsd: null,
        requiresApplication: false,
        metaBadge: raw.targeting?.languages?.length
          ? `Lang: ${raw.targeting.languages.map((l) => l.toUpperCase()).join(', ')}`
          : null,
        launchedAt: unescapeRscString(raw.startDate) ?? unescapeRscString(raw.createdAt),
      });
    }

    return { campaigns, totalPages };
  }
}
