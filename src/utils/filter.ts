import type { Campaign, CampaignFilter } from '../types.js';

export function matchesFilter(campaign: Campaign, filter: CampaignFilter): boolean {
  if (filter.sites && filter.sites.length > 0 && !filter.sites.includes(campaign.site)) {
    return false;
  }

  if (filter.platforms && filter.platforms.length > 0) {
    // If campaign lists platforms, at least one must overlap; if campaign has no platform tags, only match when unfiltered
    if (campaign.platforms.length === 0) return false;
    const hasMatch = campaign.platforms.some((p) => filter.platforms!.includes(p));
    if (!hasMatch) return false;
  }

  if (filter.minCpmUsd !== undefined && filter.minCpmUsd > 0) {
    if (campaign.cpmUsd === null || campaign.cpmUsd < filter.minCpmUsd) {
      return false;
    }
  }

  if (filter.minBudgetUsd !== undefined && filter.minBudgetUsd > 0) {
    const effectiveBudget = campaign.budgetRemainingUsd ?? campaign.budgetTotalUsd;
    if (effectiveBudget === null || effectiveBudget < filter.minBudgetUsd) {
      return false;
    }
  }

  if (filter.search && filter.search.trim() !== '') {
    const needle = filter.search.trim().toLowerCase();
    const haystack = [
      campaign.title,
      campaign.brand ?? '',
      campaign.category ?? '',
      campaign.description ?? '',
      campaign.metaBadge ?? '',
      campaign.siteName,
    ]
      .join(' ')
      .toLowerCase();

    if (!haystack.includes(needle)) {
      return false;
    }
  }

  return true;
}

export function sortCampaignsNewestFirst(campaigns: Campaign[]): Campaign[] {
  return [...campaigns].sort((a, b) => {
    const ta = a.launchedAt ? Date.parse(a.launchedAt) : 0;
    const tb = b.launchedAt ? Date.parse(b.launchedAt) : 0;
    if (tb !== ta) return tb - ta;
    const cpmA = a.cpmUsd ?? -1;
    const cpmB = b.cpmUsd ?? -1;
    if (cpmB !== cpmA) return cpmB - cpmA;
    return a.title.localeCompare(b.title);
  });
}
