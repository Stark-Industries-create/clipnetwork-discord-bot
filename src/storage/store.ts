import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Campaign,
  CampaignEvent,
  CampaignFilter,
  ChannelRoute,
  GuildExtras,
  PendingDelivery,
  ScrapeRunRecord,
  ServerLicense,
  ServerTier,
  SiteId,
  SocialPlatform,
  SponsoredPostRecord,
} from '../types.js';
import { matchesFilter, sortCampaignsNewestFirst } from '../utils/filter.js';
import { formatUsd } from '../utils/format.js';

interface CampaignRow {
  payload_json: string;
  first_seen_at: string;
}

interface RouteRow {
  guild_id: string;
  channel_id: string;
  label: string;
  ping_role_ids_json: string;
  enabled_sites_json: string;
  min_cpm_usd: number;
  min_budget_usd: number;
  platforms_json: string;
  delay_minutes: number;
  footer_cta: string | null;
  show_earnings_estimate: number;
  alert_restocks: number;
  alert_almost_full: number;
  paused: number;
  updated_at: string;
}

interface ScrapeRunRow {
  site: SiteId;
  last_run_at: string;
  duration_ms: number;
  fetched_count: number;
  new_count: number;
  consecutive_errors: number;
  error: string | null;
}

interface GuildExtrasRow {
  guild_id: string;
  admin_log_channel_id: string | null;
  digest_channel_id: string | null;
  digest_hour_utc: number;
  last_digest_date: string | null;
  updated_at: string;
}

interface ServerLicenseRow {
  guild_id: string;
  tier: ServerTier;
  source: ServerLicense['source'];
  license_key: string | null;
  expires_at: string | null;
  updated_at: string;
}

interface SponsoredRow {
  id: string;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  brand: string;
  title: string;
  url: string;
  payout_label: string;
  budget_label: string | null;
  cta_label: string;
  created_by: string;
  created_at: string;
  total_clicks: number;
  unique_clicks: number;
}

export class CampaignStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(path.resolve(dbPath));
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS campaigns (
        uid TEXT PRIMARY KEY,
        site TEXT NOT NULL,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        brand TEXT,
        url TEXT NOT NULL,
        cpm_usd REAL,
        budget_total_usd REAL,
        budget_remaining_usd REAL,
        platforms_json TEXT NOT NULL,
        launched_at TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_campaigns_site ON campaigns(site);
      CREATE INDEX IF NOT EXISTS idx_campaigns_launched_at ON campaigns(launched_at DESC);

      CREATE TABLE IF NOT EXISTS posted_campaigns (
        channel_id TEXT NOT NULL,
        campaign_uid TEXT NOT NULL,
        posted_at TEXT NOT NULL,
        PRIMARY KEY (channel_id, campaign_uid)
      );

      CREATE INDEX IF NOT EXISTS idx_posted_channel ON posted_campaigns(channel_id);

      CREATE TABLE IF NOT EXISTS channel_routes (
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT 'Main',
        ping_role_ids_json TEXT NOT NULL DEFAULT '[]',
        enabled_sites_json TEXT NOT NULL,
        min_cpm_usd REAL NOT NULL DEFAULT 0,
        min_budget_usd REAL NOT NULL DEFAULT 0,
        platforms_json TEXT NOT NULL DEFAULT '[]',
        delay_minutes INTEGER NOT NULL DEFAULT 0,
        footer_cta TEXT,
        show_earnings_estimate INTEGER NOT NULL DEFAULT 1,
        alert_restocks INTEGER NOT NULL DEFAULT 1,
        alert_almost_full INTEGER NOT NULL DEFAULT 1,
        paused INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, channel_id)
      );

      CREATE TABLE IF NOT EXISTS pending_deliveries (
        channel_id TEXT NOT NULL,
        guild_id TEXT NOT NULL,
        campaign_uid TEXT NOT NULL,
        deliver_after TEXT NOT NULL,
        PRIMARY KEY (channel_id, campaign_uid)
      );

      CREATE INDEX IF NOT EXISTS idx_pending_deliver_after ON pending_deliveries(deliver_after);

      CREATE TABLE IF NOT EXISTS campaign_events (
        event_key TEXT PRIMARY KEY,
        campaign_uid TEXT NOT NULL,
        event_type TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS campaign_watchers (
        user_id TEXT NOT NULL,
        campaign_uid TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, campaign_uid)
      );

      CREATE INDEX IF NOT EXISTS idx_watchers_campaign ON campaign_watchers(campaign_uid);

      CREATE TABLE IF NOT EXISTS guild_extras (
        guild_id TEXT PRIMARY KEY,
        admin_log_channel_id TEXT,
        digest_channel_id TEXT,
        digest_hour_utc INTEGER NOT NULL DEFAULT 14,
        last_digest_date TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS server_licenses (
        guild_id TEXT PRIMARY KEY,
        tier TEXT NOT NULL DEFAULT 'free',
        source TEXT NOT NULL DEFAULT 'free',
        license_key TEXT,
        expires_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS license_keys (
        key TEXT PRIMARY KEY,
        duration_days INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        redeemed_by_guild TEXT,
        redeemed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS sponsored_posts (
        id TEXT PRIMARY KEY,
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT,
        brand TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        payout_label TEXT NOT NULL,
        budget_label TEXT,
        cta_label TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sponsored_clicks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sponsored_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        clicked_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sponsored_clicks_post ON sponsored_clicks(sponsored_id);

      CREATE TABLE IF NOT EXISTS scrape_runs (
        site TEXT PRIMARY KEY,
        last_run_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        fetched_count INTEGER NOT NULL,
        new_count INTEGER NOT NULL,
        consecutive_errors INTEGER NOT NULL DEFAULT 0,
        error TEXT
      );
    `);

    this.runMigrations();
  }

  private runMigrations(): void {
    // Add consecutive_errors column to older scrape_runs tables if missing
    const scrapeCols = this.db.prepare('PRAGMA table_info(scrape_runs)').all() as Array<{ name: string }>;
    if (!scrapeCols.some((c) => c.name === 'consecutive_errors')) {
      this.db.exec('ALTER TABLE scrape_runs ADD COLUMN consecutive_errors INTEGER NOT NULL DEFAULT 0;');
    }

    // Migrate legacy single-channel guild_settings rows into channel_routes
    const legacyTable = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'guild_settings'")
      .get();
    if (legacyTable) {
      const legacyRows = this.db.prepare('SELECT * FROM guild_settings').all() as Array<{
        guild_id: string;
        channel_id: string;
        ping_role_id: string | null;
        enabled_sites_json: string;
        min_cpm_usd: number;
        min_budget_usd: number;
        platforms_json: string;
        paused: number;
        updated_at: string;
      }>;

      const insertRoute = this.db.prepare(`
        INSERT OR IGNORE INTO channel_routes (
          guild_id, channel_id, label, ping_role_ids_json, enabled_sites_json,
          min_cpm_usd, min_budget_usd, platforms_json, delay_minutes, footer_cta,
          show_earnings_estimate, alert_restocks, alert_almost_full, paused, updated_at
        ) VALUES (?, ?, 'Main', ?, ?, ?, ?, ?, 0, NULL, 1, 1, 1, ?, ?)
      `);

      for (const row of legacyRows) {
        const roles = this.parseStoredRoleIds(row.ping_role_id);
        insertRoute.run(
          row.guild_id,
          row.channel_id,
          JSON.stringify(roles),
          row.enabled_sites_json,
          row.min_cpm_usd,
          row.min_budget_usd,
          row.platforms_json,
          row.paused,
          row.updated_at,
        );
      }
    }
  }

  close(): void {
    this.db.close();
  }

  // ---------------------------------------------------------------------------
  // Campaigns & Event Detection (Restocks, CPM Raises, 80% Almost Full)
  // ---------------------------------------------------------------------------

  upsertCampaigns(campaigns: Campaign[]): { newlyDiscovered: Campaign[]; events: CampaignEvent[] } {
    const now = new Date().toISOString();
    const selectStmt = this.db.prepare('SELECT payload_json FROM campaigns WHERE uid = ?');
    const eventExistsStmt = this.db.prepare('SELECT 1 FROM campaign_events WHERE event_key = ?');
    const insertEventStmt = this.db.prepare(
      'INSERT OR IGNORE INTO campaign_events (event_key, campaign_uid, event_type, created_at) VALUES (?, ?, ?, ?)',
    );
    const upsertStmt = this.db.prepare(`
      INSERT INTO campaigns (
        uid, site, external_id, title, brand, url,
        cpm_usd, budget_total_usd, budget_remaining_usd,
        platforms_json, launched_at, first_seen_at, last_seen_at, payload_json
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?
      )
      ON CONFLICT(uid) DO UPDATE SET
        title = excluded.title,
        brand = excluded.brand,
        url = excluded.url,
        cpm_usd = excluded.cpm_usd,
        budget_total_usd = excluded.budget_total_usd,
        budget_remaining_usd = excluded.budget_remaining_usd,
        platforms_json = excluded.platforms_json,
        launched_at = COALESCE(excluded.launched_at, campaigns.launched_at),
        last_seen_at = excluded.last_seen_at,
        payload_json = excluded.payload_json
    `);

    const newlyDiscovered: Campaign[] = [];
    const events: CampaignEvent[] = [];

    this.db.exec('BEGIN');
    try {
      for (const next of campaigns) {
        const prevRow = selectStmt.get(next.uid) as { payload_json: string } | undefined;
        if (!prevRow) {
          newlyDiscovered.push(next);
        } else {
          try {
            const prev = JSON.parse(prevRow.payload_json) as Campaign;
            const detected = this.detectCampaignEvents(prev, next);
            for (const ev of detected) {
              if (!eventExistsStmt.get(ev.eventKey)) {
                insertEventStmt.run(ev.eventKey, next.uid, ev.type, now);
                events.push(ev);
              }
            }
          } catch {
            // Ignore corrupt prior payload
          }
        }

        upsertStmt.run(
          next.uid,
          next.site,
          next.externalId,
          next.title,
          next.brand,
          next.url,
          next.cpmUsd,
          next.budgetTotalUsd,
          next.budgetRemainingUsd,
          JSON.stringify(next.platforms),
          next.launchedAt,
          now,
          now,
          JSON.stringify(next),
        );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return { newlyDiscovered, events };
  }

  private detectCampaignEvents(prev: Campaign, next: Campaign): CampaignEvent[] {
    const out: CampaignEvent[] = [];

    // 1. Budget restocked / increased meaningfully (+$250 or +10% total budget)
    if (
      prev.budgetTotalUsd !== null &&
      next.budgetTotalUsd !== null &&
      next.budgetTotalUsd >= prev.budgetTotalUsd + Math.max(250, prev.budgetTotalUsd * 0.1)
    ) {
      out.push({
        eventKey: `restock:${next.uid}:${Math.round(next.budgetTotalUsd)}`,
        type: 'budget_restocked',
        campaign: next,
        summary: `Budget restocked from **${formatUsd(prev.budgetTotalUsd)}** → **${formatUsd(next.budgetTotalUsd)}**!`,
        previousValue: prev.budgetTotalUsd,
        currentValue: next.budgetTotalUsd,
      });
    }

    // 2. CPM raised (+$0.10 or more per 1K views)
    if (prev.cpmUsd !== null && next.cpmUsd !== null && next.cpmUsd >= prev.cpmUsd + 0.1) {
      out.push({
        eventKey: `cpm_up:${next.uid}:${next.cpmUsd.toFixed(2)}`,
        type: 'cpm_increased',
        campaign: next,
        summary: `Payout bumped from **${formatUsd(prev.cpmUsd, 2)}/1K** → **${formatUsd(next.cpmUsd, 2)}/1K**!`,
        previousValue: prev.cpmUsd,
        currentValue: next.cpmUsd,
      });
    }

    // 3. Almost full: crossed 80% budget spent
    if (
      prev.progressPercent !== null &&
      next.progressPercent !== null &&
      prev.progressPercent < 80 &&
      next.progressPercent >= 80 &&
      next.progressPercent < 100
    ) {
      const leftText =
        next.budgetRemainingUsd !== null ? ` (${formatUsd(next.budgetRemainingUsd)} left)` : '';
      out.push({
        eventKey: `almost_full:80:${next.uid}`,
        type: 'almost_full',
        campaign: next,
        summary: `Budget is now **${next.progressPercent.toFixed(0)}% spent**${leftText} — last chance to submit clips!`,
        previousValue: prev.progressPercent,
        currentValue: next.progressPercent,
      });
    }

    return out;
  }

  getCampaignByUid(uid: string): Campaign | null {
    const row = this.db
      .prepare('SELECT payload_json FROM campaigns WHERE uid = ?')
      .get(uid) as { payload_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.payload_json) as Campaign;
    } catch {
      return null;
    }
  }

  queryCampaigns(filter: CampaignFilter = {}, limit?: number): Campaign[] {
    const rows = this.db
      .prepare('SELECT payload_json, first_seen_at FROM campaigns ORDER BY COALESCE(launched_at, first_seen_at) DESC')
      .all() as unknown as CampaignRow[];

    const parsed: Campaign[] = [];
    for (const row of rows) {
      try {
        const campaign = JSON.parse(row.payload_json) as Campaign;
        if (matchesFilter(campaign, filter)) {
          parsed.push(campaign);
        }
      } catch {
        // Skip corrupt rows
      }
    }

    const sorted = sortCampaignsNewestFirst(parsed);
    return limit && limit > 0 ? sorted.slice(0, limit) : sorted;
  }

  getTopPayingCampaigns(limit = 5): Campaign[] {
    const all = this.queryCampaigns();
    return all
      .filter((c) => c.cpmUsd !== null && c.cpmUsd > 0 && (c.progressPercent === null || c.progressPercent < 95))
      .sort((a, b) => {
        const cpmDiff = (b.cpmUsd ?? 0) - (a.cpmUsd ?? 0);
        if (cpmDiff !== 0) return cpmDiff;
        return (b.budgetRemainingUsd ?? b.budgetTotalUsd ?? 0) - (a.budgetRemainingUsd ?? a.budgetTotalUsd ?? 0);
      })
      .slice(0, limit);
  }

  getCampaignCountsBySite(): Record<string, number> {
    const rows = this.db
      .prepare('SELECT site, COUNT(*) AS cnt FROM campaigns GROUP BY site')
      .all() as Array<{ site: string; cnt: number }>;
    const counts: Record<string, number> = {};
    for (const row of rows) {
      counts[row.site] = Number(row.cnt);
    }
    return counts;
  }

  getTotalCampaignCount(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM campaigns').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  // ---------------------------------------------------------------------------
  // Per-Channel Deduplication & Persistent Delay Queue
  // ---------------------------------------------------------------------------

  hasChannelHistory(channelId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM posted_campaigns WHERE channel_id = ? LIMIT 1')
      .get(channelId);
    return Boolean(row);
  }

  isPostedToChannel(channelId: string, campaignUid: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM posted_campaigns WHERE channel_id = ? AND campaign_uid = ?')
      .get(channelId, campaignUid);
    return Boolean(row);
  }

  getUnpostedForChannel(channelId: string, campaigns: Campaign[]): Campaign[] {
    if (campaigns.length === 0) return [];
    const postedRows = this.db
      .prepare('SELECT campaign_uid FROM posted_campaigns WHERE channel_id = ?')
      .all(channelId) as Array<{ campaign_uid: string }>;
    const pendingRows = this.db
      .prepare('SELECT campaign_uid FROM pending_deliveries WHERE channel_id = ?')
      .all(channelId) as Array<{ campaign_uid: string }>;

    const excluded = new Set([
      ...postedRows.map((r) => r.campaign_uid),
      ...pendingRows.map((r) => r.campaign_uid),
    ]);
    return campaigns.filter((c) => !excluded.has(c.uid));
  }

  markPostedToChannel(channelId: string, campaignUids: string[]): void {
    if (campaignUids.length === 0) return;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO posted_campaigns (channel_id, campaign_uid, posted_at)
      VALUES (?, ?, ?)
    `);

    this.db.exec('BEGIN');
    try {
      for (const uid of campaignUids) {
        stmt.run(channelId, uid, now);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  enqueueDelayedDeliveries(
    guildId: string,
    channelId: string,
    campaignUids: string[],
    delayMinutes: number,
  ): void {
    if (campaignUids.length === 0) return;
    const deliverAfter = new Date(Date.now() + delayMinutes * 60_000).toISOString();
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO pending_deliveries (channel_id, guild_id, campaign_uid, deliver_after)
      VALUES (?, ?, ?, ?)
    `);

    this.db.exec('BEGIN');
    try {
      for (const uid of campaignUids) {
        stmt.run(channelId, guildId, uid, deliverAfter);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getDueDeliveries(nowIso = new Date().toISOString()): PendingDelivery[] {
    const rows = this.db
      .prepare(
        'SELECT channel_id, guild_id, campaign_uid, deliver_after FROM pending_deliveries WHERE deliver_after <= ? ORDER BY deliver_after ASC LIMIT 100',
      )
      .all(nowIso) as Array<{
      channel_id: string;
      guild_id: string;
      campaign_uid: string;
      deliver_after: string;
    }>;

    return rows.map((r) => ({
      channelId: r.channel_id,
      guildId: r.guild_id,
      campaignUid: r.campaign_uid,
      deliverAfter: r.deliver_after,
    }));
  }

  removePendingDelivery(channelId: string, campaignUid: string): void {
    this.db
      .prepare('DELETE FROM pending_deliveries WHERE channel_id = ? AND campaign_uid = ?')
      .run(channelId, campaignUid);
  }

  getPendingDeliveryCount(channelId?: string): number {
    const row = channelId
      ? (this.db
          .prepare('SELECT COUNT(*) AS cnt FROM pending_deliveries WHERE channel_id = ?')
          .get(channelId) as { cnt: number })
      : (this.db.prepare('SELECT COUNT(*) AS cnt FROM pending_deliveries').get() as { cnt: number });
    return Number(row?.cnt ?? 0);
  }

  // ---------------------------------------------------------------------------
  // Multi-Channel Routing (Free Delayed vs VIP Instant / High-CPM)
  // ---------------------------------------------------------------------------

  getRoutesForGuild(guildId: string): ChannelRoute[] {
    const rows = this.db
      .prepare('SELECT * FROM channel_routes WHERE guild_id = ? ORDER BY delay_minutes ASC, label ASC')
      .all(guildId) as unknown as RouteRow[];
    return rows.map((r) => this.mapRouteRow(r));
  }

  getRoute(guildId: string, channelId: string): ChannelRoute | null {
    const row = this.db
      .prepare('SELECT * FROM channel_routes WHERE guild_id = ? AND channel_id = ?')
      .get(guildId, channelId) as RouteRow | undefined;
    return row ? this.mapRouteRow(row) : null;
  }

  getAllRoutes(): ChannelRoute[] {
    const rows = this.db
      .prepare('SELECT * FROM channel_routes ORDER BY updated_at DESC')
      .all() as unknown as RouteRow[];
    return rows.map((r) => this.mapRouteRow(r));
  }

  saveRoute(route: Omit<ChannelRoute, 'updatedAt'>): ChannelRoute {
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO channel_routes (
          guild_id, channel_id, label, ping_role_ids_json, enabled_sites_json,
          min_cpm_usd, min_budget_usd, platforms_json, delay_minutes, footer_cta,
          show_earnings_estimate, alert_restocks, alert_almost_full, paused, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, channel_id) DO UPDATE SET
          label = excluded.label,
          ping_role_ids_json = excluded.ping_role_ids_json,
          enabled_sites_json = excluded.enabled_sites_json,
          min_cpm_usd = excluded.min_cpm_usd,
          min_budget_usd = excluded.min_budget_usd,
          platforms_json = excluded.platforms_json,
          delay_minutes = excluded.delay_minutes,
          footer_cta = excluded.footer_cta,
          show_earnings_estimate = excluded.show_earnings_estimate,
          alert_restocks = excluded.alert_restocks,
          alert_almost_full = excluded.alert_almost_full,
          paused = excluded.paused,
          updated_at = excluded.updated_at
      `)
      .run(
        route.guildId,
        route.channelId,
        route.label,
        JSON.stringify(route.pingRoleIds),
        JSON.stringify(route.enabledSites),
        route.minCpmUsd,
        route.minBudgetUsd,
        JSON.stringify(route.platforms),
        route.delayMinutes,
        route.footerCta,
        route.showEarningsEstimate ? 1 : 0,
        route.alertRestocks ? 1 : 0,
        route.alertAlmostFull ? 1 : 0,
        route.paused ? 1 : 0,
        updatedAt,
      );

    return { ...route, updatedAt };
  }

  deleteRoute(guildId: string, channelId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM channel_routes WHERE guild_id = ? AND channel_id = ?')
      .run(guildId, channelId);
    this.db.prepare('DELETE FROM pending_deliveries WHERE channel_id = ?').run(channelId);
    return Number(res.changes) > 0;
  }

  // Legacy convenience wrappers pointing at the primary route of a guild
  getChannelSettings(guildId: string): ChannelRoute | null {
    const routes = this.getRoutesForGuild(guildId);
    return routes[0] ?? null;
  }

  saveChannelSettings(settings: Omit<ChannelRoute, 'updatedAt'>): ChannelRoute {
    return this.saveRoute(settings);
  }

  // ---------------------------------------------------------------------------
  // Campaign Watchers (User DM Reminders)
  // ---------------------------------------------------------------------------

  toggleWatcher(userId: string, campaignUid: string): boolean {
    const existing = this.db
      .prepare('SELECT 1 FROM campaign_watchers WHERE user_id = ? AND campaign_uid = ?')
      .get(userId, campaignUid);

    if (existing) {
      this.db
        .prepare('DELETE FROM campaign_watchers WHERE user_id = ? AND campaign_uid = ?')
        .run(userId, campaignUid);
      return false;
    }

    this.db
      .prepare('INSERT INTO campaign_watchers (user_id, campaign_uid, created_at) VALUES (?, ?, ?)')
      .run(userId, campaignUid, new Date().toISOString());
    return true;
  }

  getWatchersForCampaign(campaignUid: string): string[] {
    const rows = this.db
      .prepare('SELECT user_id FROM campaign_watchers WHERE campaign_uid = ?')
      .all(campaignUid) as Array<{ user_id: string }>;
    return rows.map((r) => r.user_id);
  }

  getWatcherCount(campaignUid: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM campaign_watchers WHERE campaign_uid = ?')
      .get(campaignUid) as { cnt: number };
    return Number(row?.cnt ?? 0);
  }

  // ---------------------------------------------------------------------------
  // Guild Extras (Admin #bot-logs & Daily Digest)
  // ---------------------------------------------------------------------------

  getGuildExtras(guildId: string): GuildExtras | null {
    const row = this.db
      .prepare('SELECT * FROM guild_extras WHERE guild_id = ?')
      .get(guildId) as GuildExtrasRow | undefined;
    return row ? this.mapExtrasRow(row) : null;
  }

  getAllGuildExtras(): GuildExtras[] {
    const rows = this.db.prepare('SELECT * FROM guild_extras').all() as unknown as GuildExtrasRow[];
    return rows.map((r) => this.mapExtrasRow(r));
  }

  saveGuildExtras(extras: Omit<GuildExtras, 'updatedAt'>): GuildExtras {
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO guild_extras (
          guild_id, admin_log_channel_id, digest_channel_id, digest_hour_utc, last_digest_date, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET
          admin_log_channel_id = excluded.admin_log_channel_id,
          digest_channel_id = excluded.digest_channel_id,
          digest_hour_utc = excluded.digest_hour_utc,
          last_digest_date = excluded.last_digest_date,
          updated_at = excluded.updated_at
      `)
      .run(
        extras.guildId,
        extras.adminLogChannelId,
        extras.digestChannelId,
        extras.digestHourUtc,
        extras.lastDigestDate,
        updatedAt,
      );
    return { ...extras, updatedAt };
  }

  // ---------------------------------------------------------------------------
  // SaaS Server Licensing (Free vs Pro + License Keys)
  // ---------------------------------------------------------------------------

  getServerLicense(guildId: string): ServerLicense | null {
    const row = this.db
      .prepare('SELECT * FROM server_licenses WHERE guild_id = ?')
      .get(guildId) as ServerLicenseRow | undefined;
    if (!row) return null;
    return {
      guildId: row.guild_id,
      tier: row.tier,
      source: row.source,
      licenseKey: row.license_key,
      expiresAt: row.expires_at,
      updatedAt: row.updated_at,
    };
  }

  saveServerLicense(license: Omit<ServerLicense, 'updatedAt'>): ServerLicense {
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO server_licenses (guild_id, tier, source, license_key, expires_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET
          tier = excluded.tier,
          source = excluded.source,
          license_key = excluded.license_key,
          expires_at = excluded.expires_at,
          updated_at = excluded.updated_at
      `)
      .run(
        license.guildId,
        license.tier,
        license.source,
        license.licenseKey,
        license.expiresAt,
        updatedAt,
      );
    return { ...license, updatedAt };
  }

  createLicenseKey(durationDays: number, createdBy: string): string {
    const raw = crypto.randomBytes(10).toString('hex').toUpperCase();
    const key = `CLIP-${raw.slice(0, 5)}-${raw.slice(5, 10)}-${raw.slice(10, 15)}-${raw.slice(15, 20)}`;
    this.db
      .prepare(
        'INSERT INTO license_keys (key, duration_days, created_by, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(key, durationDays, createdBy, new Date().toISOString());
    return key;
  }

  redeemLocalLicenseKey(
    key: string,
    guildId: string,
  ): { ok: true; expiresAt: string | null } | { ok: false; reason: string } {
    const normalized = key.trim().toUpperCase();
    const row = this.db
      .prepare('SELECT * FROM license_keys WHERE key = ?')
      .get(normalized) as
      | { key: string; duration_days: number; redeemed_by_guild: string | null }
      | undefined;

    if (!row) return { ok: false, reason: 'Invalid license key.' };
    if (row.redeemed_by_guild && row.redeemed_by_guild !== guildId) {
      return { ok: false, reason: 'This license key has already been redeemed on another server.' };
    }

    const now = new Date();
    const expiresAt =
      row.duration_days > 0
        ? new Date(now.getTime() + row.duration_days * 86_400_000).toISOString()
        : null;

    this.db
      .prepare('UPDATE license_keys SET redeemed_by_guild = ?, redeemed_at = ? WHERE key = ?')
      .run(guildId, now.toISOString(), normalized);

    this.saveServerLicense({
      guildId,
      tier: 'pro',
      source: 'license_key',
      licenseKey: normalized,
      expiresAt,
    });

    return { ok: true, expiresAt };
  }

  // ---------------------------------------------------------------------------
  // Sponsored Campaigns & Click Tracking
  // ---------------------------------------------------------------------------

  createSponsoredPost(input: {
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
  }): SponsoredPostRecord {
    const id = crypto.randomBytes(4).toString('hex');
    const createdAt = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO sponsored_posts (
          id, guild_id, channel_id, message_id, brand, title, url,
          payout_label, budget_label, cta_label, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        input.guildId,
        input.channelId,
        input.messageId,
        input.brand,
        input.title,
        input.url,
        input.payoutLabel,
        input.budgetLabel,
        input.ctaLabel,
        input.createdBy,
        createdAt,
      );

    return {
      id,
      ...input,
      createdAt,
      totalClicks: 0,
      uniqueClicks: 0,
    };
  }

  updateSponsoredMessageId(id: string, messageId: string): void {
    this.db.prepare('UPDATE sponsored_posts SET message_id = ? WHERE id = ?').run(messageId, id);
  }

  recordSponsoredClick(sponsoredId: string, userId: string): SponsoredPostRecord | null {
    const post = this.getSponsoredPost(sponsoredId);
    if (!post) return null;

    this.db
      .prepare('INSERT INTO sponsored_clicks (sponsored_id, user_id, clicked_at) VALUES (?, ?, ?)')
      .run(sponsoredId, userId, new Date().toISOString());

    return this.getSponsoredPost(sponsoredId);
  }

  getSponsoredPost(id: string): SponsoredPostRecord | null {
    const row = this.db
      .prepare(`
        SELECT p.*,
          (SELECT COUNT(*) FROM sponsored_clicks c WHERE c.sponsored_id = p.id) AS total_clicks,
          (SELECT COUNT(DISTINCT c.user_id) FROM sponsored_clicks c WHERE c.sponsored_id = p.id) AS unique_clicks
        FROM sponsored_posts p
        WHERE p.id = ?
      `)
      .get(id) as SponsoredRow | undefined;

    return row ? this.mapSponsoredRow(row) : null;
  }

  listSponsoredPosts(guildId: string, limit = 10): SponsoredPostRecord[] {
    const rows = this.db
      .prepare(`
        SELECT p.*,
          (SELECT COUNT(*) FROM sponsored_clicks c WHERE c.sponsored_id = p.id) AS total_clicks,
          (SELECT COUNT(DISTINCT c.user_id) FROM sponsored_clicks c WHERE c.sponsored_id = p.id) AS unique_clicks
        FROM sponsored_posts p
        WHERE p.guild_id = ?
        ORDER BY p.created_at DESC
        LIMIT ?
      `)
      .all(guildId, limit) as unknown as SponsoredRow[];

    return rows.map((r) => this.mapSponsoredRow(r));
  }

  // ---------------------------------------------------------------------------
  // Scrape Health Runs (with consecutive error tracking for #bot-logs alerts)
  // ---------------------------------------------------------------------------

  recordScrapeRun(record: Omit<ScrapeRunRecord, 'lastRunAt' | 'consecutiveErrors'>): {
    consecutiveErrors: number;
    recoveredFromError: boolean;
  } {
    const prev = this.db
      .prepare('SELECT consecutive_errors FROM scrape_runs WHERE site = ?')
      .get(record.site) as { consecutive_errors: number } | undefined;

    const prevErrors = Number(prev?.consecutive_errors ?? 0);
    const consecutiveErrors = record.error ? prevErrors + 1 : 0;
    const recoveredFromError = !record.error && prevErrors >= 2;
    const lastRunAt = new Date().toISOString();

    this.db
      .prepare(`
        INSERT INTO scrape_runs (
          site, last_run_at, duration_ms, fetched_count, new_count, consecutive_errors, error
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(site) DO UPDATE SET
          last_run_at = excluded.last_run_at,
          duration_ms = excluded.duration_ms,
          fetched_count = excluded.fetched_count,
          new_count = excluded.new_count,
          consecutive_errors = excluded.consecutive_errors,
          error = excluded.error
      `)
      .run(
        record.site,
        lastRunAt,
        record.durationMs,
        record.fetchedCount,
        record.newCount,
        consecutiveErrors,
        record.error,
      );

    return { consecutiveErrors, recoveredFromError };
  }

  getScrapeRuns(): ScrapeRunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM scrape_runs ORDER BY site ASC')
      .all() as unknown as ScrapeRunRow[];
    return rows.map((r) => ({
      site: r.site,
      lastRunAt: r.last_run_at,
      durationMs: r.duration_ms,
      fetchedCount: r.fetched_count,
      newCount: r.new_count,
      consecutiveErrors: Number(r.consecutive_errors ?? 0),
      error: r.error,
    }));
  }

  // ---------------------------------------------------------------------------
  // Internal Row Mappers
  // ---------------------------------------------------------------------------

  private parseStoredRoleIds(raw: string | null): string[] {
    if (!raw || raw.trim() === '') return [];
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const arr = JSON.parse(trimmed) as unknown;
        if (Array.isArray(arr)) {
          return arr.filter((v): v is string => typeof v === 'string' && /^\d{5,30}$/.test(v));
        }
      } catch {
        // Fallback
      }
    }
    return trimmed
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d{5,30}$/.test(s));
  }

  private mapRouteRow(row: RouteRow): ChannelRoute {
    return {
      guildId: row.guild_id,
      channelId: row.channel_id,
      label: row.label,
      pingRoleIds: this.parseStoredRoleIds(row.ping_role_ids_json),
      enabledSites: JSON.parse(row.enabled_sites_json) as SiteId[],
      minCpmUsd: Number(row.min_cpm_usd),
      minBudgetUsd: Number(row.min_budget_usd),
      platforms: JSON.parse(row.platforms_json) as SocialPlatform[],
      delayMinutes: Number(row.delay_minutes ?? 0),
      footerCta: row.footer_cta,
      showEarningsEstimate: Boolean(row.show_earnings_estimate),
      alertRestocks: Boolean(row.alert_restocks),
      alertAlmostFull: Boolean(row.alert_almost_full),
      paused: Boolean(row.paused),
      updatedAt: row.updated_at,
    };
  }

  private mapExtrasRow(row: GuildExtrasRow): GuildExtras {
    return {
      guildId: row.guild_id,
      adminLogChannelId: row.admin_log_channel_id,
      digestChannelId: row.digest_channel_id,
      digestHourUtc: Number(row.digest_hour_utc ?? 14),
      lastDigestDate: row.last_digest_date,
      updatedAt: row.updated_at,
    };
  }

  private mapSponsoredRow(row: SponsoredRow): SponsoredPostRecord {
    return {
      id: row.id,
      guildId: row.guild_id,
      channelId: row.channel_id,
      messageId: row.message_id,
      brand: row.brand,
      title: row.title,
      url: row.url,
      payoutLabel: row.payout_label,
      budgetLabel: row.budget_label,
      ctaLabel: row.cta_label,
      createdBy: row.created_by,
      createdAt: row.created_at,
      totalClicks: Number(row.total_clicks ?? 0),
      uniqueClicks: Number(row.unique_clicks ?? 0),
    };
  }
}
