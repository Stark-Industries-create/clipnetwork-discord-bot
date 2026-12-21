import type { BotConfig } from '../config.js';
import type { CampaignStore } from '../storage/store.js';
import type { ChannelRoute, ServerLicense, ServerTier } from '../types.js';

export interface TierLimits {
  tier: ServerTier;
  maxRoutes: number;
  minDelayMinutes: number;
  maxSites: number;
  allowCustomFilters: boolean;
  allowRestockAlerts: boolean;
  allowRolePings: boolean;
  forceBrandFooter: boolean;
}

const FREE_LIMITS: TierLimits = {
  tier: 'free',
  maxRoutes: 1,
  minDelayMinutes: 30,
  maxSites: 2,
  allowCustomFilters: false,
  allowRestockAlerts: false,
  allowRolePings: false,
  forceBrandFooter: true,
};

const PRO_LIMITS: TierLimits = {
  tier: 'pro',
  maxRoutes: 25,
  minDelayMinutes: 0,
  maxSites: 20,
  allowCustomFilters: true,
  allowRestockAlerts: true,
  allowRolePings: true,
  forceBrandFooter: false,
};

export class LicensingService {
  constructor(
    private readonly config: BotConfig,
    private readonly store: CampaignStore,
  ) {}

  isBotOwner(userId: string): boolean {
    return this.config.botOwnerIds.includes(userId);
  }

  resolveGuildTier(guildId: string, hasDiscordSkuEntitlement = false): {
    tier: ServerTier;
    source: ServerLicense['source'];
    expiresAt: string | null;
    limits: TierLimits;
  } {
    // When SAAS_MODE=false (personal community mode), every configured guild gets full Pro features
    if (!this.config.saasMode || this.config.proGuildIds.includes(guildId)) {
      return { tier: 'pro', source: 'owner', expiresAt: null, limits: PRO_LIMITS };
    }

    if (hasDiscordSkuEntitlement) {
      return { tier: 'pro', source: 'discord_sku', expiresAt: null, limits: PRO_LIMITS };
    }

    const stored = this.store.getServerLicense(guildId);
    if (stored && stored.tier === 'pro') {
      const notExpired = !stored.expiresAt || Date.parse(stored.expiresAt) > Date.now();
      if (notExpired) {
        return {
          tier: 'pro',
          source: stored.source,
          expiresAt: stored.expiresAt,
          limits: PRO_LIMITS,
        };
      }
    }

    return { tier: 'free', source: 'free', expiresAt: null, limits: FREE_LIMITS };
  }

  /**
   * Applies SaaS tier guardrails to an outgoing route when SAAS_MODE=true on a Free server.
   */
  applyLimitsToRoute(route: ChannelRoute): ChannelRoute {
    const { limits } = this.resolveGuildTier(route.guildId);
    if (limits.tier === 'pro') return route;

    return {
      ...route,
      delayMinutes: Math.max(route.delayMinutes, limits.minDelayMinutes),
      enabledSites: route.enabledSites.slice(0, limits.maxSites),
      minCpmUsd: 0,
      minBudgetUsd: 0,
      platforms: [],
      pingRoleIds: [],
      alertRestocks: false,
      alertAlmostFull: false,
      footerCta: `Powered by ${this.config.brandName} • Upgrade to Pro for instant alerts & filters`,
    };
  }

  /**
   * Validates either a locally generated CLIP-* key or (when WHOP_API_KEY is configured)
   * a Whop membership license key against Whop's official API.
   */
  async activateKey(
    guildId: string,
    key: string,
  ): Promise<{ ok: true; source: ServerLicense['source']; expiresAt: string | null } | { ok: false; reason: string }> {
    const trimmed = key.trim();
    if (!trimmed) return { ok: false, reason: 'Please provide a license key.' };

    // 1. Check local owner-generated keys first
    if (trimmed.toUpperCase().startsWith('CLIP-')) {
      const res = this.store.redeemLocalLicenseKey(trimmed, guildId);
      if (res.ok) {
        return { ok: true, source: 'license_key', expiresAt: res.expiresAt };
      }
      return res;
    }

    // 2. Otherwise check Whop API if configured
    if (this.config.whopApiKey) {
      try {
        const res = await fetch(
          `https://api.whop.com/api/v2/memberships/${encodeURIComponent(trimmed)}/validate_license`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.config.whopApiKey}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({ metadata: { discord_guild_id: guildId } }),
            signal: AbortSignal.timeout(12_000),
          },
        );

        if (!res.ok) {
          return { ok: false, reason: `Whop license validation failed (HTTP ${res.status}).` };
        }

        const data = (await res.json()) as {
          valid?: boolean;
          status?: string;
          renewal_period_end?: number | string | null;
        };

        if (data.valid === false || (data.status && !['active', 'trialing', 'completed'].includes(data.status))) {
          return { ok: false, reason: 'Whop license is not active.' };
        }

        let expiresAt: string | null = null;
        if (typeof data.renewal_period_end === 'number') {
          expiresAt = new Date(data.renewal_period_end * 1000).toISOString();
        } else if (typeof data.renewal_period_end === 'string') {
          const parsed = Date.parse(data.renewal_period_end);
          if (!Number.isNaN(parsed)) expiresAt = new Date(parsed).toISOString();
        }

        this.store.saveServerLicense({
          guildId,
          tier: 'pro',
          source: 'whop',
          licenseKey: trimmed,
          expiresAt,
        });

        return { ok: true, source: 'whop', expiresAt };
      } catch (err) {
        return {
          ok: false,
          reason: `Could not reach Whop API: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return {
      ok: false,
      reason: 'Unrecognized license key format. Use a `CLIP-...` key or configure `WHOP_API_KEY` for Whop keys.',
    };
  }
}
