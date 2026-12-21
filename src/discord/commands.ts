import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ComponentType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type TextBasedChannel,
} from 'discord.js';
import type { BotConfig } from '../config.js';
import type { CampaignScheduler } from '../scheduler.js';
import type { LicensingService } from '../services/licensing.js';
import type { CampaignStore } from '../storage/store.js';
import {
  ALL_PLATFORMS,
  ALL_SITES,
  SITE_META,
  type Campaign,
  type ChannelRoute,
  type SiteId,
  type SocialPlatform,
} from '../types.js';
import { calculateEarnings, parseViewCount } from '../utils/calc.js';
import { matchesFilter, sortCampaignsNewestFirst } from '../utils/filter.js';
import { formatCompactNumber, formatPlatforms, formatUsd } from '../utils/format.js';
import { loadAffiliateTools } from '../utils/referral.js';
import {
  buildCampaignActionRow,
  buildCampaignEmbed,
  buildDigestActionRow,
  buildSponsoredActionRow,
  buildSponsoredEmbed,
  buildStatusEmbed,
  buildToolsEmbed,
  buildWelcomePanelActionRow,
  buildWelcomePanelEmbed,
} from './embeds.js';

const activePushChannels = new Set<string>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSendableChannel(channel: unknown): channel is TextBasedChannel & {
  send: (options: unknown) => Promise<{ id?: string } | unknown>;
} {
  return Boolean(channel && typeof (channel as { send?: unknown }).send === 'function');
}

function parseSitesOption(raw: string, includeCustom: boolean): SiteId[] | null {
  if (raw.trim().toLowerCase() === 'all') {
    const base: SiteId[] = [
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
    if (includeCustom) base.push('custom');
    return base;
  }
  const valid = new Set<string>(ALL_SITES);
  const parsed = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is SiteId => valid.has(s));
  return parsed.length > 0 ? Array.from(new Set(parsed)) : null;
}

function parsePlatformsOption(raw: string): SocialPlatform[] | null {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'all' || trimmed === '') return [];
  const valid = new Set<string>(ALL_PLATFORMS);
  const parsed = trimmed
    .split(',')
    .map((p) => p.trim())
    .filter((p): p is SocialPlatform => valid.has(p));
  return parsed.length > 0 ? Array.from(new Set(parsed)) : null;
}

function parseRoleIdsOption(singleRoleId: string | null, multiRaw: string | null): string[] {
  const out = new Set<string>();
  if (singleRoleId) out.add(singleRoleId);
  if (multiRaw) {
    for (const token of multiRaw.split(/[,\s]+/)) {
      const clean = token.replace(/[<@&>]/g, '').trim();
      if (/^\d{5,30}$/.test(clean)) out.add(clean);
    }
  }
  return Array.from(out);
}

const SITE_CHOICES = [
  { name: 'Content Rewards (Whop)', value: 'content_rewards' },
  { name: 'Clipster', value: 'clipster' },
  { name: 'Reach Clipping', value: 'reach' },
  { name: 'Vyro', value: 'vyro' },
  { name: 'Vues', value: 'vues' },
  { name: 'MetaClip (Roblox/Gaming)', value: 'metaclip' },
  { name: 'ClipFlip', value: 'clipflip' },
  { name: 'Ssemble Clip Rewards', value: 'ssemble' },
  { name: 'Clip2Earn', value: 'clip2earn' },
  { name: 'Elev8or Bounties', value: 'elev8or' },
  { name: 'Custom Feed', value: 'custom' },
];

const PLATFORM_CHOICES = [
  { name: 'TikTok', value: 'tiktok' },
  { name: 'Instagram', value: 'instagram' },
  { name: 'YouTube', value: 'youtube' },
  { name: 'X (Twitter)', value: 'x' },
];

export const slashCommands = [
  new SlashCommandBuilder()
    .setName('campaigns')
    .setDescription('Browse and filter the latest clipping campaigns across all sites')
    .addStringOption((opt) =>
      opt.setName('site').setDescription('Filter by campaign site').addChoices(...SITE_CHOICES),
    )
    .addStringOption((opt) =>
      opt
        .setName('platform')
        .setDescription('Filter by social media platform')
        .addChoices(...PLATFORM_CHOICES),
    )
    .addNumberOption((opt) =>
      opt
        .setName('min_cpm')
        .setDescription('Minimum payout per 1,000 views in USD (e.g. 1.5)')
        .setMinValue(0),
    )
    .addNumberOption((opt) =>
      opt
        .setName('min_budget')
        .setDescription('Minimum total/remaining budget in USD (e.g. 5000)')
        .setMinValue(0),
    )
    .addStringOption((opt) =>
      opt.setName('search').setDescription('Search keyword in title, brand, category, or brief'),
    )
    .addIntegerOption((opt) =>
      opt
        .setName('limit')
        .setDescription('How many campaigns to display (1-5, default 3)')
        .setMinValue(1)
        .setMaxValue(5),
    )
    .addBooleanOption((opt) =>
      opt
        .setName('public')
        .setDescription('Post results visibly in the channel instead of only to you'),
    ),

  new SlashCommandBuilder()
    .setName('push-all')
    .setDescription('Push ALL currently available clipping campaigns to your channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addStringOption((opt) =>
      opt
        .setName('site')
        .setDescription('Only push campaigns from one site (leave empty for ALL sites)')
        .addChoices(...SITE_CHOICES),
    )
    .addStringOption((opt) =>
      opt
        .setName('platform')
        .setDescription('Filter by social media platform')
        .addChoices(...PLATFORM_CHOICES),
    )
    .addNumberOption((opt) =>
      opt.setName('min_cpm').setDescription('Minimum CPM in USD (e.g. 1.5)').setMinValue(0),
    )
    .addNumberOption((opt) =>
      opt.setName('min_budget').setDescription('Minimum budget in USD (e.g. 5000)').setMinValue(0),
    )
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Target channel (defaults to your configured alerts channel)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    )
    .addStringOption((opt) =>
      opt
        .setName('layout')
        .setDescription('Message format (default: batched 5 per msg for speed, or 1 card + button each)')
        .addChoices(
          { name: 'Batched (5 cards/msg — fastest, ~1 min for all)', value: 'batched' },
          { name: 'Individual Cards (1 card + View/Watch buttons)', value: 'cards' },
        ),
    )
    .addBooleanOption((opt) =>
      opt
        .setName('ping_roles')
        .setDescription('Send ONE role-ping header at the top (default: false)'),
    )
    .addIntegerOption((opt) =>
      opt
        .setName('limit')
        .setDescription('Optional cap on number of campaigns (leave empty to push ALL)')
        .setMinValue(1)
        .setMaxValue(500),
    )
    .addBooleanOption((opt) =>
      opt.setName('fresh').setDescription('Live-scrape all sites before pushing (default: true)'),
    ),

  new SlashCommandBuilder()
    .setName('check-now')
    .setDescription('Immediately check clipping sites for new campaigns')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addStringOption((opt) =>
      opt
        .setName('site')
        .setDescription('Only check one specific site (defaults to all enabled sites)')
        .addChoices(...SITE_CHOICES),
    )
    .addBooleanOption((opt) =>
      opt
        .setName('post')
        .setDescription('Post newly found campaigns to configured routes (default: true)'),
    ),

  new SlashCommandBuilder()
    .setName('route')
    .setDescription('Configure multiple channels (e.g. VIP Instant, High-CPM $2+, Free Delayed)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Create or update a campaign alert route for a channel')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel to receive alerts')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        )
        .addStringOption((opt) =>
          opt.setName('label').setDescription('Friendly name (e.g. "VIP Instant", "High CPM $2+", "Free Delayed")'),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('delay_minutes')
            .setDescription('Minutes to delay alerts (0 = instant VIP, 30-60 = Free delayed)')
            .setMinValue(0)
            .setMaxValue(1440),
        )
        .addNumberOption((opt) =>
          opt.setName('min_cpm').setDescription('Minimum CPM in USD (e.g. 2 for $2+/1K only)').setMinValue(0),
        )
        .addNumberOption((opt) =>
          opt.setName('min_budget').setDescription('Minimum budget in USD (e.g. 10000)').setMinValue(0),
        )
        .addStringOption((opt) =>
          opt
            .setName('sites')
            .setDescription('Comma-separated sites (content_rewards,clipster,vyro,vues,custom) or "all"'),
        )
        .addStringOption((opt) =>
          opt
            .setName('platforms')
            .setDescription('Comma-separated platforms (tiktok,instagram,youtube,x) or "all"'),
        )
        .addRoleOption((opt) =>
          opt.setName('ping_role').setDescription('Single role to ping for this channel'),
        )
        .addStringOption((opt) =>
          opt.setName('ping_roles').setDescription('Comma-separated role IDs to ping for this channel'),
        )
        .addStringOption((opt) =>
          opt.setName('footer_cta').setDescription('Custom footer CTA (e.g. "Upgrade to VIP for instant alerts")'),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('alert_restocks')
            .setDescription('Alert this channel on budget restocks & CPM raises (default: true for instant)'),
        )
        .addBooleanOption((opt) =>
          opt
            .setName('alert_almost_full')
            .setDescription('Alert this channel when campaigns hit 80% spent (default: true for instant)'),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('list').setDescription('List all configured channel routes in this server'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a channel route')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel route to remove')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('pause')
        .setDescription('Pause alerts for a specific channel route')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel route to pause')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('resume')
        .setDescription('Resume alerts for a specific channel route')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel route to resume')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        ),
    ),

  new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Quick server setup: primary channel, filters, #bot-logs, and daily digest')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName('channel')
        .setDescription('Set the primary posting channel and optional ping roles')
        .addChannelOption((opt) =>
          opt
            .setName('target')
            .setDescription('Text or Announcement channel for campaign alerts')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        )
        .addRoleOption((opt) =>
          opt.setName('ping_role').setDescription('Single role to mention when new campaigns drop'),
        )
        .addStringOption((opt) =>
          opt
            .setName('ping_roles')
            .setDescription('Multiple role IDs (comma-separated) to mention on new campaigns'),
        )
        .addBooleanOption((opt) =>
          opt.setName('clear_ping_roles').setDescription('Remove all configured ping roles'),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('filters')
        .setDescription('Set auto-post filters for the primary channel')
        .addNumberOption((opt) =>
          opt.setName('min_cpm').setDescription('Minimum CPM in USD (0 to disable)').setMinValue(0),
        )
        .addNumberOption((opt) =>
          opt.setName('min_budget').setDescription('Minimum budget in USD (0 to disable)').setMinValue(0),
        )
        .addStringOption((opt) =>
          opt
            .setName('sites')
            .setDescription('Comma-separated sites (content_rewards,clipster,vyro,vues,custom) or "all"'),
        )
        .addStringOption((opt) =>
          opt
            .setName('platforms')
            .setDescription('Comma-separated platforms (tiktok,instagram,youtube,x) or "all"'),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('logs')
        .setDescription('Set a private #bot-logs channel for scraper error & recovery alerts')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Private admin channel for bot health alerts')
            .addChannelTypes(ChannelType.GuildText),
        )
        .addBooleanOption((opt) =>
          opt.setName('clear').setDescription('Disable #bot-logs health alerts for this server'),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('digest')
        .setDescription('Configure or test-post the Daily Top-5 Highest-Paying Campaigns digest')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel where the daily top-5 digest should post (e.g. #free-campaigns)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        )
        .addIntegerOption((opt) =>
          opt
            .setName('hour_utc')
            .setDescription('Hour of day in UTC (0-23, default 14)')
            .setMinValue(0)
            .setMaxValue(23),
        )
        .addBooleanOption((opt) =>
          opt.setName('send_now').setDescription('Post today’s Top-5 digest immediately to test it'),
        )
        .addBooleanOption((opt) =>
          opt.setName('clear').setDescription('Disable the daily digest for this server'),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('pause').setDescription('Pause all campaign routes in this server'),
    )
    .addSubcommand((sub) =>
      sub.setName('resume').setDescription('Resume all campaign routes in this server'),
    )
    .addSubcommand((sub) =>
      sub.setName('view').setDescription('View this server’s routes, logs, and digest configuration'),
    ),

  new SlashCommandBuilder()
    .setName('sponsor')
    .setDescription('Post gold sponsored campaign announcements with built-in click tracking')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName('post')
        .setDescription('Publish a featured sponsored campaign card with tracked CTA button')
        .addStringOption((opt) => opt.setName('brand').setDescription('Sponsor brand name').setRequired(true))
        .addStringOption((opt) => opt.setName('title').setDescription('Campaign headline').setRequired(true))
        .addStringOption((opt) => opt.setName('url').setDescription('Campaign URL (https://...)').setRequired(true))
        .addStringOption((opt) =>
          opt.setName('payout').setDescription('Payout label (e.g. "$3.00 / 1K views")').setRequired(true),
        )
        .addStringOption((opt) => opt.setName('budget').setDescription('Budget label (e.g. "$25,000 pool")'))
        .addStringOption((opt) =>
          opt.setName('platforms').setDescription('Platforms (e.g. "TikTok • Instagram • YouTube")'),
        )
        .addStringOption((opt) => opt.setName('description').setDescription('Campaign brief / hook details'))
        .addStringOption((opt) => opt.setName('banner_url').setDescription('Optional banner image URL (https://...)'))
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Target channel (defaults to primary configured channel)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        )
        .addBooleanOption((opt) =>
          opt.setName('ping_roles').setDescription('Ping configured server roles (default: true)'),
        )
        .addStringOption((opt) =>
          opt.setName('cta_label').setDescription('Button text (default: "Join Sponsored Campaign")'),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('stats')
        .setDescription('View click analytics (total & unique clippers) for sponsored posts')
        .addStringOption((opt) =>
          opt.setName('id').setDescription('Optional sponsored post Ref ID (leave empty for recent posts)'),
        ),
    ),

  new SlashCommandBuilder()
    .setName('calc')
    .setDescription('Calculate clipper earnings from views and CPM rate')
    .addStringOption((opt) =>
      opt.setName('views').setDescription('Target views (e.g. 250k, 1.5m, 50000)').setRequired(true),
    )
    .addNumberOption((opt) =>
      opt
        .setName('cpm')
        .setDescription('Payout per 1,000 views in USD (e.g. 2.00)')
        .setMinValue(0.01)
        .setRequired(true),
    )
    .addNumberOption((opt) =>
      opt.setName('max_payout').setDescription('Optional per-clip or per-user cap in USD').setMinValue(0),
    )
    .addBooleanOption((opt) =>
      opt.setName('public').setDescription('Show calculation publicly in channel'),
    ),

  new SlashCommandBuilder()
    .setName('tools')
    .setDescription('Show recommended clipping tools & platforms (with referral/affiliate links)')
    .addBooleanOption((opt) =>
      opt.setName('public').setDescription('Post visibly into the channel (requires Manage Channels)'),
    )
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Post into a specific #resources channel (requires Manage Channels)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    ),

  new SlashCommandBuilder()
    .setName('license')
    .setDescription('Manage Pro plan licensing for this server (Whop, Discord SKU, or license key)')
    .addSubcommand((sub) =>
      sub.setName('status').setDescription('Check this server’s current Free/Pro plan and limits'),
    )
    .addSubcommand((sub) =>
      sub
        .setName('activate')
        .setDescription('Activate a Pro license key (CLIP-... or Whop membership key)')
        .addStringOption((opt) => opt.setName('key').setDescription('Your Pro license key').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('generate')
        .setDescription('[Bot Owner] Generate a new CLIP-... Pro license key to sell or distribute')
        .addIntegerOption((opt) =>
          opt
            .setName('days')
            .setDescription('Duration in days (0 = lifetime, default 30)')
            .setMinValue(0)
            .setMaxValue(3650),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('grant')
        .setDescription('[Bot Owner] Directly grant Pro access to a server ID')
        .addStringOption((opt) => opt.setName('guild_id').setDescription('Target Discord Server ID').setRequired(true))
        .addIntegerOption((opt) =>
          opt
            .setName('days')
            .setDescription('Duration in days (0 = lifetime, default 30)')
            .setMinValue(0)
            .setMaxValue(3650),
        ),
    ),

  new SlashCommandBuilder()
    .setName('welcome-panel')
    .setDescription('Post a clean #start-here onboarding card promoting clipnetwork.io & bot commands')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Channel to post the welcome card in (defaults to current channel)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    )
    .addChannelOption((opt) =>
      opt
        .setName('alerts_channel')
        .setDescription('Alerts channel to link inside the card (defaults to your primary alerts channel)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    )
    .addStringOption((opt) =>
      opt
        .setName('website_url')
        .setDescription('Website URL for the CTA button (defaults to https://clipnetwork.io)'),
    )
    .addBooleanOption((opt) =>
      opt
        .setName('pin')
        .setDescription('Automatically pin the welcome card after posting (default: false)'),
    ),

  new SlashCommandBuilder()
    .setName('status')
    .setDescription('Show scraper health, channel routes, server plan, and stats'),
];

export interface CommandContext {
  config: BotConfig;
  store: CampaignStore;
  scheduler: CampaignScheduler;
  licensing: LicensingService;
}

function hasDiscordProEntitlement(interaction: ChatInputCommandInteraction, config: BotConfig): boolean {
  if (!config.discordProSkuId) return false;
  return interaction.entitlements.some(
    (e) => e.skuId === config.discordProSkuId && e.isActive(),
  );
}

export async function handleSlashCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  switch (interaction.commandName) {
    case 'campaigns':
      await handleCampaignsCommand(interaction, ctx);
      return;
    case 'push-all':
      await handlePushAllCommand(interaction, ctx);
      return;
    case 'check-now':
      await handleCheckNowCommand(interaction, ctx);
      return;
    case 'route':
      await handleRouteCommand(interaction, ctx);
      return;
    case 'setup':
      await handleSetupCommand(interaction, ctx);
      return;
    case 'sponsor':
      await handleSponsorCommand(interaction, ctx);
      return;
    case 'calc':
      await handleCalcCommand(interaction);
      return;
    case 'tools':
      await handleToolsCommand(interaction, ctx);
      return;
    case 'license':
      await handleLicenseCommand(interaction, ctx);
      return;
    case 'welcome-panel':
      await handleWelcomePanelCommand(interaction, ctx);
      return;
    case 'status':
      await handleStatusCommand(interaction, ctx);
      return;
    default:
      await interaction.reply({ content: 'Unknown command.', flags: MessageFlags.Ephemeral });
  }
}

// -----------------------------------------------------------------------------
// /campaigns
// -----------------------------------------------------------------------------

async function handleCampaignsCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const site = interaction.options.getString('site') as SiteId | null;
  const platform = interaction.options.getString('platform') as SocialPlatform | null;
  const minCpm = interaction.options.getNumber('min_cpm') ?? undefined;
  const minBudget = interaction.options.getNumber('min_budget') ?? undefined;
  const search = interaction.options.getString('search') ?? undefined;
  const limit = interaction.options.getInteger('limit') ?? 3;
  const isPublic = interaction.options.getBoolean('public') ?? false;

  const campaigns = ctx.store.queryCampaigns(
    {
      sites: site ? [site] : undefined,
      platforms: platform ? [platform] : undefined,
      minCpmUsd: minCpm,
      minBudgetUsd: minBudget,
      search,
    },
    limit,
  );

  if (campaigns.length === 0) {
    await interaction.reply({
      content:
        ctx.store.getTotalCampaignCount() === 0
          ? 'No campaigns are cached yet. Run `/check-now` to fetch live campaigns!'
          : 'No active campaigns matched your filters. Try loosening `min_cpm`, `min_budget`, or `search`.',
      flags: isPublic ? undefined : MessageFlags.Ephemeral,
    });
    return;
  }

  const embeds = campaigns.map((c) =>
    buildCampaignEmbed(c, {
      isNew: false,
      referrals: ctx.config.referrals,
      brandName: ctx.config.brandName,
    }),
  );
  const components =
    campaigns.length === 1
      ? (() => {
          const row = buildCampaignActionRow(campaigns[0], {
            referrals: ctx.config.referrals,
            includeWatch: true,
            brandName: ctx.config.brandName,
            brandUrl: ctx.config.brandUrl,
            showBrandButton: ctx.config.showBrandButton,
          });
          return row ? [row] : [];
        })()
      : (() => {
          const row = ctx.config.showBrandButton
            ? buildDigestActionRow(ctx.config.brandName, ctx.config.brandUrl)
            : null;
          return row ? [row] : [];
        })();

  await interaction.reply({
    content: `Showing **${campaigns.length}** latest matching campaign${campaigns.length === 1 ? '' : 's'}:`,
    embeds,
    components,
    flags: isPublic ? undefined : MessageFlags.Ephemeral,
  });
}

// -----------------------------------------------------------------------------
// /check-now
// -----------------------------------------------------------------------------

async function handleCheckNowCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const site = interaction.options.getString('site') as SiteId | null;
  const shouldPost = interaction.options.getBoolean('post') ?? true;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const summary = await ctx.scheduler.runCycle({
    sites: site ? [site] : undefined,
    postToChannels: shouldPost,
  });

  if (summary.skippedReason) {
    await interaction.editReply(`Skipped: ${summary.skippedReason}`);
    return;
  }

  const lines = summary.results.map((r) =>
    r.error
      ? `• **${r.siteName}**: Failed — \`${r.error}\``
      : `• **${r.siteName}**: ${r.campaigns.length} active (${r.durationMs}ms)`,
  );

  await interaction.editReply(
    [
      `**Check complete!** Fetched **${summary.totalFetched}** active campaigns (${summary.newlyDiscoveredGlobal} new, **${summary.postedCount}** posted, **${summary.queuedCount}** queued for delayed routes, **${summary.events.length}** budget/CPM events).`,
      '',
      ...lines,
    ].join('\n'),
  );
}

// -----------------------------------------------------------------------------
// /route (Multi-Channel VIP Instant / High-CPM / Free Delayed Routing)
// -----------------------------------------------------------------------------

async function handleRouteCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({
      content: '`/route` can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildId = interaction.guildId;
  const sub = interaction.options.getSubcommand();
  const tierInfo = ctx.licensing.resolveGuildTier(
    guildId,
    hasDiscordProEntitlement(interaction, ctx.config),
  );

  if (sub === 'list') {
    const routes = ctx.store.getRoutesForGuild(guildId);
    if (routes.length === 0) {
      await interaction.reply({
        content: ctx.config.defaultChannelId
          ? `No custom routes saved yet (using default channel <#${ctx.config.defaultChannelId}>). Use \`/route add\` to set up VIP Instant, High-CPM, or Free Delayed channels!`
          : 'No routes configured yet. Run `/route add` to create your first channel route.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const lines = routes.map((r) => {
      const details = [
        r.delayMinutes > 0 ? `${r.delayMinutes}m delay` : 'Instant',
        `Sites: ${r.enabledSites.map((s) => SITE_META[s].shortName).join(', ')}`,
        r.minCpmUsd > 0 ? `Min CPM: ${formatUsd(r.minCpmUsd, 2)}` : null,
        r.minBudgetUsd > 0 ? `Min Budget: ${formatUsd(r.minBudgetUsd)}` : null,
        r.platforms.length > 0 ? `Platforms: ${formatPlatforms(r.platforms)}` : null,
        r.pingRoleIds.length > 0 ? `Pings: ${r.pingRoleIds.map((id) => `<@&${id}>`).join(' ')}` : null,
        r.paused ? '**PAUSED**' : null,
      ].filter(Boolean);
      return `• **${r.label}** (<#${r.channelId}>)\n  ${details.join(' • ')}`;
    });

    await interaction.reply({
      content: `**Configured Routes (${routes.length}/${tierInfo.limits.maxRoutes} • Plan: ${tierInfo.tier.toUpperCase()})**\n\n${lines.join('\n\n')}`,
      allowedMentions: { parse: [] },
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'remove') {
    const channel = interaction.options.getChannel('channel', true);
    const removed = ctx.store.deleteRoute(guildId, channel.id);
    await interaction.reply({
      content: removed
        ? `Removed route for <#${channel.id}>.`
        : `No route was configured for <#${channel.id}>.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'pause' || sub === 'resume') {
    const channel = interaction.options.getChannel('channel', true);
    const existing = ctx.store.getRoute(guildId, channel.id);
    if (!existing) {
      await interaction.reply({
        content: `No route found for <#${channel.id}>. Run \`/route list\` to see active routes.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const paused = sub === 'pause';
    ctx.store.saveRoute({ ...existing, paused });
    await interaction.reply({
      content: paused
        ? `Paused alerts for **${existing.label}** (<#${channel.id}>).`
        : `Resumed alerts for **${existing.label}** (<#${channel.id}>).`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // sub === 'add'
  const channel = interaction.options.getChannel('channel', true);
  const existing = ctx.store.getRoute(guildId, channel.id);
  const allGuildRoutes = ctx.store.getRoutesForGuild(guildId);

  if (!existing && allGuildRoutes.length >= tierInfo.limits.maxRoutes) {
    await interaction.reply({
      content: `Your server is on the **FREE** plan (max **${tierInfo.limits.maxRoutes}** route). Upgrade to **Pro** with \`/license activate\` to add unlimited routes (VIP Instant, High-CPM, Free Delayed, etc.).`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const label = interaction.options.getString('label')?.trim() || existing?.label || channel.name || 'Alerts';
  const requestedDelay = interaction.options.getInteger('delay_minutes') ?? existing?.delayMinutes ?? 0;
  const requestedMinCpm = interaction.options.getNumber('min_cpm') ?? existing?.minCpmUsd ?? 0;
  const requestedMinBudget = interaction.options.getNumber('min_budget') ?? existing?.minBudgetUsd ?? 0;
  const sitesRaw = interaction.options.getString('sites');
  const platformsRaw = interaction.options.getString('platforms');
  const pingRole = interaction.options.getRole('ping_role');
  const pingRolesRaw = interaction.options.getString('ping_roles');
  const footerCta = interaction.options.getString('footer_cta') ?? existing?.footerCta ?? null;

  let enabledSites = existing?.enabledSites ?? [...ctx.config.enabledSites];
  if (sitesRaw !== null) {
    const parsed = parseSitesOption(sitesRaw, ctx.config.customFeedUrls.length > 0);
    if (!parsed) {
      await interaction.reply({
        content: `Invalid sites. Valid values: \`${ALL_SITES.join(', ')}\` or \`all\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    enabledSites = parsed;
  }

  let platforms = existing?.platforms ?? [];
  if (platformsRaw !== null) {
    const parsed = parsePlatformsOption(platformsRaw);
    if (parsed === null) {
      await interaction.reply({
        content: `Invalid platforms. Valid values: \`${ALL_PLATFORMS.join(', ')}\` or \`all\`.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    platforms = parsed;
  }

  const pingRoleIds =
    pingRole !== null || pingRolesRaw !== null
      ? parseRoleIdsOption(pingRole?.id ?? null, pingRolesRaw)
      : (existing?.pingRoleIds ?? []);

  const delayMinutes = Math.max(requestedDelay, tierInfo.limits.minDelayMinutes);
  const alertRestocks =
    interaction.options.getBoolean('alert_restocks') ??
    existing?.alertRestocks ??
    delayMinutes === 0;
  const alertAlmostFull =
    interaction.options.getBoolean('alert_almost_full') ??
    existing?.alertAlmostFull ??
    delayMinutes === 0;

  const saved = ctx.store.saveRoute({
    guildId,
    channelId: channel.id,
    label,
    pingRoleIds: tierInfo.limits.allowRolePings ? pingRoleIds : [],
    enabledSites: enabledSites.slice(0, tierInfo.limits.maxSites),
    minCpmUsd: tierInfo.limits.allowCustomFilters ? requestedMinCpm : 0,
    minBudgetUsd: tierInfo.limits.allowCustomFilters ? requestedMinBudget : 0,
    platforms: tierInfo.limits.allowCustomFilters ? platforms : [],
    delayMinutes,
    footerCta: tierInfo.limits.forceBrandFooter ? null : footerCta,
    showEarningsEstimate: true,
    alertRestocks: tierInfo.limits.allowRestockAlerts ? alertRestocks : false,
    alertAlmostFull: tierInfo.limits.allowRestockAlerts ? alertAlmostFull : false,
    paused: false,
  });

  const freeNote =
    tierInfo.tier === 'free'
      ? `\n\n*Note: FREE plan limits applied (min ${tierInfo.limits.minDelayMinutes}m delay, max ${tierInfo.limits.maxSites} sites, no custom filters/pings). Unlock Pro with \`/license activate\`.*`
      : '';

  await interaction.reply({
    content: [
      `Saved route **${saved.label}** → <#${saved.channelId}>:`,
      `• **Speed:** ${saved.delayMinutes > 0 ? `${saved.delayMinutes} min delay` : 'Instant (0m delay)'}`,
      `• **Sites:** ${saved.enabledSites.map((s) => SITE_META[s].shortName).join(', ')}`,
      `• **Filters:** Min CPM ${saved.minCpmUsd > 0 ? formatUsd(saved.minCpmUsd, 2) : 'Any'} • Min Budget ${saved.minBudgetUsd > 0 ? formatUsd(saved.minBudgetUsd) : 'Any'} • Platforms ${saved.platforms.length > 0 ? formatPlatforms(saved.platforms) : 'All'}`,
      `• **Ping Roles:** ${saved.pingRoleIds.length > 0 ? saved.pingRoleIds.map((id) => `<@&${id}>`).join(' ') : 'None'}`,
      `• **Urgency Alerts:** Restocks/CPM ${saved.alertRestocks ? 'ON' : 'OFF'} • 80% Full ${saved.alertAlmostFull ? 'ON' : 'OFF'}`,
      saved.footerCta ? `• **Footer CTA:** ${saved.footerCta}` : null,
    ]
      .filter(Boolean)
      .join('\n') + freeNote,
    allowedMentions: { parse: [] },
    flags: MessageFlags.Ephemeral,
  });
}

// -----------------------------------------------------------------------------
// /setup (Primary channel, filters, #bot-logs, daily digest, pause/resume)
// -----------------------------------------------------------------------------

function getOrDefaultPrimaryRoute(guildId: string, ctx: CommandContext): ChannelRoute {
  const existing = ctx.store.getChannelSettings(guildId);
  if (existing) return existing;

  return {
    guildId,
    channelId: ctx.config.defaultChannelId ?? '',
    label: 'Main',
    pingRoleIds: [...ctx.config.defaultPingRoleIds],
    enabledSites: [...ctx.config.enabledSites],
    minCpmUsd: ctx.config.defaultMinCpmUsd,
    minBudgetUsd: ctx.config.defaultMinBudgetUsd,
    platforms: [...ctx.config.defaultPlatforms],
    delayMinutes: 0,
    footerCta: null,
    showEarningsEstimate: true,
    alertRestocks: true,
    alertAlmostFull: true,
    paused: false,
    updatedAt: new Date().toISOString(),
  };
}

async function handleSetupCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({
      content: '`/setup` can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildId = interaction.guildId;
  const sub = interaction.options.getSubcommand();
  const current = getOrDefaultPrimaryRoute(guildId, ctx);

  if (sub === 'channel') {
    const channel = interaction.options.getChannel('target', true);
    const pingRole = interaction.options.getRole('ping_role');
    const pingRolesRaw = interaction.options.getString('ping_roles');
    const clearPingRoles = interaction.options.getBoolean('clear_ping_roles') ?? false;

    const existingForChannel = ctx.store.getRoute(guildId, channel.id);
    let nextRoleIds = existingForChannel?.pingRoleIds ?? current.pingRoleIds;
    if (clearPingRoles) {
      nextRoleIds = [];
    } else if (pingRolesRaw !== null || pingRole !== null) {
      nextRoleIds = parseRoleIdsOption(pingRole?.id ?? null, pingRolesRaw);
    }

    const saved = ctx.store.saveRoute({
      ...(existingForChannel ?? current),
      guildId,
      channelId: channel.id,
      pingRoleIds: nextRoleIds,
    });

    await interaction.reply({
      content: [
        `Updated primary clipping alerts channel:`,
        `• **Channel:** <#${saved.channelId}>`,
        `• **Ping Roles:** ${saved.pingRoleIds.length > 0 ? saved.pingRoleIds.map((id) => `<@&${id}>`).join(' ') : 'None'}`,
        `• **Sources:** ${saved.enabledSites.map((s) => SITE_META[s].shortName).join(', ')}`,
        `\n*Tip: Use \`/route add\` to set up additional channels (e.g. \`#vip-high-cpm\` and \`#free-delayed\`).*`,
      ].join('\n'),
      allowedMentions: { parse: [] },
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'filters') {
    if (!current.channelId) {
      await interaction.reply({
        content: 'Set a target channel first using `/setup channel` or `/route add`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const minCpm = interaction.options.getNumber('min_cpm');
    const minBudget = interaction.options.getNumber('min_budget');
    const sitesRaw = interaction.options.getString('sites');
    const platformsRaw = interaction.options.getString('platforms');

    let enabledSites = current.enabledSites;
    if (sitesRaw !== null) {
      const parsed = parseSitesOption(sitesRaw, ctx.config.customFeedUrls.length > 0);
      if (!parsed) {
        await interaction.reply({
          content: `No valid site IDs found. Valid values: \`${ALL_SITES.join(', ')}\` or \`all\`.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      enabledSites = parsed;
    }

    let platforms = current.platforms;
    if (platformsRaw !== null) {
      const parsed = parsePlatformsOption(platformsRaw);
      if (parsed === null) {
        await interaction.reply({
          content: `No valid platforms found. Valid values: \`${ALL_PLATFORMS.join(', ')}\` or \`all\`.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      platforms = parsed;
    }

    const saved = ctx.store.saveRoute({
      ...current,
      guildId,
      enabledSites,
      minCpmUsd: minCpm ?? current.minCpmUsd,
      minBudgetUsd: minBudget ?? current.minBudgetUsd,
      platforms,
    });

    await interaction.reply({
      content: [
        `Updated filters for **${saved.label}** (<#${saved.channelId}>):`,
        `• **Sources:** ${saved.enabledSites.map((s) => SITE_META[s].shortName).join(', ')}`,
        `• **Min CPM:** ${saved.minCpmUsd > 0 ? formatUsd(saved.minCpmUsd, 2) : 'None'}`,
        `• **Min Budget:** ${saved.minBudgetUsd > 0 ? formatUsd(saved.minBudgetUsd) : 'None'}`,
        `• **Platforms:** ${saved.platforms.length > 0 ? formatPlatforms(saved.platforms) : 'All'}`,
      ].join('\n'),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'logs') {
    const channel = interaction.options.getChannel('channel');
    const clear = interaction.options.getBoolean('clear') ?? false;
    const prev = ctx.store.getGuildExtras(guildId);

    const nextChannelId = clear ? null : (channel?.id ?? prev?.adminLogChannelId ?? null);
    ctx.store.saveGuildExtras({
      guildId,
      adminLogChannelId: nextChannelId,
      digestChannelId: prev?.digestChannelId ?? ctx.config.digestChannelId,
      digestHourUtc: prev?.digestHourUtc ?? ctx.config.digestHourUtc,
      lastDigestDate: prev?.lastDigestDate ?? null,
    });

    await interaction.reply({
      content: nextChannelId
        ? `Scraper health & failure alerts will be sent to <#${nextChannelId}> (triggers after 2 consecutive errors + recovery notices).`
        : 'Disabled `#bot-logs` health alerts for this server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'digest') {
    const channel = interaction.options.getChannel('channel');
    const hourUtc = interaction.options.getInteger('hour_utc');
    const sendNow = interaction.options.getBoolean('send_now') ?? false;
    const clear = interaction.options.getBoolean('clear') ?? false;
    const prev = ctx.store.getGuildExtras(guildId);

    const nextDigestChannel = clear ? null : (channel?.id ?? prev?.digestChannelId ?? null);
    const nextHour = hourUtc ?? prev?.digestHourUtc ?? ctx.config.digestHourUtc;

    ctx.store.saveGuildExtras({
      guildId,
      adminLogChannelId: prev?.adminLogChannelId ?? ctx.config.adminLogChannelId,
      digestChannelId: nextDigestChannel,
      digestHourUtc: nextHour,
      lastDigestDate: prev?.lastDigestDate ?? null,
    });

    if (sendNow) {
      const targetId = nextDigestChannel ?? interaction.channelId;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const sent = await ctx.scheduler.sendDailyDigest(targetId);
      await interaction.editReply(
        sent
          ? `Posted Daily Top-5 Digest to <#${targetId}>!${nextDigestChannel ? ` (Scheduled daily at **${String(nextHour).padStart(2, '0')}:00 UTC**)` : ''}`
          : `Could not post digest to <#${targetId}>. Check channel permissions and ensure campaigns are cached.`,
      );
      return;
    }

    await interaction.reply({
      content: nextDigestChannel
        ? `Daily Top-5 Digest scheduled for <#${nextDigestChannel}> at **${String(nextHour).padStart(2, '0')}:00 UTC** each day.`
        : 'Disabled Daily Top-5 Digest for this server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'pause' || sub === 'resume') {
    const routes = ctx.store.getRoutesForGuild(guildId);
    if (routes.length === 0) {
      await interaction.reply({
        content: 'No saved routes yet. Set one up with `/setup channel` or `/route add`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const paused = sub === 'pause';
    for (const r of routes) {
      ctx.store.saveRoute({ ...r, paused });
    }

    await interaction.reply({
      content: paused
        ? `Paused **${routes.length}** route(s) for this server.`
        : `Resumed **${routes.length}** route(s) for this server.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // sub === 'view'
  const routes = ctx.store.getRoutesForGuild(guildId);
  const extras = ctx.store.getGuildExtras(guildId);
  const routeLines =
    routes.length > 0
      ? routes.map(
          (r) =>
            `• **${r.label}** (<#${r.channelId}>) — ${r.delayMinutes > 0 ? `${r.delayMinutes}m delay` : 'Instant'} • ${r.paused ? 'PAUSED' : 'Active'} • Pings: ${r.pingRoleIds.length > 0 ? r.pingRoleIds.map((id) => `<@&${id}>`).join(' ') : 'None'}`,
        )
      : current.channelId
        ? [`• **Default** (<#${current.channelId}>) — Instant`]
        : ['None configured'];

  await interaction.reply({
    content: [
      '**Server Configuration**',
      ...routeLines,
      '',
      `• **Bot Logs:** ${extras?.adminLogChannelId ? `<#${extras.adminLogChannelId}>` : 'Not set'}`,
      `• **Daily Digest:** ${extras?.digestChannelId ? `<#${extras.digestChannelId}> at ${String(extras.digestHourUtc).padStart(2, '0')}:00 UTC` : 'Not set'}`,
    ].join('\n'),
    allowedMentions: { parse: [] },
    flags: MessageFlags.Ephemeral,
  });
}

// -----------------------------------------------------------------------------
// /sponsor (Gold Sponsored Announcements + Click Analytics)
// -----------------------------------------------------------------------------

async function handleSponsorCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({
      content: '`/sponsor` can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const sub = interaction.options.getSubcommand();

  if (sub === 'stats') {
    const id = interaction.options.getString('id')?.trim();
    if (id) {
      const post = ctx.store.getSponsoredPost(id);
      if (!post || post.guildId !== interaction.guildId) {
        await interaction.reply({
          content: `No sponsored post found with Ref ID \`${id}\`.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const embed = new EmbedBuilder()
        .setColor(0xf59e0b)
        .setTitle(`Sponsored Analytics — ${post.brand}`)
        .setDescription(`**${post.title}**\nChannel: <#${post.channelId}>`)
        .addFields(
          { name: 'Total Clicks', value: `**${post.totalClicks}**`, inline: true },
          { name: 'Unique Clippers', value: `**${post.uniqueClicks}**`, inline: true },
          { name: 'Ref ID', value: `\`${post.id}\``, inline: true },
        )
        .setTimestamp(new Date(post.createdAt));

      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }

    const posts = ctx.store.listSponsoredPosts(interaction.guildId, 10);
    if (posts.length === 0) {
      await interaction.reply({
        content: 'No sponsored campaigns posted in this server yet. Use `/sponsor post` to publish one!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const lines = posts.map(
      (p) =>
        `• \`#${p.id}\` **${p.brand}** — ${p.title}\n  **${p.totalClicks}** total clicks (**${p.uniqueClicks}** unique clippers) • <#${p.channelId}>`,
    );

    await interaction.reply({
      content: `**Sponsored Campaign Click Analytics (Recent ${posts.length})**\n\n${lines.join('\n\n')}`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // sub === 'post'
  const brand = interaction.options.getString('brand', true).trim();
  const title = interaction.options.getString('title', true).trim();
  const url = interaction.options.getString('url', true).trim();
  const payout = interaction.options.getString('payout', true).trim();
  const budget = interaction.options.getString('budget')?.trim() || null;
  const platforms = interaction.options.getString('platforms')?.trim() || null;
  const description = interaction.options.getString('description')?.trim() || null;
  const bannerUrl = interaction.options.getString('banner_url')?.trim() || null;
  const explicitChannel = interaction.options.getChannel('channel');
  const pingRoles = interaction.options.getBoolean('ping_roles') ?? true;
  const ctaLabel = interaction.options.getString('cta_label')?.trim() || 'Join Sponsored Campaign';

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Invalid');
  } catch {
    await interaction.reply({
      content: 'Please provide a valid `https://...` URL for the sponsored campaign.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const primary = getOrDefaultPrimaryRoute(interaction.guildId, ctx);
  const targetChannelId = explicitChannel?.id || primary.channelId || interaction.channelId;
  const targetChannel = await interaction.client.channels.fetch(targetChannelId).catch(() => null);

  if (!isSendableChannel(targetChannel)) {
    await interaction.reply({
      content: `Could not access <#${targetChannelId}>. Check bot permissions there.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const record = ctx.store.createSponsoredPost({
    guildId: interaction.guildId,
    channelId: targetChannelId,
    messageId: null,
    brand,
    title,
    url,
    payoutLabel: payout,
    budgetLabel: budget,
    ctaLabel,
    createdBy: interaction.user.id,
  });

  const embed = buildSponsoredEmbed({
    brand,
    title,
    payoutLabel: payout,
    budgetLabel: budget,
    platformsLabel: platforms,
    description,
    bannerUrl,
    sponsoredId: record.id,
  });
  const row = buildSponsoredActionRow(record.id, ctaLabel);

  const routeForTarget = ctx.store.getRoute(interaction.guildId, targetChannelId) ?? primary;
  const roleIds = pingRoles ? routeForTarget.pingRoleIds : [];
  const pingPrefix = roleIds.length > 0 ? `${roleIds.map((id) => `<@&${id}>`).join(' ')} ` : '';

  const sentMsg = (await targetChannel.send({
    content: `${pingPrefix}⭐ **Featured Sponsored Campaign from ${brand}!**`,
    embeds: [embed],
    components: [row],
    allowedMentions: roleIds.length > 0 ? { roles: roleIds } : { parse: [] },
  })) as { id?: string };

  if (sentMsg?.id) {
    ctx.store.updateSponsoredMessageId(record.id, sentMsg.id);
  }

  await interaction.reply({
    content: `Published sponsored campaign to <#${targetChannelId}>!\nTrack clicks anytime with \`/sponsor stats id:${record.id}\`.`,
    flags: MessageFlags.Ephemeral,
  });
}

// -----------------------------------------------------------------------------
// /calc (Clipper Earnings Calculator)
// -----------------------------------------------------------------------------

async function handleCalcCommand(interaction: ChatInputCommandInteraction): Promise<void> {
  const viewsRaw = interaction.options.getString('views', true);
  const cpm = interaction.options.getNumber('cpm', true);
  const maxPayout = interaction.options.getNumber('max_payout');
  const isPublic = interaction.options.getBoolean('public') ?? false;

  const views = parseViewCount(viewsRaw);
  if (views === null || views <= 0) {
    await interaction.reply({
      content: `Couldn't parse \`${viewsRaw}\` as a view count. Try formats like \`50k\`, \`250k\`, \`1.5m\`, or \`100000\`.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const calc = calculateEarnings(views, cpm, maxPayout);
  const milestones = [10_000, 100_000, 500_000, 1_000_000].map((v) => {
    const m = calculateEarnings(v, cpm, maxPayout);
    return `• **${formatCompactNumber(v)} views:** ${formatUsd(m.cappedUsd, 2)}${m.wasCapped ? ' *(capped)*' : ''}`;
  });

  const embed = new EmbedBuilder()
    .setColor(0x10b981)
    .setTitle('Clipper Earnings Calculator')
    .addFields(
      { name: 'Target Views', value: `**${views.toLocaleString('en-US')}**`, inline: true },
      { name: 'CPM Rate', value: `**${formatUsd(cpm, 2)} / 1K**`, inline: true },
      {
        name: 'Estimated Payout',
        value: `**${formatUsd(calc.cappedUsd, 2)}**${calc.wasCapped ? ` *(capped from ${formatUsd(calc.grossUsd, 2)})*` : ''}`,
        inline: true,
      },
      { name: 'Quick Milestones at This CPM', value: milestones.join('\n'), inline: false },
    );

  await interaction.reply({
    embeds: [embed],
    flags: isPublic ? undefined : MessageFlags.Ephemeral,
  });
}

// -----------------------------------------------------------------------------
// /tools (Affiliate Clipper Toolkit & Resources Panel)
// -----------------------------------------------------------------------------

async function handleToolsCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const isPublic = interaction.options.getBoolean('public') ?? false;
  const targetChannelOpt = interaction.options.getChannel('channel');
  const tools = loadAffiliateTools(ctx.config.toolsConfigPath);
  const embed = buildToolsEmbed(tools, ctx.config.brandName);

  const wantsChannelPost = Boolean(targetChannelOpt) || isPublic;
  if (wantsChannelPost && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
    await interaction.reply({
      embeds: [embed],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (targetChannelOpt) {
    const ch = await interaction.client.channels.fetch(targetChannelOpt.id).catch(() => null);
    if (!isSendableChannel(ch)) {
      await interaction.reply({
        content: `Could not post to <#${targetChannelOpt.id}>. Check bot permissions.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await ch.send({ embeds: [embed], allowedMentions: { parse: [] } });
    await interaction.reply({
      content: `Posted Clipper Toolkit & Resources panel to <#${targetChannelOpt.id}>!`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.reply({
    embeds: [embed],
    flags: isPublic ? undefined : MessageFlags.Ephemeral,
  });
}

// -----------------------------------------------------------------------------
// /license (Free vs Pro SaaS Licensing, Whop Validation, Owner Key Generator)
// -----------------------------------------------------------------------------

async function handleLicenseCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const sub = interaction.options.getSubcommand();

  if (sub === 'generate') {
    if (!ctx.licensing.isBotOwner(interaction.user.id)) {
      await interaction.reply({
        content: 'Only configured `BOT_OWNER_IDS` can generate Pro license keys.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const days = interaction.options.getInteger('days') ?? 30;
    const key = ctx.store.createLicenseKey(days, interaction.user.id);
    await interaction.reply({
      content: `Generated new Pro license key (**${days === 0 ? 'Lifetime' : `${days} days`}**):\n\`\`\`\n${key}\n\`\`\`\nBuyer runs \`/license activate key:${key}\` inside their Discord server to unlock Pro.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'grant') {
    if (!ctx.licensing.isBotOwner(interaction.user.id)) {
      await interaction.reply({
        content: 'Only configured `BOT_OWNER_IDS` can grant Pro licenses.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const targetGuild = interaction.options.getString('guild_id', true).trim();
    const days = interaction.options.getInteger('days') ?? 30;
    const expiresAt =
      days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;

    ctx.store.saveServerLicense({
      guildId: targetGuild,
      tier: 'pro',
      source: 'owner',
      licenseKey: null,
      expiresAt,
    });

    await interaction.reply({
      content: `Granted **PRO** to server \`${targetGuild}\` (${expiresAt ? `expires <t:${Math.floor(Date.parse(expiresAt) / 1000)}:R>` : 'Lifetime'}).`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (!interaction.guildId) {
    await interaction.reply({
      content: 'Run `/license status` or `/license activate` inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (sub === 'activate') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      await interaction.reply({
        content: 'You need **Manage Server** permission to activate a license for this server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const key = interaction.options.getString('key', true);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const res = await ctx.licensing.activateKey(interaction.guildId, key);
    if (!res.ok) {
      await interaction.editReply(`Activation failed: ${res.reason}`);
      return;
    }

    await interaction.editReply(
      `**PRO unlocked for this server!** (Source: \`${res.source}\`${res.expiresAt ? ` • Expires <t:${Math.floor(Date.parse(res.expiresAt) / 1000)}:R>` : ' • Lifetime'})\nYou now have instant alerts (0m delay), unlimited channel routes, all sites, custom CPM/budget filters, role pings, and restock/80% full alerts.`,
    );
    return;
  }

  // sub === 'status'
  const info = ctx.licensing.resolveGuildTier(
    interaction.guildId,
    hasDiscordProEntitlement(interaction, ctx.config),
  );
  const embed = new EmbedBuilder()
    .setColor(info.tier === 'pro' ? 0x22c55e : 0x64748b)
    .setTitle(`Server Plan: ${info.tier.toUpperCase()}`)
    .addFields(
      { name: 'Source', value: info.source, inline: true },
      {
        name: 'Expires',
        value: info.expiresAt ? `<t:${Math.floor(Date.parse(info.expiresAt) / 1000)}:R>` : 'Never',
        inline: true,
      },
      { name: 'SaaS Mode', value: ctx.config.saasMode ? 'Enabled' : 'Personal Mode (All Pro)', inline: true },
      {
        name: 'Active Limits',
        value: [
          `• Max Routes: **${info.limits.maxRoutes}**`,
          `• Min Delay: **${info.limits.minDelayMinutes} min**`,
          `• Max Sites: **${info.limits.maxSites}**`,
          `• Custom CPM/Budget Filters: **${info.limits.allowCustomFilters ? 'Yes' : 'No'}**`,
          `• Role Pings & Restock/80% Alerts: **${info.limits.allowRolePings ? 'Yes' : 'No'}**`,
        ].join('\n'),
        inline: false,
      },
    );

  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

// -----------------------------------------------------------------------------
// /welcome-panel (Pinned #start-here Onboarding Card for clipnetwork.io)
// -----------------------------------------------------------------------------

async function handleWelcomePanelCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const targetChannelOpt = interaction.options.getChannel('channel');
  const alertsChannelOpt = interaction.options.getChannel('alerts_channel');
  const websiteUrl = interaction.options.getString('website_url')?.trim() || ctx.config.brandUrl;
  const shouldPin = interaction.options.getBoolean('pin') ?? false;

  try {
    const parsed = new URL(websiteUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Invalid');
  } catch {
    await interaction.reply({
      content: 'Please provide a valid `https://...` URL for `website_url`.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const targetChannelId = targetChannelOpt?.id || interaction.channelId;
  const targetChannel = await interaction.client.channels.fetch(targetChannelId).catch(() => null);
  if (!isSendableChannel(targetChannel)) {
    await interaction.reply({
      content: `Could not post to <#${targetChannelId}>. Make sure the bot has **View Channel**, **Send Messages**, and **Embed Links** permissions there.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const primaryRoute = interaction.guildId ? ctx.store.getChannelSettings(interaction.guildId) : null;
  const alertsChannelId =
    alertsChannelOpt?.id || primaryRoute?.channelId || ctx.config.defaultChannelId;

  const activeSiteCount = ctx.config.enabledSites.filter(
    (s) => s !== 'custom' || ctx.config.customFeedUrls.length > 0,
  ).length;

  const embed = buildWelcomePanelEmbed({
    brandName: ctx.config.brandName,
    brandUrl: websiteUrl,
    alertsChannelId,
    totalCampaigns: ctx.store.getTotalCampaignCount(),
    siteCount: activeSiteCount,
  });
  const row = buildWelcomePanelActionRow(ctx.config.brandName, websiteUrl);

  const sent = (await targetChannel.send({
    embeds: [embed],
    components: row ? [row] : [],
    allowedMentions: { parse: [] },
  })) as { pin?: () => Promise<unknown> };

  let pinNote = '';
  if (shouldPin && typeof sent?.pin === 'function') {
    try {
      await sent.pin();
      pinNote = ' and pinned it';
    } catch {
      pinNote = ' *(could not auto-pin — grant Manage Messages or pin it manually)*';
    }
  }

  await interaction.reply({
    content: `Posted the **${ctx.config.brandName}** welcome card to <#${targetChannelId}>${pinNote}!`,
    flags: MessageFlags.Ephemeral,
  });
}

// -----------------------------------------------------------------------------
// /status
// -----------------------------------------------------------------------------

async function handleStatusCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const guildId = interaction.guildId;
  const routes = guildId ? ctx.store.getRoutesForGuild(guildId) : [];
  const extras = guildId ? ctx.store.getGuildExtras(guildId) : null;
  const tierInfo = guildId
    ? ctx.licensing.resolveGuildTier(guildId, hasDiscordProEntitlement(interaction, ctx.config))
    : { tier: 'pro' as const, source: 'owner' as const, expiresAt: null };

  const embed = buildStatusEmbed({
    runs: ctx.store.getScrapeRuns(),
    countsBySite: ctx.store.getCampaignCountsBySite(),
    totalCampaigns: ctx.store.getTotalCampaignCount(),
    pendingDeliveries: ctx.store.getPendingDeliveryCount(),
    pollIntervalMinutes: ctx.config.pollIntervalMinutes,
    enabledSites: ctx.config.enabledSites,
    routes,
    extras,
    tier: tierInfo.tier,
    tierSource: tierInfo.source,
    tierExpiresAt: tierInfo.expiresAt,
    defaultChannelId: ctx.config.defaultChannelId,
    defaultPingRoleIds: ctx.config.defaultPingRoleIds,
  });

  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

// -----------------------------------------------------------------------------
// /push-all
// -----------------------------------------------------------------------------

async function handlePushAllCommand(
  interaction: ChatInputCommandInteraction,
  ctx: CommandContext,
): Promise<void> {
  const site = interaction.options.getString('site') as SiteId | null;
  const platform = interaction.options.getString('platform') as SocialPlatform | null;
  const minCpm = interaction.options.getNumber('min_cpm') ?? undefined;
  const minBudget = interaction.options.getNumber('min_budget') ?? undefined;
  const explicitChannel = interaction.options.getChannel('channel');
  const layout = (interaction.options.getString('layout') as 'batched' | 'cards' | null) ?? 'batched';
  const pingRoles = interaction.options.getBoolean('ping_roles') ?? false;
  const limit = interaction.options.getInteger('limit') ?? undefined;
  const fresh = interaction.options.getBoolean('fresh') ?? true;

  const primary = interaction.guildId ? getOrDefaultPrimaryRoute(interaction.guildId, ctx) : null;
  const targetChannelId =
    explicitChannel?.id || primary?.channelId || ctx.config.defaultChannelId || interaction.channelId;

  if (activePushChannels.has(targetChannelId)) {
    await interaction.reply({
      content: `A \`/push-all\` job is already running for <#${targetChannelId}>. Wait for it to finish or click its **Stop Push** button.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const targetChannel = await interaction.client.channels.fetch(targetChannelId).catch(() => null);
  if (!isSendableChannel(targetChannel)) {
    await interaction.reply({
      content: `Could not access <#${targetChannelId}>. Make sure the bot has **View Channel**, **Send Messages**, and **Embed Links** permissions there.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  activePushChannels.add(targetChannelId);

  let cancelled = false;
  const stopButtonId = `stop-push-${interaction.id}`;
  const buildStopRow = (disabled = false) =>
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(stopButtonId)
        .setLabel(disabled ? 'Stopping…' : 'Stop Push')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(disabled),
    );

  try {
    let sourceCampaigns: Campaign[] = [];
    if (fresh) {
      await interaction.editReply('Scraping live clipping campaigns from all enabled sites…');
      const summary = await ctx.scheduler.runCycle({
        sites: site ? [site] : undefined,
        postToChannels: false,
      });
      if (summary.skippedReason) {
        await interaction.editReply(`Skipped: ${summary.skippedReason} Try again in a few seconds.`);
        return;
      }
      sourceCampaigns = summary.campaigns;
    } else {
      sourceCampaigns = ctx.store.queryCampaigns();
    }

    const filtered = sortCampaignsNewestFirst(
      sourceCampaigns.filter((c) =>
        matchesFilter(c, {
          sites: site ? [site] : undefined,
          platforms: platform ? [platform] : undefined,
          minCpmUsd: minCpm,
          minBudgetUsd: minBudget,
        }),
      ),
    );

    const toPush = limit && limit > 0 ? filtered.slice(0, limit) : filtered;
    if (toPush.length === 0) {
      await interaction.editReply('No active campaigns matched your filters.');
      return;
    }

    const progressMessage = await interaction.editReply({
      content: `Pushing **${toPush.length}** live clipping campaigns to <#${targetChannelId}> (${layout === 'batched' ? '5 per message' : '1 card + buttons per message'})…\nProgress: **0 / ${toPush.length}**`,
      components: [buildStopRow(false)],
    });

    const collector = progressMessage.createMessageComponentCollector({
      componentType: ComponentType.Button,
      filter: (btn) => btn.customId === stopButtonId && btn.user.id === interaction.user.id,
      max: 1,
      time: 14 * 60 * 1000,
    });

    collector.on('collect', async (btn) => {
      cancelled = true;
      await btn
        .update({
          content: `Stopping push to <#${targetChannelId}> after current message…`,
          components: [buildStopRow(true)],
        })
        .catch(() => {});
    });

    const routeForChannel = interaction.guildId
      ? (ctx.store.getRoute(interaction.guildId, targetChannelId) ?? primary)
      : primary;
    const roleIds = pingRoles ? (routeForChannel?.pingRoleIds ?? ctx.config.defaultPingRoleIds) : [];
    const rolePrefix = roleIds.length > 0 ? `${roleIds.map((id) => `<@&${id}>`).join(' ')}\n` : '';
    const siteLabel = site ? SITE_META[site].name : 'all monitored sites';

    const batchBrandRow = ctx.config.showBrandButton
      ? buildDigestActionRow(ctx.config.brandName, ctx.config.brandUrl)
      : null;

    try {
      await targetChannel.send({
        content: `${rolePrefix}**All Active Clipping Campaigns (${toPush.length})** from **${siteLabel}** — *Powered by ${ctx.config.brandName}*:`,
        components: batchBrandRow ? [batchBrandRow] : [],
        allowedMentions: roleIds.length > 0 ? { roles: roleIds } : { parse: [] },
      });
    } catch (err) {
      collector.stop();
      const msg = err instanceof Error ? err.message : String(err);
      await interaction.editReply({
        content: `Failed to send to <#${targetChannelId}>: \`${msg}\`.\nMake sure the bot has **Send Messages** and **Embed Links** permissions in that channel.`,
        components: [],
      });
      return;
    }

    await sleep(1_150);

    const ordered = [...toPush].reverse();
    let sentCampaigns = 0;
    let failedCampaigns = 0;
    const postedUids: string[] = [];

    if (layout === 'batched') {
      const BATCH_SIZE = 5;
      for (let i = 0; i < ordered.length; i += BATCH_SIZE) {
        if (cancelled) break;
        const batch = ordered.slice(i, i + BATCH_SIZE);
        const embeds = batch.map((c) =>
          buildCampaignEmbed(c, {
            isNew: false,
            footerCta: routeForChannel?.footerCta,
            showEarningsEstimate: false, // keep batched embeds concise under Discord's 6,000-char limit
            referrals: ctx.config.referrals,
            brandName: ctx.config.brandName,
          }),
        );

        try {
          await targetChannel.send({
            embeds,
            components: batchBrandRow ? [batchBrandRow] : [],
            allowedMentions: { parse: [] },
          });
          sentCampaigns += batch.length;
          postedUids.push(...batch.map((c) => c.uid));
        } catch (err) {
          console.error('[Discord] /push-all batch failed:', err);
          failedCampaigns += batch.length;
        }

        if (sentCampaigns % 25 === 0 || i + BATCH_SIZE >= ordered.length) {
          await interaction
            .editReply({
              content: `Pushing **${toPush.length}** live clipping campaigns to <#${targetChannelId}>…\nProgress: **${sentCampaigns} / ${toPush.length}**`,
              components: [buildStopRow(cancelled)],
            })
            .catch(() => {});
        }

        if (i + BATCH_SIZE < ordered.length && !cancelled) {
          await sleep(1_150);
        }
      }
    } else {
      for (let i = 0; i < ordered.length; i++) {
        if (cancelled) break;
        const campaign = ordered[i];
        const embed = buildCampaignEmbed(campaign, {
          isNew: false,
          footerCta: routeForChannel?.footerCta,
          showEarningsEstimate: true,
          referrals: ctx.config.referrals,
          brandName: ctx.config.brandName,
        });
        const row = buildCampaignActionRow(campaign, {
          referrals: ctx.config.referrals,
          includeWatch: true,
          brandName: ctx.config.brandName,
          brandUrl: ctx.config.brandUrl,
          showBrandButton: ctx.config.showBrandButton,
        });

        try {
          await targetChannel.send({
            embeds: [embed],
            components: row ? [row] : [],
            allowedMentions: { parse: [] },
          });
          sentCampaigns++;
          postedUids.push(campaign.uid);
        } catch (err) {
          console.error(`[Discord] /push-all failed for ${campaign.uid}:`, err);
          failedCampaigns++;
        }

        if (sentCampaigns % 10 === 0 || i + 1 >= ordered.length) {
          await interaction
            .editReply({
              content: `Pushing **${toPush.length}** live clipping campaigns to <#${targetChannelId}>…\nProgress: **${sentCampaigns} / ${toPush.length}**`,
              components: [buildStopRow(cancelled)],
            })
            .catch(() => {});
        }

        if (i + 1 < ordered.length && !cancelled) {
          await sleep(1_150);
        }
      }
    }

    collector.stop();

    if (postedUids.length > 0) {
      ctx.store.markPostedToChannel(targetChannelId, postedUids);
    }

    const statusLine = cancelled
      ? `Stopped early. Pushed **${sentCampaigns} / ${toPush.length}** campaigns to <#${targetChannelId}>.`
      : `Done! Pushed **${sentCampaigns}** live clipping campaigns to <#${targetChannelId}>${failedCampaigns > 0 ? ` (${failedCampaigns} failed)` : ''}.`;

    await interaction
      .editReply({
        content: statusLine,
        components: [],
      })
      .catch(() => {});
  } finally {
    activePushChannels.delete(targetChannelId);
  }
}
