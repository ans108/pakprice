/**
 * GitHub Actions Cron Entrypoint Wrapper
 * Delegates cleanly to the typed implementation inside @pakprice/scraper.
 */
import { runCiRefresh } from '../apps/scraper/src/scripts/ci-refresh-active-offers';

runCiRefresh()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[CI Refresh Wrapper] Non-fatal error:', err?.message || err);
    process.exit(0);
  });
