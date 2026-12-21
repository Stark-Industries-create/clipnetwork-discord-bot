import { loadScraperConfig } from '../config.js';
import { createScrapers, runScrapers } from '../scrapers/index.js';
import { formatPlatforms, formatUsd } from '../utils/format.js';

async function main(): Promise<void> {
  const config = loadScraperConfig();
  const scrapers = createScrapers(config);
  const sites = config.enabledSites.filter(
    (s) => s !== 'custom' || config.customFeedUrls.length > 0,
  );

  console.log(`Testing ${sites.length} clipping campaign scrapers: ${sites.join(', ')}\n`);

  const results = await runScrapers(scrapers, sites);
  let hasError = false;

  for (const res of results) {
    console.log('============================================================');
    console.log(`${res.siteName} (${res.site}) — ${res.durationMs}ms`);
    if (res.error) {
      hasError = true;
      console.error(`  ERROR: ${res.error}`);
      continue;
    }

    console.log(`  Found ${res.campaigns.length} active campaigns`);
    for (const c of res.campaigns.slice(0, 3)) {
      const budget =
        c.budgetRemainingUsd !== null && c.budgetTotalUsd !== null
          ? `${formatUsd(c.budgetRemainingUsd)} / ${formatUsd(c.budgetTotalUsd)}`
          : c.budgetTotalUsd !== null
            ? formatUsd(c.budgetTotalUsd)
            : 'N/A';

      console.log(`  - ${c.title}`);
      console.log(
        `    Payout: ${c.payoutLabel} | Budget: ${budget} | Platforms: ${formatPlatforms(c.platforms)}`,
      );
      console.log(`    URL: ${c.url}`);
    }
  }

  console.log('\nDone.');
  process.exit(hasError ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
