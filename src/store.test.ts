import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotConfig } from './config.js';
import { slashCommands } from './discord/commands.js';
import {
  buildCampaignActionRow,
  buildCampaignEmbed,
  buildCampaignEventEmbed,
  buildDigestActionRow,
  buildDigestEmbed,
  buildSponsoredEmbed,
  buildToolsEmbed,
  buildWelcomePanelActionRow,
  buildWelcomePanelEmbed,
} from './discord/embeds.js';
import { LicensingService } from './services/licensing.js';
import { CampaignStore } from './storage/store.js';
import type { Campaign } from './types.js';
import { calculateEarnings, formatQuickEarningsLine, parseViewCount } from './utils/calc.js';
import { unescapeRscString } from './utils/nextRsc.js';
import { applyReferralUrl, loadAffiliateTools } from './utils/referral.js';

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    uid: 'vyro:camp-1',
    site: 'vyro',
    siteName: 'Vyro',
    externalId: 'camp-1',
    title: 'Test Clipping Campaign',
    brand: 'TestBrand',
    url: 'https://app.vyro.com/campaigns?c=test',
    thumbnailUrl: 'https://cdn.vyro.com/test.png',
    description: 'Clip our latest video for $2/1K views.',
    category: 'Clipping',
    payoutType: 'cpm',
    cpmUsd: 2,
    payoutLabel: '$2.00 / 1K views',
    budgetTotalUsd: 10000,
    budgetRemainingUsd: 8000,
    progressPercent: 20,
    platforms: ['tiktok', 'instagram'],
    minViews: 5000,
    maxPayoutUsd: 500,
    requiresApplication: false,
    metaBadge: 'Lang: EN',
    launchedAt: '2026-12-16T00:00:00.000Z',
    ...overrides,
  };
}

function makeFakeConfig(overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    discordToken: 'fake-token-123456',
    discordClientId: '1234567890',
    discordGuildId: 'owner-guild',
    defaultChannelId: 'chan-1',
    defaultPingRoleIds: [],
    adminLogChannelId: null,
    digestChannelId: null,
    digestHourUtc: 14,
    pollIntervalMinutes: 10,
    enabledSites: ['content_rewards', 'clipster', 'vyro', 'vues'],
    contentRewardsIncludeUgc: false,
    customFeedUrls: [],
    databasePath: ':memory:',
    seedOnFirstRun: true,
    initialPostCount: 3,
    defaultMinCpmUsd: 0,
    defaultMinBudgetUsd: 0,
    defaultPlatforms: [],
    brandName: 'clipnetwork.io',
    brandUrl: 'https://clipnetwork.io',
    showBrandButton: true,
    saasMode: true,
    botOwnerIds: ['owner-user'],
    proGuildIds: ['owner-guild'],
    discordProSkuId: null,
    whopApiKey: null,
    referrals: { vyro: 'ref=clipnetwork' },
    toolsConfigPath: './config/tools.json',
    ...overrides,
  };
}

test('CampaignStore deduplicates globally, per channel, and detects restocks / CPM bumps / 80% full', () => {
  const store = new CampaignStore(':memory:');
  try {
    const c1 = makeCampaign({
      uid: 'vyro:1',
      externalId: '1',
      cpmUsd: 1.5,
      budgetTotalUsd: 10000,
      budgetRemainingUsd: 5000,
      progressPercent: 50,
    });

    const first = store.upsertCampaigns([c1]);
    assert.equal(first.newlyDiscovered.length, 1);
    assert.equal(first.events.length, 0);

    // Simulate budget restock (+$5,000), CPM raise ($1.50 -> $2.50), and crossing 80% spent
    const updated = makeCampaign({
      uid: 'vyro:1',
      externalId: '1',
      cpmUsd: 2.5,
      budgetTotalUsd: 15000,
      budgetRemainingUsd: 2500,
      progressPercent: 83,
    });

    const second = store.upsertCampaigns([updated]);
    assert.equal(second.newlyDiscovered.length, 0);
    assert.deepEqual(
      second.events.map((e) => e.type).sort(),
      ['almost_full', 'budget_restocked', 'cpm_increased'],
    );

    // Repeating same snapshot must NOT re-emit any events
    const third = store.upsertCampaigns([updated]);
    assert.equal(third.events.length, 0);
  } finally {
    store.close();
  }
});

test('Multi-channel routes, persistent delay queue, watchers, and sponsored click tracking', () => {
  const store = new CampaignStore(':memory:');
  try {
    // 1. Multi-channel routes
    store.saveRoute({
      guildId: 'g1',
      channelId: 'vip-chan',
      label: 'VIP Instant',
      pingRoleIds: ['1581923520663912640'],
      enabledSites: ['content_rewards', 'clipster', 'vyro', 'vues'],
      minCpmUsd: 2,
      minBudgetUsd: 5000,
      platforms: ['tiktok'],
      delayMinutes: 0,
      footerCta: null,
      showEarningsEstimate: true,
      alertRestocks: true,
      alertAlmostFull: true,
      paused: false,
    });
    store.saveRoute({
      guildId: 'g1',
      channelId: 'free-chan',
      label: 'Free Delayed',
      pingRoleIds: [],
      enabledSites: ['content_rewards', 'clipster'],
      minCpmUsd: 0,
      minBudgetUsd: 0,
      platforms: [],
      delayMinutes: 45,
      footerCta: 'Upgrade in #vip for instant alerts',
      showEarningsEstimate: true,
      alertRestocks: false,
      alertAlmostFull: false,
      paused: false,
    });

    const routes = store.getRoutesForGuild('g1');
    assert.equal(routes.length, 2);
    assert.equal(routes[0].label, 'VIP Instant');
    assert.equal(routes[1].delayMinutes, 45);

    // 2. Delay queue
    store.enqueueDelayedDeliveries('g1', 'free-chan', ['vyro:1'], 0);
    const due = store.getDueDeliveries(new Date(Date.now() + 1_000).toISOString());
    assert.equal(due.length, 1);
    assert.equal(due[0].campaignUid, 'vyro:1');
    store.removePendingDelivery('free-chan', 'vyro:1');
    assert.equal(store.getPendingDeliveryCount('free-chan'), 0);

    // 3. Campaign watchers toggle
    assert.equal(store.toggleWatcher('user-1', 'vyro:1'), true);
    assert.deepEqual(store.getWatchersForCampaign('vyro:1'), ['user-1']);
    assert.equal(store.toggleWatcher('user-1', 'vyro:1'), false);
    assert.deepEqual(store.getWatchersForCampaign('vyro:1'), []);

    // 4. Sponsored posts & click analytics
    const post = store.createSponsoredPost({
      guildId: 'g1',
      channelId: 'vip-chan',
      messageId: 'msg-1',
      brand: 'Acme',
      title: 'Acme Launch Clips',
      url: 'https://acme.example.com',
      payoutLabel: '$3.00 / 1K views',
      budgetLabel: '$20,000',
      ctaLabel: 'Join Now',
      createdBy: 'admin-1',
    });
    store.recordSponsoredClick(post.id, 'user-a');
    store.recordSponsoredClick(post.id, 'user-a');
    store.recordSponsoredClick(post.id, 'user-b');
    const stats = store.getSponsoredPost(post.id);
    assert.ok(stats);
    assert.equal(stats.totalClicks, 3);
    assert.equal(stats.uniqueClicks, 2);
  } finally {
    store.close();
  }
});

test('SaaS LicensingService enforces Free limits and unlocks Pro via generated keys', async () => {
  const store = new CampaignStore(':memory:');
  try {
    const config = makeFakeConfig({ saasMode: true });
    const licensing = new LicensingService(config, store);

    // Owner guild is always Pro
    assert.equal(licensing.resolveGuildTier('owner-guild').tier, 'pro');

    // External guild starts Free
    assert.equal(licensing.resolveGuildTier('ext-guild').tier, 'free');

    // Free limits force delay >= 30m and strip pings/filters
    const limited = licensing.applyLimitsToRoute({
      guildId: 'ext-guild',
      channelId: 'c1',
      label: 'Main',
      pingRoleIds: ['99999999999'],
      enabledSites: ['content_rewards', 'clipster', 'vyro', 'vues'],
      minCpmUsd: 2,
      minBudgetUsd: 5000,
      platforms: ['tiktok'],
      delayMinutes: 0,
      footerCta: null,
      showEarningsEstimate: true,
      alertRestocks: true,
      alertAlmostFull: true,
      paused: false,
      updatedAt: new Date().toISOString(),
    });
    assert.equal(limited.delayMinutes, 30);
    assert.equal(limited.enabledSites.length, 2);
    assert.deepEqual(limited.pingRoleIds, []);
    assert.equal(limited.minCpmUsd, 0);

    // Generate & activate key -> unlocks Pro!
    const key = store.createLicenseKey(30, 'owner-user');
    const activation = await licensing.activateKey('ext-guild', key);
    assert.equal(activation.ok, true);
    assert.equal(licensing.resolveGuildTier('ext-guild').tier, 'pro');

    // Same key cannot be stolen by another server
    const dup = await licensing.activateKey('other-guild', key);
    assert.equal(dup.ok, false);
  } finally {
    store.close();
  }
});

test('Earnings calculator, referral URL rewriting, and RSC unescaping work accurately', () => {
  assert.equal(parseViewCount('250k'), 250_000);
  assert.equal(parseViewCount('1.5M'), 1_500_000);
  assert.equal(parseViewCount('50,000'), 50_000);

  const calc = calculateEarnings(500_000, 2, 750);
  assert.equal(calc.grossUsd, 1000);
  assert.equal(calc.cappedUsd, 750);
  assert.equal(calc.wasCapped, true);
  assert.ok(formatQuickEarningsLine(2, 750)?.includes('(cap)'));

  const refUrl = applyReferralUrl('https://app.vyro.com/campaigns?c=abc', 'vyro', {
    vyro: 'ref=clipnetwork',
  });
  assert.equal(refUrl, 'https://app.vyro.com/campaigns?c=abc&ref=clipnetwork');

  assert.equal(unescapeRscString('$$2.25'), '$2.25');
  assert.equal(unescapeRscString('TJR $100,000 Clipping Campaign'), 'TJR $100,000 Clipping Campaign');
});

test('All Discord embeds, buttons, and 10 slash commands serialize cleanly', () => {
  const campaign = makeCampaign();
  const embedJson = buildCampaignEmbed(campaign, {
    isNew: true,
    footerCta: 'Upgrade in #vip',
    referrals: { vyro: 'ref=clipnetwork' },
  }).toJSON();
  assert.equal(embedJson.title, 'NEW: Test Clipping Campaign');
  assert.equal(embedJson.url, 'https://app.vyro.com/campaigns?c=test&ref=clipnetwork');
  assert.ok(embedJson.footer?.text.includes('Upgrade in #vip'));

  const row = buildCampaignActionRow(campaign, {
    includeWatch: true,
    brandName: 'clipnetwork.io',
    brandUrl: 'https://clipnetwork.io',
    showBrandButton: true,
  });
  assert.ok(row);
  assert.equal(row.toJSON().components.length, 3);

  assert.ok(buildDigestActionRow('clipnetwork.io', 'https://clipnetwork.io'));
  assert.ok(
    buildWelcomePanelEmbed({
      brandName: 'clipnetwork.io',
      brandUrl: 'https://clipnetwork.io',
      alertsChannelId: '123456',
      totalCampaigns: 444,
      siteCount: 10,
    }).toJSON().title,
  );
  assert.ok(buildWelcomePanelActionRow('clipnetwork.io', 'https://clipnetwork.io'));

  assert.ok(
    buildCampaignEventEmbed({
      eventKey: 'k',
      type: 'almost_full',
      campaign,
      summary: '85% spent!',
      previousValue: 70,
      currentValue: 85,
    }).toJSON().title,
  );
  assert.ok(
    buildSponsoredEmbed({
      brand: 'Acme',
      title: 'Launch',
      payoutLabel: '$3/1K',
      budgetLabel: '$10K',
      platformsLabel: 'TikTok',
      description: 'Clip it',
      bannerUrl: null,
      sponsoredId: 'abcd1234',
    }).toJSON().title,
  );
  assert.ok(buildDigestEmbed({ campaigns: [campaign], brandName: 'clipnetwork.io' }).toJSON().title);
  assert.ok(buildToolsEmbed(loadAffiliateTools('./config/tools.json'), 'clipnetwork.io').toJSON().title);

  const cmdNames = slashCommands.map((c) => c.toJSON().name);
  assert.deepEqual(cmdNames, [
    'campaigns',
    'push-all',
    'check-now',
    'route',
    'setup',
    'sponsor',
    'calc',
    'tools',
    'license',
    'welcome-panel',
    'status',
  ]);
});
