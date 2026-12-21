import { formatCompactNumber, formatUsd } from './format.js';

/**
 * Parses human-friendly view counts such as "250k", "1.5M", "50,000", or "1000000".
 */
export function parseViewCount(input: string): number | null {
  const cleaned = input.trim().toLowerCase().replace(/[,\s_]/g, '');
  const match = cleaned.match(/^(\d+(?:\.\d+)?)([kmb])?$/);
  if (!match) return null;

  const base = Number(match[1]);
  if (!Number.isFinite(base) || base < 0) return null;

  const suffix = match[2];
  const multiplier = suffix === 'k' ? 1_000 : suffix === 'm' ? 1_000_000 : suffix === 'b' ? 1_000_000_000 : 1;
  return Math.round(base * multiplier);
}

export interface EarningsCalculation {
  views: number;
  cpmUsd: number;
  grossUsd: number;
  cappedUsd: number;
  wasCapped: boolean;
}

export function calculateEarnings(
  views: number,
  cpmUsd: number,
  maxPayoutUsd?: number | null,
): EarningsCalculation {
  const grossUsd = Number(((views / 1_000) * cpmUsd).toFixed(2));
  const hasCap = typeof maxPayoutUsd === 'number' && Number.isFinite(maxPayoutUsd) && maxPayoutUsd > 0;
  const cappedUsd = hasCap ? Math.min(grossUsd, maxPayoutUsd) : grossUsd;
  return {
    views,
    cpmUsd,
    grossUsd,
    cappedUsd,
    wasCapped: hasCap && grossUsd > maxPayoutUsd,
  };
}

/**
 * Compact one-line payout estimate shown inside campaign embeds.
 */
export function formatQuickEarningsLine(cpmUsd: number | null, maxPayoutUsd: number | null): string | null {
  if (cpmUsd === null || !Number.isFinite(cpmUsd) || cpmUsd <= 0) return null;

  const milestones = [100_000, 500_000, 1_000_000];
  const parts = milestones.map((views) => {
    const calc = calculateEarnings(views, cpmUsd, maxPayoutUsd);
    const amount = formatUsd(calc.cappedUsd);
    return `${formatCompactNumber(views)} → **${amount}**${calc.wasCapped ? ' (cap)' : ''}`;
  });
  return parts.join(' • ');
}
