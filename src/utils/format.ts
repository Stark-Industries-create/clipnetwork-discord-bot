import type { SocialPlatform } from '../types.js';

export function formatUsd(amount: number, decimals?: number): string {
  if (!Number.isFinite(amount)) return '$0';
  const frac = decimals ?? (amount < 10 && !Number.isInteger(amount) ? 2 : amount < 100 && !Number.isInteger(amount) ? 2 : 0);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: frac,
    maximumFractionDigits: frac,
  }).format(amount);
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}

export function formatProgressBar(percent: number | null, segments = 10): string {
  if (percent === null || !Number.isFinite(percent)) return 'N/A';
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * segments);
  const empty = segments - filled;
  return `${'█'.repeat(filled)}${'░'.repeat(empty)} ${clamped.toFixed(0)}% spent`;
}

const PLATFORM_LABELS: Record<SocialPlatform, string> = {
  tiktok: 'TikTok',
  instagram: 'Instagram',
  youtube: 'YouTube',
  x: 'X (Twitter)',
};

export function formatPlatforms(platforms: SocialPlatform[]): string {
  if (platforms.length === 0) return 'See campaign brief';
  return platforms.map((p) => PLATFORM_LABELS[p]).join(' • ');
}

export function normalizePlatform(raw: string): SocialPlatform | null {
  const s = raw.toLowerCase();
  if (s.includes('tiktok')) return 'tiktok';
  if (s.includes('instagram') || s === 'ig' || s.includes('reel')) return 'instagram';
  if (s.includes('youtube') || s === 'yt' || s.includes('shorts')) return 'youtube';
  if (s === 'x' || s.includes('twitter') || s.endsWith('_x')) return 'x';
  return null;
}

export function normalizePlatformList(values: unknown): SocialPlatform[] {
  if (!Array.isArray(values)) return [];
  const out = new Set<SocialPlatform>();
  for (const v of values) {
    if (typeof v === 'string') {
      const normalized = normalizePlatform(v);
      if (normalized) out.add(normalized);
    }
  }
  return Array.from(out);
}

export function truncate(text: string | null | undefined, maxLength: number): string {
  if (!text) return '';
  const cleaned = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function toNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/[$,\s]/g, '');
    if (!cleaned) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function formatEnumLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const stripped = raw
    .replace(/^CAMPAIGN_(?:TYPE|CATEGORY|CONTENT_TYPE)_/i, '')
    .replace(/_/g, ' ')
    .trim();
  if (!stripped) return null;
  return stripped
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}
