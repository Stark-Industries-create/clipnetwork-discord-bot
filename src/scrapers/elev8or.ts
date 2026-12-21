import { SITE_META, type Campaign } from '../types.js';
import {
  formatEnumLabel,
  formatUsd,
  normalizePlatformList,
  toNumber,
  truncate,
} from '../utils/format.js';
import type { CampaignScraper } from './types.js';

interface RawElev8orBounty {
  id?: string;
  name?: string;
  brief?: string | null;
  status?: string | null;
  platforms?: unknown;
  thumbnail_url?: string | null;
  created_at?: string | null;
  campaign_type_tag?: string | null;
  budget_total_usd_cents?: number | null;
  budget_spent_usd_cents?: number | null;
  performance_rate_usd_cents?: number | null;
  performance_rate_value?: number | null;
  max_payout_usd_cents?: number | null;
  flat_fee_bonus_usd_cents?: number | null;
  access_type?: string | null;
  brand?: {
    name?: string;
  };
}

export class Elev8orScraper implements CampaignScraper {
  readonly site = 'elev8or' as const;
  readonly siteName = SITE_META.elev8or.name;

  private readonly endpoint = 'https://www.elev8or.io/api/campaigns/bounty/list';

  async scrape(): Promise<Campaign[]> {
    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://www.elev8or.io',
        Referer: 'https://www.elev8or.io/discover',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText} for ${this.endpoint}`);
    }

    const data = (await res.json()) as
      | RawElev8orBounty[]
      | { campaigns?: RawElev8orBounty[]; data?: RawElev8orBounty[]; bounties?: RawElev8orBounty[] };

    const list = Array.isArray(data)
      ? data
      : (data.campaigns ?? data.data ?? data.bounties ?? []);

    const out: Campaign[] = [];
    for (const raw of list) {
      const id = raw.id?.trim();
      const name = raw.name?.trim();
      if (!id || !name) continue;
      if (raw.status && raw.status.toLowerCase() !== 'active') continue;

      const rateCents = toNumber(raw.performance_rate_usd_cents);
      const rateViews = toNumber(raw.performance_rate_value) ?? 1_000;
      const cpmUsd =
        rateCents !== null && rateCents > 0 && rateViews > 0
          ? Number(((rateCents / 100) * (1_000 / rateViews)).toFixed(2))
          : null;

      const flatBonusCents = toNumber(raw.flat_fee_bonus_usd_cents);
      const flatBonusUsd = flatBonusCents && flatBonusCents > 0 ? flatBonusCents / 100 : null;

      const totalCents = toNumber(raw.budget_total_usd_cents);
      const spentCents = toNumber(raw.budget_spent_usd_cents) ?? 0;
      const budgetTotalUsd = totalCents !== null ? Number((totalCents / 100).toFixed(2)) : null;
      const budgetRemainingUsd =
        totalCents !== null
          ? Math.max(0, Number(((totalCents - spentCents) / 100).toFixed(2)))
          : null;

      if (budgetRemainingUsd !== null && budgetRemainingUsd <= 0) continue;

      const progressPercent =
        totalCents !== null && totalCents > 0
          ? Math.min(100, Number(((spentCents / totalCents) * 100).toFixed(2)))
          : null;

      const maxPayoutCents = toNumber(raw.max_payout_usd_cents);
      const maxPayoutUsd = maxPayoutCents && maxPayoutCents > 0 ? maxPayoutCents / 100 : null;

      let payoutLabel = 'See brief';
      if (cpmUsd !== null && flatBonusUsd !== null) {
        payoutLabel = `${formatUsd(flatBonusUsd, 2)}/post + ${formatUsd(cpmUsd, 2)} / 1K views`;
      } else if (cpmUsd !== null) {
        payoutLabel = `${formatUsd(cpmUsd, 2)} / 1K views`;
      } else if (flatBonusUsd !== null) {
        payoutLabel = `${formatUsd(flatBonusUsd, 2)} / post`;
      }

      out.push({
        uid: `${this.site}:${id}`,
        site: this.site,
        siteName: this.siteName,
        externalId: id,
        title: name,
        brand: raw.brand?.name?.trim() || null,
        url: `https://collabs.elev8or.io/campaigns/bounty/${encodeURIComponent(id)}`,
        thumbnailUrl: raw.thumbnail_url || null,
        description: truncate(raw.brief, 280) || null,
        category: formatEnumLabel(raw.campaign_type_tag) ?? 'Clipping',
        payoutType: cpmUsd !== null ? 'cpm' : flatBonusUsd !== null ? 'fixed' : 'unknown',
        cpmUsd,
        payoutLabel,
        budgetTotalUsd,
        budgetRemainingUsd,
        progressPercent,
        platforms: normalizePlatformList(raw.platforms),
        minViews: null,
        maxPayoutUsd,
        requiresApplication: raw.access_type !== undefined && raw.access_type !== 'open',
        metaBadge: raw.access_type === 'open' ? 'Open Bounty' : null,
        launchedAt: raw.created_at || null,
      });
    }

    return out.sort((a, b) => {
      const ta = a.launchedAt ? Date.parse(a.launchedAt) : 0;
      const tb = b.launchedAt ? Date.parse(b.launchedAt) : 0;
      return tb - ta;
    });
  }
}
