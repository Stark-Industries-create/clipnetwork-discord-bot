import { SITE_META, type Campaign } from '../types.js';
import {
  formatCompactNumber,
  formatUsd,
  normalizePlatformList,
  toNumber,
} from '../utils/format.js';
import { fetchJson } from '../utils/http.js';
import type { CampaignScraper } from './types.js';

interface RawClip2EarnCampaign {
  id?: string;
  slug?: string;
  logoUrl?: string | null;
  title?: string;
  subtitle?: string | null;
  rateUSDPer1K?: number | null;
  paid?: number | null;
  pending?: number | null;
  available?: number | null;
  total?: number | null;
  typeLabel?: string | null;
  platforms?: unknown;
  views?: number | null;
  targetViews?: number | null;
  currency?: string | null;
  paymentType?: string | null;
  basePaymentAmount?: number | null;
  status?: string | null;
  creatorsCount?: number | null;
  createdAt?: string | null;
}

interface Clip2EarnApiResponse {
  campaigns?: RawClip2EarnCampaign[];
}

// Conservative approximate conversion to USD for non-USD regional campaigns on Clip2Earn
// so min_cpm / min_budget filters and USD displays stay accurate.
const APPROX_USD_RATE: Record<string, number> = {
  USD: 1,
  EUR: 1.08,
  GBP: 1.27,
  TND: 0.32,
  CAD: 0.72,
  AUD: 0.65,
  MAD: 0.1,
};

function toApproxUsd(amount: number | null, currency: string): number | null {
  if (amount === null) return null;
  const rate = APPROX_USD_RATE[currency.toUpperCase()] ?? 1;
  return Number((amount * rate).toFixed(2));
}

export class Clip2EarnScraper implements CampaignScraper {
  readonly site = 'clip2earn' as const;
  readonly siteName = SITE_META.clip2earn.name;

  private readonly endpoint = 'https://www.clip2earn.money/api/campaigns/public?limit=100';

  async scrape(): Promise<Campaign[]> {
    const data = await fetchJson<Clip2EarnApiResponse>(this.endpoint, {
      headers: {
        Referer: 'https://www.clip2earn.money/en/explore',
      },
    });

    const out: Campaign[] = [];
    for (const raw of data.campaigns ?? []) {
      const id = raw.id?.trim();
      const title = raw.title?.trim();
      if (!id || !title) continue;

      // Filter out Clip2Earn's synthetic "ghost-*" Confidential placeholders
      if (id.startsWith('ghost-') || title.toLowerCase() === 'confidential') continue;
      if (raw.status && raw.status.toUpperCase() !== 'ACTIVE') continue;

      const currency = (raw.currency || 'USD').toUpperCase();
      const rawAvailable = toNumber(raw.available);
      const rawTotal = toNumber(raw.total);
      const rawRate = toNumber(raw.rateUSDPer1K);
      const rawBase = toNumber(raw.basePaymentAmount);

      if (rawAvailable !== null && rawAvailable <= 0) continue;

      const budgetTotalUsd = toApproxUsd(rawTotal, currency);
      const budgetRemainingUsd = toApproxUsd(rawAvailable, currency);
      const progressPercent =
        rawTotal !== null && rawTotal > 0 && rawAvailable !== null
          ? Math.min(100, Math.max(0, Number((((rawTotal - rawAvailable) / rawTotal) * 100).toFixed(2))))
          : null;

      const paymentType = (raw.paymentType || '').toUpperCase();
      const cpmUsd =
        paymentType === 'BASE_ONLY'
          ? null
          : toApproxUsd(rawRate, currency);
      const baseUsd = toApproxUsd(rawBase, currency);

      let payoutType: Campaign['payoutType'] = 'unknown';
      let payoutLabel = 'See campaign brief';
      if (paymentType === 'BASE_ONLY' && baseUsd !== null && baseUsd > 0) {
        payoutType = 'fixed';
        payoutLabel =
          currency === 'USD'
            ? `${formatUsd(baseUsd, 2)} / post`
            : `~${formatUsd(baseUsd, 2)} / post (${rawBase} ${currency})`;
      } else if (cpmUsd !== null && cpmUsd > 0) {
        payoutType = 'cpm';
        payoutLabel =
          currency === 'USD'
            ? `${formatUsd(cpmUsd, 2)} / 1K views`
            : `~${formatUsd(cpmUsd, 2)} / 1K (${rawRate} ${currency})`;
      }

      const slug = raw.slug?.trim();
      const url = slug
        ? `https://www.clip2earn.money/en/campaigns/${encodeURIComponent(slug)}`
        : 'https://www.clip2earn.money/en/explore';

      const metaParts: string[] = [];
      if (currency !== 'USD') metaParts.push(`Currency: ${currency}`);
      if (typeof raw.creatorsCount === 'number' && raw.creatorsCount > 0) {
        metaParts.push(`${raw.creatorsCount} creators`);
      }
      if (typeof raw.views === 'number' && raw.views > 0) {
        metaParts.push(`${formatCompactNumber(raw.views)} views`);
      }

      out.push({
        uid: `${this.site}:${id}`,
        site: this.site,
        siteName: this.siteName,
        externalId: id,
        title,
        brand: raw.subtitle?.trim() || null,
        url,
        thumbnailUrl: raw.logoUrl && !raw.logoUrl.includes('dummyimage.com') ? raw.logoUrl : null,
        description: null,
        category: raw.typeLabel?.trim() || 'Clipping',
        payoutType,
        cpmUsd,
        payoutLabel,
        budgetTotalUsd,
        budgetRemainingUsd,
        progressPercent,
        platforms: normalizePlatformList(raw.platforms),
        minViews: null,
        maxPayoutUsd: null,
        requiresApplication: title.includes('🔒'),
        metaBadge: metaParts.length > 0 ? metaParts.join(' • ') : null,
        launchedAt: raw.createdAt || null,
      });
    }

    return out;
  }
}
