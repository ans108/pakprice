/**
 * Increment 9A — Phase 2 (Store 1/5): Al-Fatah Zero-Miss Sitemap + Store API + HTML Fallback Backfill
 */

import { decodeHtmlEntities } from '@pakprice/shared';
import { AlFatahScraper } from '../apps/scraper/src/scrapers/stores/AlFatahScraper';
import { normalizeWhitespace } from '../apps/scraper/src/utils/scraperUtils';
import { fetchWithBackoff } from '../apps/scraper/src/scripts/crawl-checkpoint';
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
  computeShardKey,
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

async function main() {
  const supabase = createSupabaseAdmin();
  console.log('\n=================================================================');
  console.log('INCREMENT 9A PHASE 2 — AL-FATAH ZERO-MISS SITEMAP & HTML BACKFILL');
  console.log('=================================================================\n');

  await enforce9aStorageGuardrail(supabase, 'Pre-AlFatah 9A');
  await ensureExtendedCategories(supabase);

  const store = await getActiveStore(supabase, 'al-fatah');
  const dbBefore = await getStoreOfferCount(supabase, store.id);
  const existingKeys = new Set([...(await getExistingStoreOfferUrls(supabase, store.id))].map(normalizeUrlDedupKey));
  const scraper = new AlFatahScraper();

  // 1. Sitemap Index -> all product-sitemap*.xml
  const sitemapIndexLocs = await fetchXmlLocsWithRetry('https://www.alfatah.com.pk/sitemap_index.xml');
  const productSitemaps = sitemapIndexLocs.filter((u) => u.includes('product-sitemap'));
  const sitemapUrlByKey = new Map<string, string>();
  for (const sm of productSitemaps) {
    await sleep(300);
    const locs = await fetchXmlLocsWithRetry(sm);
    for (const u of locs) {
      if (!u.includes('/product/')) continue;
      sitemapUrlByKey.set(normalizeUrlDedupKey(u), u);
    }
  }

  // 2. Full WooCommerce Store API sweep (including variable price_range items)
  const apiByKey = new Map<string, any>();
  const seedBrandSet = new Set<string>();
  let page = 1;
  let totalPages = 1;
  while (page <= totalPages) {
    await sleep(300);
    const res = await fetchWithBackoff<any[]>(
      `https://www.alfatah.com.pk/wp-json/wc/store/v1/products?per_page=100&page=${page}`,
      {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        timeout: 20000,
        maxRetries: 4,
        baseBackoffMs: 2000,
      }
    );
    const hdrPages = parseInt(String(res.headers?.['x-wp-totalpages'] || '0'), 10);
    if (hdrPages > totalPages) totalPages = hdrPages;
    const arr = Array.isArray(res.data) ? res.data : [];
    if (arr.length === 0) break;
    for (const raw of arr) {
      const url = raw?.permalink || (raw?.slug ? `https://www.alfatah.com.pk/product/${raw.slug}/` : null);
      if (!url) continue;
      apiByKey.set(normalizeUrlDedupKey(url), raw);
      const bName = raw?.brands?.[0]?.name;
      if (bName) seedBrandSet.add(normalizeWhitespace(decodeHtmlEntities(String(bName))));
    }
    page++;
  }

  // Build deduplicated target map of ALL items missing from DB `prices`
  // OR where API returned valid data not yet present in existingKeys
  const missingTargetMap = new Map<string, { url: string; apiItem?: any }>();
  for (const [k, raw] of apiByKey.entries()) {
    if (!existingKeys.has(k)) {
      const url = raw.permalink || `https://www.alfatah.com.pk/product/${raw.slug}/`;
      missingTargetMap.set(k, { url, apiItem: raw });
    }
  }
  for (const [k, url] of sitemapUrlByKey.entries()) {
    if (!existingKeys.has(k) && !missingTargetMap.has(k)) {
      missingTargetMap.set(k, { url });
    }
  }

  const allDiscoveredKeys = new Set([...sitemapUrlByKey.keys(), ...apiByKey.keys()]);
  console.log(
    `[Al-Fatah 9A] sitemapUrls=${sitemapUrlByKey.size}, storeApiItems=${apiByKey.size}, ` +
      `uniqueSource=${allDiscoveredKeys.size}, dbBefore=${dbBefore}, missingToAudit=${missingTargetMap.size}`
  );

  let meta = await loadCatalogMeta(supabase);
  await autoSeedBrandsFromNames(supabase, seedBrandSet, meta);
  meta = await loadCatalogMeta(supabase);

  const indexed = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();
  const gate = new PoliteRateGate(150);

  const exclusions: Record<string, number> = {
    genuine_zero_price_or_unpriced: 0,
    http_404_410: 0,
    validation_rejected: 0,
    fetch_errors: 0,
  };
  let ingestedNewOrRestored = 0;

  const entries = interleaveByShard([...missingTargetMap.entries()], ([, item]) =>
    computeShardKey(item.apiItem?.name || item.url, item.apiItem?.brands?.[0]?.name, meta)
  );

  let cursor = 0;
  let handled = 0;
  const CONCURRENCY = 6;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= entries.length) break;
      const [, entry] = entries[idx];

      let extracted = entry.apiItem ? scraper.extractProductFromJson(entry.apiItem) : null;

      // Always fall back to direct live PDP HTML if Store API omitted or returned 0/unparsed!
      if (!extracted) {
        await gate.waitTurn();
        try {
          const pdpRes = await fetchWithBackoff<string>(entry.url, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
            timeout: 18000,
            maxRetries: 3,
            baseBackoffMs: 1500,
          });
          const finalUrl = pdpRes.request?.res?.responseUrl || entry.url;
          if (typeof pdpRes.data === 'string') {
            extracted = scraper.extractProductFromHtml(pdpRes.data, finalUrl);
          }
        } catch (err: any) {
          const st = err?.response?.status;
          if (st === 404 || st === 410) exclusions.http_404_410++;
          else exclusions.fetch_errors++;
          handled++;
          continue;
        }
      }

      if (!extracted) {
        exclusions.genuine_zero_price_or_unpriced++;
        handled++;
        continue;
      }

      if (extracted.brand) {
        const bKey = normalizeWhitespace(extracted.brand).toLowerCase();
        if (!meta.brandsByLowerName.has(bKey)) {
          await autoSeedBrandsFromNames(supabase, [extracted.brand], meta);
          meta = await loadCatalogMeta(supabase);
        }
      }

      try {
        const out = await ingestShardedItem({
          supabase,
          ingestion: indexed.ingestion,
          lockManager,
          scraped: extracted,
          storeId: store.id,
          meta,
          hintCategorySlug: 'electronics',
          onProductMetaSynced: indexed.syncProductMeta,
        });
        if (out.ok) {
          ingestedNewOrRestored++;
          console.log(`  [Al-Fatah +] ${extracted.name} (Rs ${extracted.price}) -> ${out.action}`);
        } else {
          exclusions.validation_rejected++;
        }
      } catch {
        exclusions.fetch_errors++;
      }
      handled++;
      if (handled % 50 === 0) {
        await enforce9aStorageGuardrail(supabase, `Al-Fatah 9A (${handled}/${entries.length})`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  const postStats = await enforce9aStorageGuardrail(supabase, 'Post-AlFatah 9A');
  const dbAfter = await getStoreOfferCount(supabase, store.id);

  const report: Store9aBackfillReport = {
    generatedAt: new Date().toISOString(),
    storeSlug: 'al-fatah',
    discoveredSitemapOrApi: allDiscoveredKeys.size,
    dbBefore,
    missingGapTested: entries.length,
    ingestedNewOrRestored,
    dbAfter,
    exclusions,
    dbSizeMb: postStats.databaseMb,
    pctOfQuota: postStats.pctOfQuota,
  };
  savePhase2Report('9a-alfatah-report.json', report);
  console.log('\nAl-Fatah 9A Complete:', JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
