import 'dotenv/config';
import { z } from 'zod';
import { ALL_PLATFORMS, ALL_SITES, type SiteId, type SocialPlatform } from './types.js';

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

const DEFAULT_ACTIVE_SITES: SiteId[] = [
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
];

function parseSites(value: string | undefined): SiteId[] {
  if (!value || value.trim() === '') {
    return [...DEFAULT_ACTIVE_SITES];
  }
  const allowed = new Set<string>(ALL_SITES);
  const parsed = value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is SiteId => allowed.has(s));
  return parsed.length > 0 ? Array.from(new Set(parsed)) : [...DEFAULT_ACTIVE_SITES];
}

function parsePlatforms(value: string | undefined): SocialPlatform[] {
  if (!value || value.trim() === '') return [];
  const allowed = new Set<string>(ALL_PLATFORMS);
  return Array.from(
    new Set(
      value
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is SocialPlatform => allowed.has(s)),
    ),
  );
}

function parseUrls(value: string | undefined): string[] {
  if (!value || value.trim() === '') return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => {
      try {
        const u = new URL(s);
        return u.protocol === 'http:' || u.protocol === 'https:';
      } catch {
        return false;
      }
    });
}

function parseSnowflakes(value: string | undefined): string[] {
  if (!value || value.trim() === '') return [];
  return Array.from(
    new Set(
      value
        .split(/[,\s]+/)
        .map((s) => s.replace(/[<@&>!#]/g, '').trim())
        .filter((s) => /^\d{5,30}$/.test(s)),
    ),
  );
}

export interface ReferralParams {
  content_rewards?: string;
  clipster?: string;
  reach?: string;
  vyro?: string;
  vues?: string;
  metaclip?: string;
  clipflip?: string;
  ssemble?: string;
  clip2earn?: string;
  elev8or?: string;
}

export interface ScraperConfig {
  enabledSites: SiteId[];
  contentRewardsIncludeUgc: boolean;
  customFeedUrls: string[];
  databasePath: string;
}

export interface BotConfig extends ScraperConfig {
  discordToken: string;
  discordClientId: string;
  discordGuildId: string | null;
  defaultChannelId: string | null;
  defaultPingRoleIds: string[];
  adminLogChannelId: string | null;
  digestChannelId: string | null;
  digestHourUtc: number;
  pollIntervalMinutes: number;
  seedOnFirstRun: boolean;
  initialPostCount: number;
  defaultMinCpmUsd: number;
  defaultMinBudgetUsd: number;
  defaultPlatforms: SocialPlatform[];
  /** Brand name & website URL shown on embeds, digests, and onboarding cards */
  brandName: string;
  brandUrl: string;
  showBrandButton: boolean;
  /** Enable Free vs Pro SaaS tier limits for external servers */
  saasMode: boolean;
  /** Discord user IDs allowed to generate/grant Pro licenses */
  botOwnerIds: string[];
  /** Guild IDs always treated as Pro */
  proGuildIds: string[];
  /** Optional Discord App Subscription SKU ID for native Pro unlock */
  discordProSkuId: string | null;
  /** Optional Whop API key for validating Whop Pro license keys */
  whopApiKey: string | null;
  /** Optional referral query params appended to outgoing campaign URLs (e.g. "ref=clipnetwork") */
  referrals: ReferralParams;
  /** Optional path to affiliate tools catalog JSON */
  toolsConfigPath: string;
}

export function loadScraperConfig(): ScraperConfig {
  const customFeedUrls = parseUrls(process.env.CUSTOM_FEED_URLS);
  const enabledSites = parseSites(process.env.ENABLED_SITES);
  if (customFeedUrls.length > 0 && !enabledSites.includes('custom')) {
    enabledSites.push('custom');
  }

  return {
    enabledSites,
    contentRewardsIncludeUgc: parseBool(process.env.CONTENT_REWARDS_INCLUDE_UGC, true),
    customFeedUrls,
    databasePath: process.env.DATABASE_PATH?.trim() || './data/campaigns.db',
  };
}

const botEnvSchema = z.object({
  DISCORD_TOKEN: z.string().min(10, 'DISCORD_TOKEN is required in your .env file'),
  DISCORD_CLIENT_ID: z.string().min(5, 'DISCORD_CLIENT_ID is required in your .env file'),
  DISCORD_GUILD_ID: z.string().optional(),
  DISCORD_CHANNEL_ID: z.string().optional(),
  DISCORD_PING_ROLE_ID: z.string().optional(),
  DISCORD_PING_ROLE_IDS: z.string().optional(),
  ADMIN_LOG_CHANNEL_ID: z.string().optional(),
  DIGEST_CHANNEL_ID: z.string().optional(),
  DIGEST_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(14),
  POLL_INTERVAL_MINUTES: z.coerce.number().min(1).max(1440).default(10),
  INITIAL_POST_COUNT: z.coerce.number().min(0).max(20).default(3),
  MIN_CPM: z.coerce.number().min(0).default(0),
  MIN_BUDGET: z.coerce.number().min(0).default(0),
  BRAND_NAME: z.string().optional(),
  BRAND_URL: z.string().optional(),
  BOT_OWNER_IDS: z.string().optional(),
  PRO_GUILD_IDS: z.string().optional(),
  DISCORD_PRO_SKU_ID: z.string().optional(),
  WHOP_API_KEY: z.string().optional(),
  REF_CONTENT_REWARDS: z.string().optional(),
  REF_CLIPSTER: z.string().optional(),
  REF_REACH: z.string().optional(),
  REF_VYRO: z.string().optional(),
  REF_VUES: z.string().optional(),
  REF_METACLIP: z.string().optional(),
  REF_CLIPFLIP: z.string().optional(),
  REF_SSEMBLE: z.string().optional(),
  REF_CLIP2EARN: z.string().optional(),
  REF_ELEV8OR: z.string().optional(),
  TOOLS_CONFIG_PATH: z.string().optional(),
});

export function loadBotConfig(): BotConfig {
  const parsed = botEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(
      `Invalid environment configuration:\n${issues}\n\nCopy .env.example to .env and fill in your Discord credentials.`,
    );
  }

  const scraperConfig = loadScraperConfig();
  const guildId = parsed.data.DISCORD_GUILD_ID?.trim() || null;
  const proGuildIds = parseSnowflakes(parsed.data.PRO_GUILD_IDS);
  if (guildId && !proGuildIds.includes(guildId)) {
    proGuildIds.push(guildId);
  }

  return {
    ...scraperConfig,
    discordToken: parsed.data.DISCORD_TOKEN.trim(),
    discordClientId: parsed.data.DISCORD_CLIENT_ID.trim(),
    discordGuildId: guildId,
    defaultChannelId: parsed.data.DISCORD_CHANNEL_ID?.trim() || null,
    defaultPingRoleIds: parseSnowflakes(
      parsed.data.DISCORD_PING_ROLE_IDS || parsed.data.DISCORD_PING_ROLE_ID,
    ),
    adminLogChannelId: parsed.data.ADMIN_LOG_CHANNEL_ID?.trim() || null,
    digestChannelId: parsed.data.DIGEST_CHANNEL_ID?.trim() || null,
    digestHourUtc: parsed.data.DIGEST_HOUR_UTC,
    pollIntervalMinutes: parsed.data.POLL_INTERVAL_MINUTES,
    seedOnFirstRun: parseBool(process.env.SEED_ON_FIRST_RUN, true),
    initialPostCount: parsed.data.INITIAL_POST_COUNT,
    defaultMinCpmUsd: parsed.data.MIN_CPM,
    defaultMinBudgetUsd: parsed.data.MIN_BUDGET,
    defaultPlatforms: parsePlatforms(process.env.FILTER_PLATFORMS),
    brandName: parsed.data.BRAND_NAME?.trim() || 'clipnetwork.io',
    brandUrl: parsed.data.BRAND_URL?.trim() || 'https://clipnetwork.io',
    showBrandButton: parseBool(process.env.SHOW_BRAND_BUTTON, true),
    saasMode: parseBool(process.env.SAAS_MODE, false),
    botOwnerIds: parseSnowflakes(parsed.data.BOT_OWNER_IDS),
    proGuildIds,
    discordProSkuId: parsed.data.DISCORD_PRO_SKU_ID?.trim() || null,
    whopApiKey: parsed.data.WHOP_API_KEY?.trim() || null,
    referrals: {
      content_rewards: parsed.data.REF_CONTENT_REWARDS?.trim() || undefined,
      clipster: parsed.data.REF_CLIPSTER?.trim() || undefined,
      reach: parsed.data.REF_REACH?.trim() || undefined,
      vyro: parsed.data.REF_VYRO?.trim() || undefined,
      vues: parsed.data.REF_VUES?.trim() || undefined,
      metaclip: parsed.data.REF_METACLIP?.trim() || undefined,
      clipflip: parsed.data.REF_CLIPFLIP?.trim() || undefined,
      ssemble: parsed.data.REF_SSEMBLE?.trim() || undefined,
      clip2earn: parsed.data.REF_CLIP2EARN?.trim() || undefined,
      elev8or: parsed.data.REF_ELEV8OR?.trim() || undefined,
    },
    toolsConfigPath: parsed.data.TOOLS_CONFIG_PATH?.trim() || './config/tools.json',
  };
}
