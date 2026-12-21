export const ALL_SITES = [
  'content_rewards',
  'clipster',
  'reach',
  'vyro',
  'vues',
  'metaclip',
  'clipflip',
  'ssemble',
  'clip2earn',
  'elev8or',
  'custom',
] as const;

export type SiteId = (typeof ALL_SITES)[number];

export const ALL_PLATFORMS = ['tiktok', 'instagram', 'youtube', 'x'] as const;
export type SocialPlatform = (typeof ALL_PLATFORMS)[number];

export type PayoutType = 'cpm' | 'pool' | 'fixed' | 'unknown';
export type ServerTier = 'free' | 'pro';
export type CampaignEventType = 'budget_restocked' | 'cpm_increased' | 'almost_full';

export interface SiteMeta {
  id: SiteId;
  name: string;
  shortName: string;
  color: number;
  homepageUrl: string;
}

export const SITE_META: Record<SiteId, SiteMeta> = {
  content_rewards: {
    id: 'content_rewards',
    name: 'Content Rewards (Whop)',
    shortName: 'Content Rewards',
    color: 0xfa4616,
    homepageUrl: 'https://contentrewards.com/c/discover/clipping',
  },
  clipster: {
    id: 'clipster',
    name: 'Clipster',
    shortName: 'Clipster',
    color: 0x7c3aed,
    homepageUrl: 'https://www.clipster.com/discover',
  },
  reach: {
    id: 'reach',
    name: 'Reach Clipping',
    shortName: 'Reach',
    color: 0x3b82f6,
    homepageUrl: 'https://reachclipping.whop.site/campaigns',
  },
  vyro: {
    id: 'vyro',
    name: 'Vyro',
    shortName: 'Vyro',
    color: 0x10b981,
    homepageUrl: 'https://vyro.com/campaigns',
  },
  vues: {
    id: 'vues',
    name: 'Vues',
    shortName: 'Vues',
    color: 0x0ea5e9,
    homepageUrl: 'https://vues.app/campaigns',
  },
  metaclip: {
    id: 'metaclip',
    name: 'MetaClip',
    shortName: 'MetaClip',
    color: 0x8b5cf6,
    homepageUrl: 'https://metaclip.app/',
  },
  clipflip: {
    id: 'clipflip',
    name: 'ClipFlip',
    shortName: 'ClipFlip',
    color: 0x84cc16,
    homepageUrl: 'https://www.clipflip.io/campaigns',
  },
  ssemble: {
    id: 'ssemble',
    name: 'Ssemble Clip Rewards',
    shortName: 'Ssemble',
    color: 0xec4899,
    homepageUrl: 'https://www.ssemble.com/clip-rewards',
  },
  clip2earn: {
    id: 'clip2earn',
    name: 'Clip2Earn',
    shortName: 'Clip2Earn',
    color: 0xeab308,
    homepageUrl: 'https://www.clip2earn.money/en/explore',
  },
  elev8or: {
    id: 'elev8or',
    name: 'Elev8or Bounties',
    shortName: 'Elev8or',
    color: 0xf97316,
    homepageUrl: 'https://www.elev8or.io/discover',
  },
  custom: {
    id: 'custom',
    name: 'Custom Feed',
    shortName: 'Custom',
    color: 0xf59e0b,
    homepageUrl: 'https://example.com',
  },
};

export interface Campaign {
  /** Composite deduplication ID: `${site}:${externalId}` */
  uid: string;
  site: SiteId;
  siteName: string;
  externalId: string;
  title: string;
  brand: string | null;
  url: string;
  thumbnailUrl: string | null;
  description: string | null;
  category: string | null;
  payoutType: PayoutType;
  /** Rate per 1,000 views in USD, when applicable */
  cpmUsd: number | null;
  /** Human-readable payout rate label (e.g. "$2.00 / 1K views") */
  payoutLabel: string;
  /** Total campaign budget in USD */
  budgetTotalUsd: number | null;
  /** Remaining campaign budget in USD */
  budgetRemainingUsd: number | null;
  /** Budget utilization percentage (0-100) */
  progressPercent: number | null;
  /** Eligible social platforms */
  platforms: SocialPlatform[];
  /** Minimum views required per clip to qualify for payout */
  minViews: number | null;
  /** Maximum payout per submission or creator in USD */
  maxPayoutUsd: number | null;
  /** Whether creator approval/application is required */
  requiresApplication: boolean;
  /** Optional platform-specific badge/summary text */
  metaBadge: string | null;
  /** ISO-8601 launch/created timestamp if reported by the source */
  launchedAt: string | null;
}

export interface CampaignFilter {
  sites?: SiteId[];
  platforms?: SocialPlatform[];
  minCpmUsd?: number;
  minBudgetUsd?: number;
  search?: string;
}

export interface ChannelRoute {
  guildId: string;
  channelId: string;
  label: string;
  pingRoleIds: string[];
  enabledSites: SiteId[];
  minCpmUsd: number;
  minBudgetUsd: number;
  platforms: SocialPlatform[];
  /** Delay in minutes before posting newly discovered campaigns (0 = instant VIP, 30-60 = Free delayed) */
  delayMinutes: number;
  /** Optional CTA text appended in the embed footer */
  footerCta: string | null;
  /** Whether to show quick earnings estimates (100K / 500K / 1M views) */
  showEarningsEstimate: boolean;
  /** Whether to post budget restock / CPM increase alerts to this channel */
  alertRestocks: boolean;
  /** Whether to post 80% spent ("last chance") alerts to this channel */
  alertAlmostFull: boolean;
  paused: boolean;
  updatedAt: string;
}

/** Backwards-compatible alias for single-route helpers */
export type ChannelSettings = ChannelRoute;

export interface CampaignEvent {
  eventKey: string;
  type: CampaignEventType;
  campaign: Campaign;
  summary: string;
  previousValue: number | null;
  currentValue: number | null;
}

export interface PendingDelivery {
  channelId: string;
  guildId: string;
  campaignUid: string;
  deliverAfter: string;
}

export interface GuildExtras {
  guildId: string;
  adminLogChannelId: string | null;
  digestChannelId: string | null;
  digestHourUtc: number;
  lastDigestDate: string | null;
  updatedAt: string;
}

export interface ServerLicense {
  guildId: string;
  tier: ServerTier;
  source: 'owner' | 'license_key' | 'discord_sku' | 'whop' | 'free';
  licenseKey: string | null;
  expiresAt: string | null;
  updatedAt: string;
}

export interface SponsoredPostRecord {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string | null;
  brand: string;
  title: string;
  url: string;
  payoutLabel: string;
  budgetLabel: string | null;
  ctaLabel: string;
  createdBy: string;
  createdAt: string;
  totalClicks: number;
  uniqueClicks: number;
}

export interface AffiliateTool {
  name: string;
  category: string;
  description: string;
  url: string;
  badge?: string;
}

export interface ScraperResult {
  site: SiteId;
  siteName: string;
  campaigns: Campaign[];
  durationMs: number;
  error?: string;
}

export interface ScrapeRunRecord {
  site: SiteId;
  lastRunAt: string;
  durationMs: number;
  fetchedCount: number;
  newCount: number;
  consecutiveErrors: number;
  error: string | null;
}
