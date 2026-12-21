import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  type ButtonInteraction,
} from 'discord.js';
import type { CampaignStore } from '../storage/store.js';

export async function handleButtonInteraction(
  interaction: ButtonInteraction,
  store: CampaignStore,
): Promise<boolean> {
  const { customId } = interaction;

  // 1. Toggle DM reminder watch on a campaign
  if (customId.startsWith('watch:')) {
    const uid = customId.slice('watch:'.length);
    const campaign = store.getCampaignByUid(uid);
    const isNowWatching = store.toggleWatcher(interaction.user.id, uid);
    const label = campaign ? `**${campaign.title}**` : `campaign \`${uid}\``;

    await interaction.reply({
      content: isNowWatching
        ? `🔔 Now watching ${label}! I'll DM you if its budget hits **80% spent**, **restocks**, or **increases CPM**.\n*(Make sure server DMs are enabled. Click **Watch Alerts** again anytime to stop.)*`
        : `🔕 Stopped watching ${label}.`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  // 2. Sponsored campaign click tracker -> reveals direct link button
  if (customId.startsWith('sponsor_go:')) {
    const sponsoredId = customId.slice('sponsor_go:'.length);
    const post = store.recordSponsoredClick(sponsoredId, interaction.user.id);
    if (!post) {
      await interaction.reply({
        content: 'This sponsored campaign link is no longer available.',
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setLabel(`Open ${post.brand} Campaign`)
        .setStyle(ButtonStyle.Link)
        .setURL(post.url),
    );

    await interaction.reply({
      content: [
        `**${post.title}** (${post.brand})`,
        `• **Payout:** ${post.payoutLabel}${post.budgetLabel ? ` • **Budget:** ${post.budgetLabel}` : ''}`,
        'Click below to open the campaign brief and start clipping:',
      ].join('\n'),
      components: [row],
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  return false;
}
