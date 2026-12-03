/**
 * Increment 9A — Phase 2 (Store 3/5): PriceOye Zero-Miss Sitemap Diff & Backfill
 */

import { PriceOyeScraper } from '../apps/scraper/src/scrapers/stores/PriceOyeScraper';
import { fetchWithBackoff, loadCrawlCheckpoint, saveCrawlCheckpoint } from '../apps/scraper/src/scripts/crawl-checkpoint';
import { createIndexedIngestionService } from './lib/indexed-ingestion';
import {
  USER_AGENT,
  autoSeedBrandsFromNames,
  ensureExtendedCategories,
  getExistingStoreOfferUrls,
  getStoreOfferCount,
  loadCatalogMeta,
  sleep,
} from './lib/ingest-helpers';
import {
  PoliteRateGate,
  ShardLockManager,
  ingestShardedItem,
  interleaveByShard,
  normalizeUrlDedupKey,
} from './lib/batch-runner';
import {
  createSupabaseAdmin,
  enforce9aStorageGuardrail,
  fetchXmlLocsWithRetry,
  getActiveStore,
  savePhase2Report,
  Store9aBackfillReport,
} from './lib/phase2-9a-utils';

const PRICEOYE_EXCLUDED_ROOTS = new Set([
  'store', 'sale', 'login', 'orders', 'account', 'search', 'blog', 'psl',
  'daraz', 'goto', 'homeshopping', 'hummart', 'ishopping', 'mega', 'metro',
  'mi', 'mygerrys', 'myshop', 'shophive', 'symbios', 'telemart', 'vmart', 'yayvo',
]);

function mapPriceOyeCategoryHint(catSlug: string): string {
  const s = (catSlug || '').toLowerCase();
  if (s === 'mobiles') return 'mobiles';
  if (s === 'tablets') return 'tablets';
  if (s === 'laptops') return 'laptops';
  if (s === 'smart-watches') return 'smart-watches';
  if (s.includes('earbud') || s.includes('speaker') || s.includes('headphone')) return 'headphones-audio';
  if (s.includes('power-bank') || s.includes('charger') || s.includes('cable') || s.includes('accessor')) {
    return 'computer-accessories';
  }
  if (s === 'ac') return 'air-conditioners';
  if (s === 'refrigerators') return 'refrigerators';
  if (s.includes('led-tv') || s.includes('tv')) return 'tvs';
  if (s.includes('bike') || s.includes('motorcycle')) return 'sports-fitness';
  return 'home-appliances';
}

async function main() {
  const supabase = createSupabaseAdmin();
  console.log('\n=================================================================');
  console.log('INCREMENT 9A PHASE 2 — PRICEOYE ZERO-MISS SITEMAP BACKFILL');
  console.log('=================================================================\n');

  await enforce9aStorageGuardrail(supabase, 'Pre-PriceOye 9A');
  await ensureExtendedCategories(supabase);

  const store = await getActiveStore(supabase, 'priceoye');
  const dbBefore = await getStoreOfferCount(supabase, store.id);
  const existingKeys = new Set([...(await getExistingStoreOfferUrls(supabase, store.id))].map(normalizeUrlDedupKey));

  const indexLocs = await fetchXmlLocsWithRetry('https://priceoye.pk/sitemap/sitemap-index.xml');
  const productSitemaps = indexLocs.filter((u) => u.includes('sitemap-product.xml') || /sitemap.*product.*\.xml$/i.test(u));
  if (productSitemaps.length === 0) {
    productSitemaps.push('https://priceoye.pk/sitemap/sitemap-product.xml');
  }

  const candidateMap = new Map<string, { url: string; categorySlug: string }>();
  for (const sm of Array.from(new Set(productSitemaps))) {
    if (sm.includes('compare')) continue;
    await sleep(300);
    const locs = await fetchXmlLocsWithRetry(sm);
    for (const rawUrl of locs) {
      try {
        const parsed = new URL(rawUrl);
        const segs = parsed.pathname.split('/').filter(Boolean);
        if (segs.length >= 2 && !PRICEOYE_EXCLUDED_ROOTS.has(segs[0].toLowerCase())) {
          const cleanUrl = `https://priceoye.pk/${segs.join('/')}`;
          candidateMap.set(normalizeUrlDedupKey(cleanUrl), {
            url: cleanUrl,
            categorySlug: mapPriceOyeCategoryHint(segs[0]),
          });
        }
      } catch {}
    }
  }

  // Ensure reported PriceOye Tab S11 Ultra PDP gets refreshed live & specs fixed if present
  const priorityRefreshUrls = new Set([
    'priceoye.pk/tablets/samsung/samsung-s11-ultra-12-256-wifi',
  ]);
  if (!candidateMap.has('priceoye.pk/tablets/samsung/samsung-s11-ultra-12-256-wifi')) {
    candidateMap.set('priceoye.pk/tablets/samsung/samsung-s11-ultra-12-256-wifi', {
      url: 'https://priceoye.pk/tablets/samsung/samsung-s11-ultra-12-256-wifi',
      categorySlug: 'tablets',
    });
  }

  const missingEntries = [...candidateMap.entries()].filter(
    ([k]) => !existingKeys.has(k) || priorityRefreshUrls.has(k)
  );
  console.log(
    `[PriceOye 9A] sitemapProductUrls=${candidateMap.size}, dbBefore=${dbBefore}, missingOrPriority=${missingEntries.length}`
  );

  let meta = await loadCatalogMeta(supabase);
  const indexed = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();
  const scraper = new PriceOyeScraper();
  const gate = new PoliteRateGate(80);
  const checkpoint = loadCrawlCheckpoint('priceoye_9a');

  const exclusions: Record<string, number> = {
    no_price_or_unpriced: 0,
    http_404_410: 0,
    validation_rejected: 0,
    fetch_errors: 0,
  };
  let ingestedNewOrRestored = 0;

  const interleaved = interleaveByShard(missingEntries, ([, item]) => {
    const segs = item.url.split('/').filter(Boolean);
    return segs[segs.length - 2] || item.categorySlug || 'misc';
  });

  let cursor = 0;
  let handled = 0;
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= interleaved.length) break;
      const [, item] = interleaved[i];
      await gate.waitTurn();
      try {
        const res = await fetchWithBackoff<string>(item.url, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
          timeout: 15000,
          maxRetries: 3,
          baseBackoffMs: 1200,
        });
        const finalUrl = res.request?.res?.responseUrl || item.url;
        const ext = typeof res.data === 'string' ? scraper.extractProductFromHtml(res.data, finalUrl) : null;
        if (!ext) {
          exclusions.no_price_or_unpriced++;
        } else {
          const valid = (scraper as any).validateProduct(ext);
          if (!valid) {
            exclusions.validation_rejected++;
          } else {
            if (valid.brand && !meta.brandsByLowerName.has(valid.brand.toLowerCase())) {
              await autoSeedBrandsFromNames(supabase, [valid.brand], meta);
              meta = await loadCatalogMeta(supabase);
            }
            const out = await ingestShardedItem({
              supabase,
              ingestion: indexed.ingestion,
              lockManager,
              scraped: valid,
              storeId: store.id,
              meta,
              hintCategorySlug: item.categorySlug,
              onProductMetaSynced: indexed.syncProductMeta,
            });
            if (out.ok) ingestedNewOrRestored++;
            else exclusions.validation_rejected++;
          }
        }
      } catch (err: any) {
        const st = err?.response?.status;
        if (st === 404 || st === 410) exclusions.http_404_410++;
        else exclusions.fetch_errors++;
      }
      checkpoint.processedUrls.push(item.url);
      handled++;
      if (handled % 100 === 0) {
        saveCrawlCheckpoint(checkpoint);
        console.log(`[PriceOye 9A] ${handled}/${interleaved.length} | ingested=${ingestedNewOrRestored} | excl=${JSON.stringify(exclusions)}`);
        await enforce9aStorageGuardrail(supabase, `PriceOye 9A (${handled})`);
      }
    }
  }

  await Promise.all(Array.from({ length: 10 }, () => worker()));
  saveCrawlCheckpoint(checkpoint);

  const postStats = await enforce9aStorageGuardrail(supabase, 'Post-PriceOye 9A');
  const dbAfter = await getStoreOfferCount(supabase, store.id);
  const report: Store9aBackfillReport = {
    generatedAt: new Date().toISOString(),
    storeSlug: 'priceoye',
    discoveredSitemapOrApi: candidateMap.size,
    dbBefore,
    missingGapTested: interleaved.length,
    ingestedNewOrRestored,
    dbAfter,
    exclusions,
    dbSizeMb: postStats.databaseMb,
    pctOfQuota: postStats.pctOfQuota,
  };
  savePhase2Report('9a-priceoye-report.json', report);
  console.log('\nPriceOye 9A Complete:', JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
