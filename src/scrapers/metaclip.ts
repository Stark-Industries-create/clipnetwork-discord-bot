import { SITE_META, type Campaign } from '../types.js';
import {
  formatCompactNumber,
  formatUsd,
  normalizePlatformList,
  toNumber,
} from '../utils/format.js';
import { fetchText } from '../utils/http.js';
import {
  extractBalancedJson,
  extractNextFlightPayload,
  findEnclosingObjectStart,
  unescapeRscString,
} from '../utils/nextRsc.js';
import type { CampaignScraper } from './types.js';

interface RawMetaClipCampaign {
  id?: string;
  name?: string;
  organizationName?: string | null;
  gameTitle?: string | null;
  slug?: string;
  thumbnailUrl?: string | null;
  gameLogo?: string | null;
  organizationLogo?: string | null;
  platforms?: unknown;
  language?: string | null;
  payType?: string | null;
  payoutRate?: number | null;
  usdPerGbp?: number | null;
  currency?: string | null;
  totalBudget?: number | null;
  budgetRemaining?: number | null;
  completionPercentage?: number | null;
  acceptingSubmissions?: boolean;
  daysRemaining?: number | null;
  startDate?: string | null;
  totalSubmissions?: number | null;
  totalViews?: number | null;
  maxPayout?: number | null;
  genre?: string | null;
}

export class MetaClipScraper implements CampaignScraper {
  readonly site = 'metaclip' as const;
  readonly siteName = SITE_META.metaclip.name;

  async scrape(): Promise<Campaign[]> {
    const html = await fetchText('https://metaclip.app/');
    return this.parseHtml(html);
  }

  parseHtml(html: string): Campaign[] {
    const rsc = extractNextFlightPayload(html);
    if (!rsc) return [];

    const campaigns = new Map<string, Campaign>();
    const marker = '"payType":"per-view"';
    let pos = 0;

    while (true) {
      const idx = rsc.indexOf(marker, pos);
      if (idx === -1) break;
      pos = idx + marker.length;

      const objStart = findEnclosingObjectStart(rsc, idx);
      if (objStart === -1) continue;

      const jsonStr = extractBalancedJson(rsc, objStart);
      if (!jsonStr) continue;

      let raw: RawMetaClipCampaign;
      try {
        raw = JSON.parse(jsonStr) as RawMetaClipCampaign;
      } catch {
        continue;
      }

      const id = unescapeRscString(raw.id);
      const name = unescapeRscString(raw.name)?.trim();
      const slug = unescapeRscString(raw.slug)?.trim();
      if (!id || !name || !slug) continue;
      if (campaigns.has(id)) continue;
      if (raw.acceptingSubmissions === false) continue;

      const fx =
        raw.currency?.toLowerCase() === 'gbp' &&
        typeof raw.usdPerGbp === 'number' &&
        raw.usdPerGbp > 0
          ? raw.usdPerGbp
          : 1;

      const rawCpm = toNumber(raw.payoutRate);
      const rawTotal = toNumber(raw.totalBudget);
      const rawRemaining = toNumber(raw.budgetRemaining);
      const rawMaxPayout = toNumber(raw.maxPayout);

      const cpmUsd = rawCpm !== null ? Number((rawCpm * fx).toFixed(2)) : null;
      const budgetTotalUsd = rawTotal !== null ? Number((rawTotal * fx).toFixed(2)) : null;
      const budgetRemainingUsd =
        rawRemaining !== null ? Math.max(0, Number((rawRemaining * fx).toFixed(2))) : null;
      const maxPayoutUsd = rawMaxPayout !== null ? Number((rawMaxPayout * fx).toFixed(2)) : null;

      if (budgetRemainingUsd !== null && budgetRemainingUsd <= 0) continue;

      const progressPercent = toNumber(raw.completionPercentage);
      if (progressPercent !== null && progressPercent >= 100) continue;

      const metaParts: string[] = [];
      if (raw.genre) metaParts.push(raw.genre);
      if (typeof raw.totalViews === 'number' && raw.totalViews > 0) {
        metaParts.push(`${formatCompactNumber(raw.totalViews)} views`);
      }
      if (typeof raw.daysRemaining === 'number' && raw.daysRemaining > 0) {
        metaParts.push(`${raw.daysRemaining}d left`);
      }

      campaigns.set(id, {
        uid: `${this.site}:${id}`,
        site: this.site,
        siteName: this.siteName,
        externalId: id,
        title: `${name} — Clipping Campaign`,
        brand: unescapeRscString(raw.organizationName) ?? unescapeRscString(raw.gameTitle),
        url: `https://metaclip.app/campaigns/${encodeURIComponent(slug)}`,
        thumbnailUrl:
          unescapeRscString(raw.thumbnailUrl) ??
          unescapeRscString(raw.gameLogo) ??
          unescapeRscString(raw.organizationLogo),
        description: raw.language ? `Roblox / Gaming clipping campaign (${raw.language}).` : null,
        category: unescapeRscString(raw.genre) ?? 'Gaming',
        payoutType: cpmUsd !== null ? 'cpm' : 'unknown',
        cpmUsd,
        payoutLabel: cpmUsd !== null ? `${formatUsd(cpmUsd, 2)} / 1K views` : 'See brief',
        budgetTotalUsd,
        budgetRemainingUsd,
        progressPercent,
        platforms: normalizePlatformList(raw.platforms),
        minViews: null,
        maxPayoutUsd,
        requiresApplication: false,
        metaBadge: metaParts.length > 0 ? metaParts.join(' • ') : null,
        launchedAt: unescapeRscString(raw.startDate),
      });
    }

    return Array.from(campaigns.values()).sort((a, b) => {
      const ta = a.launchedAt ? Date.parse(a.launchedAt) : 0;
      const tb = b.launchedAt ? Date.parse(b.launchedAt) : 0;
      return tb - ta;
    });
  }
}
