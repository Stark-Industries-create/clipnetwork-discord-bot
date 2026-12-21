import fs from 'node:fs';
import path from 'node:path';
import type { ReferralParams } from '../config.js';
import type { AffiliateTool, SiteId } from '../types.js';

/**
 * Appends configured referral/affiliate query parameters (e.g. "ref=clipnetwork" or
 * "utm_source=clipnetwork&ref=abc") cleanly to an outgoing campaign URL.
 */
export function applyReferralUrl(url: string, site: SiteId, referrals: ReferralParams): string {
  const paramString = site !== 'custom' ? referrals[site] : undefined;
  if (!paramString) return url;

  try {
    const parsed = new URL(url);
    const extra = new URLSearchParams(paramString.replace(/^\?/, ''));
    for (const [key, val] of extra.entries()) {
      if (key && !parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, val);
      }
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

const DEFAULT_TOOLS: AffiliateTool[] = [
  {
    name: 'OpusClip',
    category: 'AI Clipping',
    description: 'Auto-cut long podcasts & VODs into captioned viral vertical clips in minutes.',
    url: 'https://www.opus.pro/',
    badge: 'Popular',
  },
  {
    name: 'CapCut',
    category: 'Video Editing',
    description: 'Fast short-form editor with auto-captions, hooks, and TikTok/Reels presets.',
    url: 'https://www.capcut.com/',
    badge: 'Free / Pro',
  },
  {
    name: 'Content Rewards (Whop)',
    category: 'Campaign Platforms',
    description: '100+ live pay-per-view clipping & UGC campaigns with verified payouts.',
    url: 'https://contentrewards.com/c/discover/clipping',
  },
  {
    name: 'Clipster',
    category: 'Campaign Platforms',
    description: 'Music, creator, and brand clipping campaigns with high CPM tiers.',
    url: 'https://www.clipster.com/discover',
  },
  {
    name: 'Vyro',
    category: 'Campaign Platforms',
    description: 'Enterprise brand & major creator clipping campaigns.',
    url: 'https://vyro.com/campaigns',
  },
  {
    name: 'Vues',
    category: 'Campaign Platforms',
    description: 'Automated pay-per-view brand clipping programs across TikTok, IG, YT & X.',
    url: 'https://vues.app/campaigns',
  },
];

export function loadAffiliateTools(configPath: string): AffiliateTool[] {
  try {
    const resolved = path.resolve(configPath);
    if (!fs.existsSync(resolved)) return DEFAULT_TOOLS;
    const raw = JSON.parse(fs.readFileSync(resolved, 'utf8')) as unknown;
    if (!Array.isArray(raw)) return DEFAULT_TOOLS;
    const valid = raw.filter(
      (item): item is AffiliateTool =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as AffiliateTool).name === 'string' &&
        typeof (item as AffiliateTool).url === 'string',
    );
    return valid.length > 0 ? valid : DEFAULT_TOOLS;
  } catch {
    return DEFAULT_TOOLS;
  }
}
