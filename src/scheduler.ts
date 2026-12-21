import { ActivityType, type Client, type TextBasedChannel } from 'discord.js';
import type { BotConfig } from './config.js';
import {
  buildAdminHealthAlertEmbed,
  buildCampaignActionRow,
  buildCampaignEmbed,
  buildCampaignEventEmbed,
  buildDigestActionRow,
  buildDigestEmbed,
} from './discord/embeds.js';
import { runScrapers } from './scrapers/index.js';
import type { CampaignScraper } from './scrapers/types.js';
import type { LicensingService } from './services/licensing.js';
import type { CampaignStore } from './storage/store.js';
import type {
  Campaign,
  CampaignEvent,
  ChannelRoute,
  ScraperResult,
  SiteId,
} from './types.js';
import { matchesFilter, sortCampaignsNewestFirst } from './utils/filter.js';

const POST_DELAY_MS = 1_200;
const MAX_INDIVIDUAL_PINGS = 3;
const DELIVERY_TICK_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSendableChannel(channel: unknown): channel is TextBasedChannel & {
  send: (options: unknown) => Promise<unknown>;
} {
  return Boolean(channel && typeof (channel as { send?: unknown }).send === 'function');
}

export interface PollCycleSummary {
  results: ScraperResult[];
  campaigns: Campaign[];
  events: CampaignEvent[];
  totalFetched: number;
  newlyDiscoveredGlobal: number;
  postedCount: number;
  queuedCount: number;
  seededChannels: number;
  skippedReason?: string;
}

export class CampaignScheduler {
  private pollTimer: NodeJS.Timeout | null = null;
  private deliveryTimer: NodeJS.Timeout | null = null;
  private isPolling = false;
  private isDraining = false;

  constructor(
    private readonly client: Client,
    private readonly config: BotConfig,
    private readonly scrapers: Map<SiteId, CampaignScraper>,
    private readonly store: CampaignStore,
    private readonly licensing: LicensingService,
  ) {}

  start(): void {
    if (this.pollTimer) return;
    const intervalMs = this.config.pollIntervalMinutes * 60 * 1000;

    setTimeout(() => {
      void this.runCycle({ postToChannels: true }).catch((err) => {
        console.error('[Scheduler] Initial poll error:', err);
      });
    }, 2_000);

    this.pollTimer = setInterval(() => {
      void this.runCycle({ postToChannels: true }).catch((err) => {
        console.error('[Scheduler] Scheduled poll error:', err);
      });
    }, intervalMs);

    this.deliveryTimer = setInterval(() => {
      void this.tickDelayedAndDigests().catch((err) => {
        console.error('[Scheduler] Delivery/digest tick error:', err);
      });
    }, DELIVERY_TICK_MS);

    console.log(
      `[Scheduler] Started polling every ${this.config.pollIntervalMinutes} min + 30s delay/digest ticker.`,
    );
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.deliveryTimer) {
      clearInterval(this.deliveryTimer);
      this.deliveryTimer = null;
    }
    console.log('[Scheduler] Stopped.');
  }

  private resolveActiveRoutes(): ChannelRoute[] {
    const saved = this.store.getAllRoutes();
    if (saved.length > 0) {
      return saved
        .filter((r) => !r.paused)
        .map((r) => this.licensing.applyLimitsToRoute(r));
    }

    if (this.config.defaultChannelId) {
      const fallback: ChannelRoute = {
        guildId: this.config.discordGuildId ?? 'default',
        channelId: this.config.defaultChannelId,
        label: 'Main',
        pingRoleIds: this.config.defaultPingRoleIds,
        enabledSites: this.config.enabledSites,
        minCpmUsd: this.config.defaultMinCpmUsd,
        minBudgetUsd: this.config.defaultMinBudgetUsd,
        platforms: this.config.defaultPlatforms,
        delayMinutes: 0,
        footerCta: null,
        showEarningsEstimate: true,
        alertRestocks: true,
        alertAlmostFull: true,
        paused: false,
        updatedAt: new Date().toISOString(),
      };
      return [this.licensing.applyLimitsToRoute(fallback)];
    }

    return [];
  }

  private getSitesToScrape(routes: ChannelRoute[], explicitSites?: SiteId[]): SiteId[] {
    if (explicitSites && explicitSites.length > 0) {
      return explicitSites;
    }

    const siteSet = new Set<SiteId>(this.config.enabledSites);
    for (const route of routes) {
      for (const s of route.enabledSites) {
        siteSet.add(s);
      }
    }

    if (this.config.customFeedUrls.length === 0) {
      siteSet.delete('custom');
    }

    return Array.from(siteSet);
  }

  async runCycle(options: { sites?: SiteId[]; postToChannels?: boolean } = {}): Promise<PollCycleSummary> {
    if (this.isPolling) {
      return {
        results: [],
        campaigns: [],
        events: [],
        totalFetched: 0,
        newlyDiscoveredGlobal: 0,
        postedCount: 0,
        queuedCount: 0,
        seededChannels: 0,
        skippedReason: 'A scrape cycle is already in progress.',
      };
    }

    this.isPolling = true;
    try {
      const routes = this.resolveActiveRoutes();
      const sites = this.getSitesToScrape(routes, options.sites);

      console.log(`[Scheduler] Scraping ${sites.length} site(s): ${sites.join(', ')}...`);
      const results = await runScrapers(this.scrapers, sites);

      const allCampaigns: Campaign[] = [];
      const allEvents: CampaignEvent[] = [];
      let newlyDiscoveredGlobal = 0;

      for (const result of results) {
        if (result.error) {
          console.warn(`[Scraper:${result.site}] Failed (${result.durationMs}ms): ${result.error}`);
          const health = this.store.recordScrapeRun({
            site: result.site,
            durationMs: result.durationMs,
            fetchedCount: 0,
            newCount: 0,
            error: result.error,
          });
          // Notify #bot-logs on 2nd consecutive error and every 6 errors thereafter
          if (health.consecutiveErrors === 2 || (health.consecutiveErrors > 2 && (health.consecutiveErrors - 2) % 6 === 0)) {
            await this.notifyAdminHealth(result.site, result.error, health.consecutiveErrors, false);
          }
          continue;
        }

        const { newlyDiscovered, events } = this.store.upsertCampaigns(result.campaigns);
        newlyDiscoveredGlobal += newlyDiscovered.length;
        allCampaigns.push(...result.campaigns);
        allEvents.push(...events);

        const health = this.store.recordScrapeRun({
          site: result.site,
          durationMs: result.durationMs,
          fetchedCount: result.campaigns.length,
          newCount: newlyDiscovered.length,
          error: null,
        });

        if (health.recoveredFromError) {
          await this.notifyAdminHealth(result.site, null, 0, true);
        }

        console.log(
          `[Scraper:${result.site}] Fetched ${result.campaigns.length} active (${newlyDiscovered.length} new, ${events.length} events) in ${result.durationMs}ms.`,
        );
      }

      let postedCount = 0;
      let queuedCount = 0;
      let seededChannels = 0;

      if (options.postToChannels !== false && allCampaigns.length > 0 && routes.length > 0) {
        for (const route of routes) {
          const outcome = await this.dispatchToRoute(route, allCampaigns);
          postedCount += outcome.posted;
          queuedCount += outcome.queued;
          if (outcome.seeded) seededChannels++;
        }
      }

      // Dispatch restock / CPM bump / 80% full alerts to opted-in routes & DM watchers
      if (options.postToChannels !== false && allEvents.length > 0) {
        await this.dispatchCampaignEvents(allEvents, routes);
      }

      this.updateBotPresence(allCampaigns.length || this.store.getTotalCampaignCount());

      return {
        results,
        campaigns: allCampaigns,
        events: allEvents,
        totalFetched: allCampaigns.length,
        newlyDiscoveredGlobal,
        postedCount,
        queuedCount,
        seededChannels,
      };
    } finally {
      this.isPolling = false;
    }
  }

  private updateBotPresence(liveCount: number): void {
    try {
      const label =
        liveCount > 0
          ? `${liveCount} live campaigns • ${this.config.brandName}`
          : `clipping campaigns • ${this.config.brandName}`;
      this.client.user?.setActivity(label, { type: ActivityType.Watching });
    } catch {
      // Ignore if client is disconnecting
    }
  }

  private async dispatchToRoute(
    route: ChannelRoute,
    scrapedCampaigns: Campaign[],
  ): Promise<{ posted: number; queued: number; seeded: boolean }> {
    const channel = await this.client.channels.fetch(route.channelId).catch((err) => {
      console.error(`[Discord] Could not fetch channel ${route.channelId}:`, err);
      return null;
    });

    if (!isSendableChannel(channel)) {
      console.warn(`[Discord] Channel ${route.channelId} is missing or not text-sendable.`);
      return { posted: 0, queued: 0, seeded: false };
    }

    const matching = scrapedCampaigns.filter((c) =>
      matchesFilter(c, {
        sites: route.enabledSites,
        platforms: route.platforms,
        minCpmUsd: route.minCpmUsd,
        minBudgetUsd: route.minBudgetUsd,
      }),
    );

    const hasHistory = this.store.hasChannelHistory(route.channelId);

    // First-run seeding to prevent dumping 200+ existing campaigns into a fresh channel
    if (!hasHistory && this.config.seedOnFirstRun) {
      const sortedNewest = sortCampaignsNewestFirst(matching);
      const preview = sortedNewest.slice(0, this.config.initialPostCount);
      const previewUids = new Set(preview.map((c) => c.uid));
      const toSeedSilently = scrapedCampaigns
        .map((c) => c.uid)
        .filter((uid) => !previewUids.has(uid));

      let posted = 0;
      if (preview.length > 0) {
        try {
          await channel.send({
            content: `**${route.label} Clipping Monitor is live!** Here are the **${preview.length}** latest campaigns (older existing campaigns were indexed silently so your channel isn't flooded):`,
            allowedMentions: { parse: [] },
          });
        } catch (err) {
          console.error(
            `[Discord] Missing permission to send messages in channel ${route.channelId}:`,
            err instanceof Error ? err.message : err,
          );
          return { posted: 0, queued: 0, seeded: false };
        }

        this.store.markPostedToChannel(route.channelId, toSeedSilently);
        await sleep(POST_DELAY_MS);

        for (const campaign of [...preview].reverse()) {
          const sent = await this.sendCampaignMessage(channel, campaign, route, [], false);
          if (sent) {
            this.store.markPostedToChannel(route.channelId, [campaign.uid]);
            posted++;
            await sleep(POST_DELAY_MS);
          }
        }
      } else {
        this.store.markPostedToChannel(route.channelId, toSeedSilently);
      }

      console.log(
        `[Discord] Seeded route "${route.label}" (${route.channelId}): ${toSeedSilently.length} indexed silently, ${posted} previewed.`,
      );
      return { posted, queued: 0, seeded: true };
    }

    // Normal poll: deduplicate against channel history + pending queue
    const unpostedMatching = this.store.getUnpostedForChannel(route.channelId, matching);

    // Mark filtered-out campaigns as seen so relaxing filters later won't back-flood old campaigns
    const unpostedAll = this.store.getUnpostedForChannel(route.channelId, scrapedCampaigns);
    const matchingSet = new Set(unpostedMatching.map((c) => c.uid));
    const filteredOutUids = unpostedAll
      .filter((c) => !matchingSet.has(c.uid))
      .map((c) => c.uid);
    if (filteredOutUids.length > 0) {
      this.store.markPostedToChannel(route.channelId, filteredOutUids);
    }

    if (unpostedMatching.length === 0) {
      return { posted: 0, queued: 0, seeded: false };
    }

    // Delayed route (e.g. Free tier channel with 30-60 min delay)
    if (route.delayMinutes > 0) {
      this.store.enqueueDelayedDeliveries(
        route.guildId,
        route.channelId,
        unpostedMatching.map((c) => c.uid),
        route.delayMinutes,
      );
      console.log(
        `[Discord] Queued ${unpostedMatching.length} campaign(s) for delayed route "${route.label}" (+${route.delayMinutes}m).`,
      );
      return { posted: 0, queued: unpostedMatching.length, seeded: false };
    }

    const posted = await this.postCampaignBatch(channel, route, unpostedMatching);
    return { posted, queued: 0, seeded: false };
  }

  private async postCampaignBatch(
    channel: TextBasedChannel & { send: (options: unknown) => Promise<unknown> },
    route: ChannelRoute,
    campaigns: Campaign[],
  ): Promise<number> {
    const ordered = sortCampaignsNewestFirst(campaigns).reverse();
    const useBatchPingHeader = route.pingRoleIds.length > 0 && ordered.length > MAX_INDIVIDUAL_PINGS;

    if (useBatchPingHeader) {
      const mentions = route.pingRoleIds.map((id) => `<@&${id}>`).join(' ');
      await channel
        .send({
          content: `${mentions} **${ordered.length} new clipping campaigns just dropped!**`,
          allowedMentions: { roles: route.pingRoleIds },
        })
        .catch((err) => console.error(`[Discord] Batch ping header failed:`, err));
      await sleep(POST_DELAY_MS);
    }

    let posted = 0;
    for (const campaign of ordered) {
      const rolePings = useBatchPingHeader ? [] : route.pingRoleIds;
      const sent = await this.sendCampaignMessage(channel, campaign, route, rolePings, true);
      if (sent) {
        this.store.markPostedToChannel(route.channelId, [campaign.uid]);
        posted++;
        await sleep(POST_DELAY_MS);
      }
    }

    return posted;
  }

  private async sendCampaignMessage(
    channel: TextBasedChannel & { send: (options: unknown) => Promise<unknown> },
    campaign: Campaign,
    route: ChannelRoute,
    pingRoleIds: string[],
    isNew: boolean,
  ): Promise<boolean> {
    try {
      const embed = buildCampaignEmbed(campaign, {
        isNew,
        footerCta: route.footerCta,
        showEarningsEstimate: route.showEarningsEstimate,
        referrals: this.config.referrals,
        brandName: this.config.brandName,
      });
      const row = buildCampaignActionRow(campaign, {
        referrals: this.config.referrals,
        includeWatch: true,
        brandName: this.config.brandName,
        brandUrl: this.config.brandUrl,
        showBrandButton: this.config.showBrandButton,
      });
      const content =
        pingRoleIds.length > 0
          ? `${pingRoleIds.map((id) => `<@&${id}>`).join(' ')} New clipping campaign on **${campaign.siteName}**!`
          : undefined;

      await channel.send({
        content,
        embeds: [embed],
        components: row ? [row] : [],
        allowedMentions: pingRoleIds.length > 0 ? { roles: pingRoleIds } : { parse: [] },
      });
      return true;
    } catch (err) {
      console.error(`[Discord] Failed to post campaign ${campaign.uid}:`, err);
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Delayed Queue Drain + Daily Digest Ticker
  // ---------------------------------------------------------------------------

  async tickDelayedAndDigests(): Promise<void> {
    if (this.isDraining) return;
    this.isDraining = true;

    try {
      await this.drainPendingDeliveries();
      await this.checkScheduledDigests();
    } finally {
      this.isDraining = false;
    }
  }

  private async drainPendingDeliveries(): Promise<void> {
    const due = this.store.getDueDeliveries();
    if (due.length === 0) return;

    // Group due items by channelId
    const byChannel = new Map<string, { guildId: string; uids: string[] }>();
    for (const item of due) {
      const entry = byChannel.get(item.channelId) ?? { guildId: item.guildId, uids: [] };
      entry.uids.push(item.campaignUid);
      byChannel.set(item.channelId, entry);
    }

    for (const [channelId, group] of byChannel.entries()) {
      const savedRoute = this.store.getRoute(group.guildId, channelId);
      if (!savedRoute || savedRoute.paused) {
        // Route deleted or paused — clean up stale queue entries if deleted
        if (!savedRoute) {
          for (const uid of group.uids) {
            this.store.removePendingDelivery(channelId, uid);
          }
        }
        continue;
      }

      const route = this.licensing.applyLimitsToRoute(savedRoute);
      const channel = await this.client.channels.fetch(channelId).catch(() => null);
      if (!isSendableChannel(channel)) continue;

      const campaigns: Campaign[] = [];
      for (const uid of group.uids) {
        const c = this.store.getCampaignByUid(uid);
        if (c && !this.store.isPostedToChannel(channelId, uid)) {
          campaigns.push(c);
        } else {
          this.store.removePendingDelivery(channelId, uid);
        }
      }

      if (campaigns.length === 0) continue;

      const ordered = sortCampaignsNewestFirst(campaigns).reverse();
      for (const campaign of ordered) {
        const sent = await this.sendCampaignMessage(
          channel,
          campaign,
          route,
          route.pingRoleIds,
          true,
        );
        if (sent) {
          this.store.markPostedToChannel(channelId, [campaign.uid]);
          this.store.removePendingDelivery(channelId, campaign.uid);
          await sleep(POST_DELAY_MS);
        }
      }
    }
  }

  private async checkScheduledDigests(): Promise<void> {
    const now = new Date();
    const todayUtc = now.toISOString().slice(0, 10);
    const currentHourUtc = now.getUTCHours();

    const extrasList = this.store.getAllGuildExtras();
    const checkedGuilds = new Set<string>();

    for (const extras of extrasList) {
      checkedGuilds.add(extras.guildId);
      if (!extras.digestChannelId) continue;
      if (extras.lastDigestDate === todayUtc) continue;
      if (currentHourUtc < extras.digestHourUtc) continue;

      const posted = await this.sendDailyDigest(extras.digestChannelId);
      if (posted) {
        this.store.saveGuildExtras({
          ...extras,
          lastDigestDate: todayUtc,
        });
      }
    }

    // Fallback to .env DIGEST_CHANNEL_ID if not saved in guild_extras yet
    if (
      this.config.digestChannelId &&
      this.config.discordGuildId &&
      !checkedGuilds.has(this.config.discordGuildId) &&
      currentHourUtc >= this.config.digestHourUtc
    ) {
      const posted = await this.sendDailyDigest(this.config.digestChannelId);
      if (posted) {
        this.store.saveGuildExtras({
          guildId: this.config.discordGuildId,
          adminLogChannelId: this.config.adminLogChannelId,
          digestChannelId: this.config.digestChannelId,
          digestHourUtc: this.config.digestHourUtc,
          lastDigestDate: todayUtc,
        });
      }
    }
  }

  async sendDailyDigest(channelId: string, upgradeCta?: string | null): Promise<boolean> {
    const topCampaigns = this.store.getTopPayingCampaigns(5);
    if (topCampaigns.length === 0) return false;

    const channel = await this.client.channels.fetch(channelId).catch(() => null);
    if (!isSendableChannel(channel)) return false;

    try {
      const embed = buildDigestEmbed({
        campaigns: topCampaigns,
        brandName: this.config.brandName,
        referrals: this.config.referrals,
        upgradeCta,
      });
      const row = this.config.showBrandButton
        ? buildDigestActionRow(this.config.brandName, this.config.brandUrl)
        : null;
      await channel.send({
        embeds: [embed],
        components: row ? [row] : [],
        allowedMentions: { parse: [] },
      });
      return true;
    } catch (err) {
      console.error(`[Discord] Failed to send daily digest to ${channelId}:`, err);
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Campaign Events (Restocks / CPM Raises / 80% Full) & Watchers DM Alerts
  // ---------------------------------------------------------------------------

  private async dispatchCampaignEvents(
    events: CampaignEvent[],
    routes: ChannelRoute[],
  ): Promise<void> {
    for (const event of events) {
      const embed = buildCampaignEventEmbed(
        event,
        this.config.referrals,
        this.config.brandName,
      );
      const row = buildCampaignActionRow(event.campaign, {
        referrals: this.config.referrals,
        includeWatch: true,
        brandName: this.config.brandName,
        brandUrl: this.config.brandUrl,
        showBrandButton: this.config.showBrandButton,
      });

      // 1. Post to opted-in instant routes
      for (const route of routes) {
        if (route.delayMinutes > 0) continue; // Restock/80% urgency alerts are for instant/VIP routes
        const wantsEvent =
          event.type === 'almost_full' ? route.alertAlmostFull : route.alertRestocks;
        if (!wantsEvent) continue;

        const matches = matchesFilter(event.campaign, {
          sites: route.enabledSites,
          platforms: route.platforms,
          minCpmUsd: route.minCpmUsd,
          minBudgetUsd: route.minBudgetUsd,
        });
        if (!matches) continue;

        const channel = await this.client.channels.fetch(route.channelId).catch(() => null);
        if (!isSendableChannel(channel)) continue;

        const mentions =
          route.pingRoleIds.length > 0
            ? `${route.pingRoleIds.map((id) => `<@&${id}>`).join(' ')} `
            : '';

        await channel
          .send({
            content: `${mentions}${event.summary}`,
            embeds: [embed],
            components: row ? [row] : [],
            allowedMentions:
              route.pingRoleIds.length > 0 ? { roles: route.pingRoleIds } : { parse: [] },
          })
          .catch((err) => console.error(`[Discord] Event post failed:`, err));

        await sleep(POST_DELAY_MS);
      }

      // 2. DM all users watching this campaign
      const watcherIds = this.store.getWatchersForCampaign(event.campaign.uid);
      for (const userId of watcherIds) {
        try {
          const user = await this.client.users.fetch(userId);
          await user.send({
            content: `🔔 **Watched Campaign Update:** ${event.summary}`,
            embeds: [embed],
            components: row ? [row] : [],
          });
        } catch {
          // User has DMs disabled or left shared servers — ignore quietly
        }
        await sleep(400);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Private #bot-logs Admin Health Monitor
  // ---------------------------------------------------------------------------

  private async notifyAdminHealth(
    site: SiteId,
    error: string | null,
    consecutiveErrors: number,
    recovered: boolean,
  ): Promise<void> {
    const channelIds = new Set<string>();
    if (this.config.adminLogChannelId) channelIds.add(this.config.adminLogChannelId);
    for (const extras of this.store.getAllGuildExtras()) {
      if (extras.adminLogChannelId) channelIds.add(extras.adminLogChannelId);
    }

    if (channelIds.size === 0) return;

    const embed = buildAdminHealthAlertEmbed({
      site,
      error,
      consecutiveErrors,
      recovered,
    });

    for (const channelId of channelIds) {
      const channel = await this.client.channels.fetch(channelId).catch(() => null);
      if (!isSendableChannel(channel)) continue;
      await channel
        .send({ embeds: [embed], allowedMentions: { parse: [] } })
        .catch(() => {});
    }
  }
}
