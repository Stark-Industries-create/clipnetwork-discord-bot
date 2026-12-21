import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import type { ReferralParams } from '../config.js';
import {
  SITE_META,
  type AffiliateTool,
  type Campaign,
  type CampaignEvent,
  type ChannelRoute,
  type GuildExtras,
  type ScrapeRunRecord,
  type ServerTier,
  type SiteId,
} from '../types.js';
import { formatQuickEarningsLine } from '../utils/calc.js';
import {
  formatCompactNumber,
  formatPlatforms,
  formatProgressBar,
  formatUsd,
  truncate,
} from '../utils/format.js';
import { applyReferralUrl } from '../utils/referral.js';

function isValidHttpUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface CampaignEmbedOptions {
  isNew?: boolean;
  footerCta?: string | null;
  showEarningsEstimate?: boolean;
  referrals?: ReferralParams;
  brandName?: string;
}

export function buildCampaignEmbed(
  campaign: Campaign,
  options: CampaignEmbedOptions | boolean = false,
): EmbedBuilder {
  const opts: CampaignEmbedOptions =
    typeof options === 'boolean' ? { isNew: options } : options;

  const siteMeta = SITE_META[campaign.site];
  const targetUrl = applyReferralUrl(campaign.url, campaign.site, opts.referrals ?? {});
  const authorParts = [campaign.siteName];
  if (campaign.brand) authorParts.push(campaign.brand);

  const embed = new EmbedBuilder()
    .setColor(siteMeta.color)
    .setAuthor({
      name: truncate(authorParts.join(' • '), 256),
      url: isValidHttpUrl(siteMeta.homepageUrl) ? siteMeta.homepageUrl : undefined,
    })
    .setTitle(truncate(`${opts.isNew ? 'NEW: ' : ''}${campaign.title}`, 250))
    .setURL(isValidHttpUrl(targetUrl) ? targetUrl : siteMeta.homepageUrl);

  if (isValidHttpUrl(campaign.thumbnailUrl)) {
    embed.setThumbnail(campaign.thumbnailUrl);
  }

  if (campaign.description) {
    embed.setDescription(truncate(campaign.description, 320));
  }

  embed.addFields({
    name: 'Payout',
    value: `**${campaign.payoutLabel}**`,
    inline: true,
  });

  if (campaign.budgetTotalUsd !== null || campaign.budgetRemainingUsd !== null) {
    let budgetText: string;
    if (campaign.budgetRemainingUsd !== null && campaign.budgetTotalUsd !== null) {
      budgetText = `${formatUsd(campaign.budgetRemainingUsd)} left of ${formatUsd(campaign.budgetTotalUsd)}`;
    } else if (campaign.budgetTotalUsd !== null) {
      budgetText = formatUsd(campaign.budgetTotalUsd);
    } else {
      budgetText = `${formatUsd(campaign.budgetRemainingUsd!)} remaining`;
    }
    embed.addFields({
      name: 'Budget',
      value: budgetText,
      inline: true,
    });
  }

  embed.addFields({
    name: 'Platforms',
    value: formatPlatforms(campaign.platforms),
    inline: true,
  });

  if (campaign.progressPercent !== null) {
    embed.addFields({
      name: 'Budget Progress',
      value: `\`${formatProgressBar(campaign.progressPercent)}\``,
      inline: false,
    });
  }

  if (opts.showEarningsEstimate !== false) {
    const estLine = formatQuickEarningsLine(campaign.cpmUsd, campaign.maxPayoutUsd);
    if (estLine) {
      embed.addFields({
        name: 'Est. Earnings',
        value: estLine,
        inline: false,
      });
    }
  }

  const reqParts: string[] = [];
  if (campaign.minViews !== null && campaign.minViews > 0) {
    reqParts.push(`Min views: ${formatCompactNumber(campaign.minViews)}`);
  }
  if (campaign.maxPayoutUsd !== null && campaign.maxPayoutUsd > 0) {
    reqParts.push(`Max payout: ${formatUsd(campaign.maxPayoutUsd)}`);
  }
  if (campaign.requiresApplication) {
    reqParts.push('Application required');
  }
  if (reqParts.length > 0) {
    embed.addFields({
      name: 'Requirements',
      value: reqParts.join(' • '),
      inline: true,
    });
  }

  const tagParts: string[] = [];
  if (campaign.category) tagParts.push(campaign.category);
  if (campaign.metaBadge) tagParts.push(campaign.metaBadge);
  if (tagParts.length > 0) {
    embed.addFields({
      name: 'Details',
      value: truncate(tagParts.join(' • '), 256),
      inline: true,
    });
  }

  const brand = opts.brandName?.trim() || 'clipnetwork.io';
  const footerText = opts.footerCta
    ? `${opts.footerCta} • ${brand}`
    : `Auto-clip streams & VODs free (10/mo) at ${brand} • ${campaign.siteName}`;

  embed.setFooter({ text: truncate(footerText, 2048) });

  if (campaign.launchedAt) {
    const dt = new Date(campaign.launchedAt);
    if (!Number.isNaN(dt.getTime())) {
      embed.setTimestamp(dt);
    }
  } else if (opts.isNew) {
    embed.setTimestamp(new Date());
  }

  return embed;
}

export function buildCampaignActionRow(
  campaign: Campaign,
  options: {
    referrals?: ReferralParams;
    includeWatch?: boolean;
    brandName?: string;
    brandUrl?: string;
    showBrandButton?: boolean;
  } = {},
): ActionRowBuilder<ButtonBuilder> | null {
  const targetUrl = applyReferralUrl(campaign.url, campaign.site, options.referrals ?? {});
  if (!isValidHttpUrl(targetUrl)) return null;

  const buttons: ButtonBuilder[] = [
    new ButtonBuilder()
      .setLabel(`View on ${SITE_META[campaign.site].shortName}`)
      .setStyle(ButtonStyle.Link)
      .setURL(targetUrl),
  ];

  // Discord customId max length is 100 chars
  if (options.includeWatch !== false && `watch:${campaign.uid}`.length <= 100) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`watch:${campaign.uid}`)
        .setLabel('Watch Alerts')
        .setEmoji('🔔')
        .setStyle(ButtonStyle.Secondary),
    );
  }

  if (options.showBrandButton && isValidHttpUrl(options.brandUrl)) {
    buttons.push(
      new ButtonBuilder()
        .setLabel('Auto-Clip Free')
        .setEmoji('✂️')
        .setStyle(ButtonStyle.Link)
        .setURL(options.brandUrl),
    );
  }

  return new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);
}

export function buildCampaignEventEmbed(
  event: CampaignEvent,
  referrals: ReferralParams = {},
  brandName = 'clipnetwork.io',
): EmbedBuilder {
  const { campaign } = event;
  const targetUrl = applyReferralUrl(campaign.url, campaign.site, referrals);

  const badgeMap = {
    budget_restocked: { color: 0x22c55e, prefix: 'BUDGET RESTOCKED' },
    cpm_increased: { color: 0xf59e0b, prefix: 'PAYOUT INCREASED' },
    almost_full: { color: 0xef4444, prefix: '80% SPENT — LAST CHANCE' },
  } as const;

  const badge = badgeMap[event.type];

  const embed = new EmbedBuilder()
    .setColor(badge.color)
    .setAuthor({ name: `${badge.prefix} • ${campaign.siteName}` })
    .setTitle(truncate(campaign.title, 250))
    .setURL(isValidHttpUrl(targetUrl) ? targetUrl : SITE_META[campaign.site].homepageUrl)
    .setDescription(event.summary)
    .addFields(
      { name: 'Payout', value: `**${campaign.payoutLabel}**`, inline: true },
      { name: 'Platforms', value: formatPlatforms(campaign.platforms), inline: true },
    )
    .setTimestamp(new Date());

  if (campaign.budgetRemainingUsd !== null && campaign.budgetTotalUsd !== null) {
    embed.addFields({
      name: 'Budget',
      value: `${formatUsd(campaign.budgetRemainingUsd)} left of ${formatUsd(campaign.budgetTotalUsd)}`,
      inline: true,
    });
  }

  if (campaign.progressPercent !== null) {
    embed.addFields({
      name: 'Budget Progress',
      value: `\`${formatProgressBar(campaign.progressPercent)}\``,
      inline: false,
    });
  }

  if (isValidHttpUrl(campaign.thumbnailUrl)) {
    embed.setThumbnail(campaign.thumbnailUrl);
  }

  embed.setFooter({ text: `Powered by ${brandName} • ${campaign.siteName}` });

  return embed;
}

export function buildSponsoredEmbed(params: {
  brand: string;
  title: string;
  payoutLabel: string;
  budgetLabel: string | null;
  platformsLabel: string | null;
  description: string | null;
  bannerUrl: string | null;
  sponsoredId: string;
}): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(0xf59e0b)
    .setAuthor({ name: `⭐ SPONSORED CAMPAIGN • ${params.brand}` })
    .setTitle(truncate(params.title, 250))
    .addFields({ name: 'Payout', value: `**${params.payoutLabel}**`, inline: true });

  if (params.budgetLabel) {
    embed.addFields({ name: 'Budget', value: params.budgetLabel, inline: true });
  }
  if (params.platformsLabel) {
    embed.addFields({ name: 'Platforms', value: params.platformsLabel, inline: true });
  }
  if (params.description) {
    embed.setDescription(truncate(params.description, 1500));
  }
  if (isValidHttpUrl(params.bannerUrl)) {
    embed.setImage(params.bannerUrl);
  }

  embed
    .setFooter({ text: `Featured Partner • Ref #${params.sponsoredId}` })
    .setTimestamp(new Date());

  return embed;
}

export function buildSponsoredActionRow(
  sponsoredId: string,
  ctaLabel: string,
): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`sponsor_go:${sponsoredId}`)
      .setLabel(truncate(ctaLabel, 80))
      .setEmoji('🚀')
      .setStyle(ButtonStyle.Primary),
  );
}

export function buildDigestEmbed(params: {
  campaigns: Campaign[];
  brandName: string;
  referrals?: ReferralParams;
  upgradeCta?: string | null;
}): EmbedBuilder {
  const lines = params.campaigns.map((c, idx) => {
    const url = applyReferralUrl(c.url, c.site, params.referrals ?? {});
    const budgetPart =
      c.budgetRemainingUsd !== null
        ? ` • ${formatUsd(c.budgetRemainingUsd)} left`
        : c.budgetTotalUsd !== null
          ? ` • ${formatUsd(c.budgetTotalUsd)} pool`
          : '';
    return `**${idx + 1}. [${truncate(c.title, 70)}](${url})**\n   ${c.siteName} • **${c.payoutLabel}**${budgetPart} • ${formatPlatforms(c.platforms)}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0xc4ff00)
    .setTitle(`Daily Top-Paying Clipping Campaigns`)
    .setDescription(
      lines.join('\n\n') || 'No active CPM campaigns available right now.',
    )
    .setFooter({
      text:
        params.upgradeCta ||
        `Turn streams & VODs into viral clips free (10/mo) at ${params.brandName} • Use /campaigns to filter`,
    })
    .setTimestamp(new Date());

  return embed;
}

export function buildDigestActionRow(
  brandName: string,
  brandUrl: string,
): ActionRowBuilder<ButtonBuilder> | null {
  if (!isValidHttpUrl(brandUrl)) return null;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel(`Auto-Clip Free at ${truncate(brandName, 55)}`)
      .setEmoji('✂️')
      .setStyle(ButtonStyle.Link)
      .setURL(brandUrl),
  );
}

export function buildWelcomePanelEmbed(params: {
  brandName: string;
  brandUrl: string;
  alertsChannelId: string | null;
  totalCampaigns: number;
  siteCount: number;
}): EmbedBuilder {
  const alertsRef = params.alertsChannelId ? `<#${params.alertsChannelId}>` : 'our campaign alerts channel';
  const liveCountText =
    params.totalCampaigns > 0
      ? `**${params.totalCampaigns}+ live paid clipping campaigns** across **${params.siteCount} platforms**`
      : `live paid clipping campaigns across **${params.siteCount} platforms**`;

  return new EmbedBuilder()
    .setColor(0xc4ff00)
    .setTitle(`Welcome to Clip Network (${params.brandName})`)
    .setURL(isValidHttpUrl(params.brandUrl) ? params.brandUrl : null)
    .setDescription(
      `**Streams in. Clips out. Get paid per view.**\nThis community tracks ${liveCountText} (Whop Content Rewards, Clipster, Reach, Vyro, Vues, MetaClip, ClipFlip, Ssemble, Clip2Earn & Elev8or) and helps you clip them faster using **Clip Network**—our AI clip maker for Twitch, Kick, YouTube & podcasts (**10 clips/month free, no card**).`,
    )
    .addFields(
      {
        name: '1. Find Paid Campaigns (`#alerts` & `/campaigns`)',
        value: `Watch ${alertsRef} for real-time campaign drops (CPM, remaining budget & platforms), or run \`/campaigns\` anytime to filter by site, platform, min CPM, or keyword.`,
        inline: false,
      },
      {
        name: '2. Turn VODs Into Captioned Clips in Minutes',
        value: `Drop any Twitch, Kick, or YouTube stream or podcast into **[${params.brandName}](${params.brandUrl})** → get captioned vertical clips with sound effects, brand checks, and scheduled posting to TikTok, Shorts, Reels & X.`,
        inline: false,
      },
      {
        name: '3. Track Restocks & Caps (`🔔 Watch Alerts`)',
        value:
          'Click **🔔 Watch Alerts** on any campaign card and the bot will DM you if the budget hits **80% spent**, **restocks**, or **raises CPM**.',
        inline: false,
      },
      {
        name: '4. Quick Clipper Commands',
        value:
          '• `/calc views:250k cpm:2` — calculate your payout from views\n• `/tools` — Clip Network free signup + all 10 campaign marketplaces',
        inline: false,
      },
    )
    .setFooter({ text: `10 clips/month free • no card • ${params.brandName}` });
}

export function buildWelcomePanelActionRow(
  brandName: string,
  brandUrl: string,
): ActionRowBuilder<ButtonBuilder> | null {
  if (!isValidHttpUrl(brandUrl)) return null;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel(`Join the Beta — ${truncate(brandName, 55)}`)
      .setEmoji('✂️')
      .setStyle(ButtonStyle.Link)
      .setURL(brandUrl),
  );
}

export function buildToolsEmbed(tools: AffiliateTool[], brandName: string): EmbedBuilder {
  const grouped = new Map<string, AffiliateTool[]>();
  for (const tool of tools) {
    const cat = tool.category || 'Resources';
    const arr = grouped.get(cat) ?? [];
    arr.push(tool);
    grouped.set(cat, arr);
  }

  const embed = new EmbedBuilder()
    .setColor(0xc4ff00)
    .setTitle(`Clipper Toolkit & Platforms — ${brandName}`)
    .setDescription('Recommended tools and clipping marketplaces to speed up editing and maximize views.')
    .setTimestamp(new Date());

  for (const [category, list] of grouped.entries()) {
    const value = list
      .map((t) => {
        const badge = t.badge ? ` \`${t.badge}\`` : '';
        return `• **[${t.name}](${t.url})**${badge} — ${t.description}`;
      })
      .join('\n');
    embed.addFields({ name: category, value: truncate(value, 1024), inline: false });
  }

  embed.setFooter({ text: `10 free clips/mo at ${brandName} • Clip Network` });
  return embed;
}

export function buildAdminHealthAlertEmbed(params: {
  site: SiteId;
  error: string | null;
  consecutiveErrors: number;
  recovered: boolean;
}): EmbedBuilder {
  const meta = SITE_META[params.site];
  if (params.recovered) {
    return new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle(`Scraper Recovered: ${meta.name}`)
      .setDescription(`**${meta.name}** is back online and returning live campaigns normally.`)
      .setTimestamp(new Date());
  }

  return new EmbedBuilder()
    .setColor(0xef4444)
    .setTitle(`Scraper Alert: ${meta.name}`)
    .setDescription(
      `**${meta.name}** has failed **${params.consecutiveErrors}** scrape cycles in a row.\n\n\`\`\`\n${truncate(params.error ?? 'Unknown error', 800)}\n\`\`\``,
    )
    .addFields({ name: 'Target URL', value: meta.homepageUrl })
    .setTimestamp(new Date());
}

export function buildStatusEmbed(params: {
  runs: ScrapeRunRecord[];
  countsBySite: Record<string, number>;
  totalCampaigns: number;
  pendingDeliveries: number;
  pollIntervalMinutes: number;
  enabledSites: SiteId[];
  routes: ChannelRoute[];
  extras: GuildExtras | null;
  tier: ServerTier;
  tierSource: string;
  tierExpiresAt: string | null;
  defaultChannelId: string | null;
  defaultPingRoleIds: string[];
}): EmbedBuilder {
  const {
    runs,
    countsBySite,
    totalCampaigns,
    pendingDeliveries,
    pollIntervalMinutes,
    enabledSites,
    routes,
    extras,
    tier,
    tierSource,
    tierExpiresAt,
    defaultChannelId,
    defaultPingRoleIds,
  } = params;

  const runBySite = new Map(runs.map((r) => [r.site, r]));
  const siteLines = enabledSites.map((site) => {
    const meta = SITE_META[site];
    const run = runBySite.get(site);
    const count = countsBySite[site] ?? 0;
    if (!run) {
      return `• **${meta.name}**: Not checked yet (${count} cached)`;
    }
    const ts = Math.floor(Date.parse(run.lastRunAt) / 1000);
    if (run.error) {
      return `• **${meta.name}**: Error x${run.consecutiveErrors} (<t:${ts}:R>) — \`${truncate(run.error, 75)}\``;
    }
    return `• **${meta.name}**: OK — ${run.fetchedCount} live (${count} cached) • <t:${ts}:R>`;
  });

  const routeLines =
    routes.length > 0
      ? routes.map((r) => {
          const flags: string[] = [];
          flags.push(r.delayMinutes > 0 ? `${r.delayMinutes}m delay` : 'Instant');
          if (r.minCpmUsd > 0) flags.push(`≥${formatUsd(r.minCpmUsd, 2)}/1K`);
          if (r.minBudgetUsd > 0) flags.push(`≥${formatUsd(r.minBudgetUsd)}`);
          if (r.platforms.length > 0) flags.push(formatPlatforms(r.platforms));
          if (r.paused) flags.push('PAUSED');
          return `• **${r.label}** (<#${r.channelId}>): ${flags.join(' • ')}`;
        })
      : defaultChannelId
        ? [
            `• **Default** (<#${defaultChannelId}>): Instant • ${defaultPingRoleIds.length} ping role(s)`,
          ]
        : ['None configured — run `/route add` or `/setup channel`.'];

  const tierText =
    tier === 'pro'
      ? `PRO (${tierSource}${tierExpiresAt ? ` • expires <t:${Math.floor(Date.parse(tierExpiresAt) / 1000)}:R>` : ''})`
      : 'FREE (use `/license activate` to unlock Pro)';

  const extrasLines: string[] = [];
  extrasLines.push(
    `Bot Logs: ${extras?.adminLogChannelId ? `<#${extras.adminLogChannelId}>` : 'Not set (`/setup logs`)'}`,
  );
  extrasLines.push(
    `Daily Digest: ${extras?.digestChannelId ? `<#${extras.digestChannelId}> at ${String(extras.digestHourUtc).padStart(2, '0')}:00 UTC` : 'Not set (`/setup digest`)'}`,
  );

  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('Clipping Campaigns Bot Status')
    .addFields(
      {
        name: 'Tracked Campaigns',
        value: `${totalCampaigns} cached${pendingDeliveries > 0 ? ` • ${pendingDeliveries} queued` : ''}`,
        inline: true,
      },
      {
        name: 'Poll Interval',
        value: `Every ${pollIntervalMinutes} min`,
        inline: true,
      },
      {
        name: 'Server Plan',
        value: tierText,
        inline: true,
      },
      {
        name: `Channel Routes (${routes.length || (defaultChannelId ? 1 : 0)})`,
        value: truncate(routeLines.join('\n'), 1024),
        inline: false,
      },
      {
        name: 'Operations',
        value: extrasLines.join(' • '),
        inline: false,
      },
      {
        name: 'Sources Health',
        value: siteLines.join('\n') || 'No sources enabled',
        inline: false,
      },
    )
    .setTimestamp(new Date());
}
