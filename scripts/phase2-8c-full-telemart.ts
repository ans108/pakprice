/**
 * Increment 8C — Phase 2C: Uncapped 100% A-to-Z Full Catalog Ingestion for Telemart
 *
 * Strategy:
 *   1. Paginates Shopify bulk JSON API /products.json?limit=250&page=1..N cleanly following
 *      redirects (supporting both telemart.pk and telex.pk seamlessly) until products array is empty.
 *   2. Separates multi-RAM, multi-Storage, and physical-size (mm/inch) variants cleanly so distinct
 *      specs remain separate product_variants.
 *   3. Checkpoints completed pages & processed keys in apps/scraper/.crawl-state/telemart.json.
 *   4. Ingests concurrently across brand shards with 380 MB DB guardrail checks every 2,000 items.
 */

import dotenv from 'dotenv';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { extractRamFromTitle, extractStorageFromTitle } from '@pakprice/shared';
import { TelemartScraper } from '../apps/scraper/src/scrapers/stores/TelemartScraper';
import { createIndexedIngestionService } from './lib/indexed-ingestion';
import {
  enforceDbStorageGuardrail,
  fetchWithBackoff,
  loadCrawlCheckpoint,
  saveCrawlCheckpoint,
} from '../apps/scraper/src/scripts/crawl-checkpoint';
import {
  USER_AGENT,
  getExistingStoreOfferUrls,
  getStoreOfferCount,
  loadCatalogMeta,
  sleep,
} from './lib/ingest-helpers';
import {
  ShardLockManager,
  computeShardKey,
  ingestShardedItem,
  interleaveByShard,
  normalizeUrlDedupKey,
} from './lib/batch-runner';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

function extractPhysicalSizeToken(title: string): string | null {
  const m = title.match(/\b(\d{2}(?:\.\d)?\s*(?:mm|inch|inches|in|"))\b/i);
  return m ? m[1].replace(/\s+/g, '').toLowerCase() : null;
}

function extractVariantsFromShopifyProduct(
  raw: any,
  scraper: TelemartScraper,
  activeOrigin: string
): any[] {
  const variants: any[] = raw?.variants || [];
  if (variants.length <= 1) {
    const single = scraper.extractFromShopifyProduct(raw, activeOrigin);
    return single ? [single] : [];
  }

  const tierMap = new Map<string, any>();
  const baseRam = extractRamFromTitle(raw.title || '');
  const baseStorage = extractStorageFromTitle(raw.title || '');
  const baseSize = extractPhysicalSizeToken(raw.title || '');

  for (const v of variants) {
    const vTitle = `${v.title || ''} ${v.option1 || ''} ${v.option2 || ''} ${v.option3 || ''}`.trim();
    const ram = extractRamFromTitle(vTitle) ?? baseRam;
    const storage = extractStorageFromTitle(vTitle) ?? baseStorage;
    const size = extractPhysicalSizeToken(vTitle) ?? baseSize;
    const key = `${ram ?? 'null'}:${storage ?? 'null'}:${size ?? 'null'}`;

    const price = typeof v.price === 'string' ? parseFloat(v.price) : v.price;
    if (!price || !Number.isFinite(price) || price <= 0) continue;

    const prev = tierMap.get(key);
    const vAvailable = v.available !== false;
    if (!prev || (!prev.available && vAvailable) || (prev.available === vAvailable && price < prev.priceNum)) {
      tierMap.set(key, { variant: v, ram, storage, size, priceNum: price, available: vAvailable });
    }
  }

  if (tierMap.size <= 1) {
    const single = scraper.extractFromShopifyProduct(raw, activeOrigin);
    return single ? [single] : [];
  }

  const results: any[] = [];
  for (const [, entry] of tierMap.entries()) {
    const cloneRaw = {
      ...raw,
      id: entry.variant.id,
      variants: [entry.variant],
    };
    const baseItem = scraper.extractFromShopifyProduct(cloneRaw, activeOrigin);
    if (baseItem) {
      baseItem.ramGb = entry.ram;
      baseItem.storageGb = entry.storage;
      baseItem.sourceUrl = `${activeOrigin}/products/${raw.handle}?variant=${entry.variant.id}`;
      results.push(baseItem);
    }
  }
  return results;
}

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8C — PHASE 2C: TELEMART 100% A-TO-Z FULL CATALOG');
  console.log('=================================================================\n');

  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  await enforceDbStorageGuardrail(supabase, 'Pre-Telemart 8C');

  const { data: store, error: sErr } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', 'telemart')
    .single();
  if (sErr || !store) throw new Error(`Telemart store not found: ${sErr?.message}`);

  const meta = await loadCatalogMeta(supabase);
  const existingRawUrls = await getExistingStoreOfferUrls(supabase, store.id);
  const existingKeys = new Set([...existingRawUrls].map(normalizeUrlDedupKey));
  const existingBasePaths = new Set([...existingKeys].map((k) => k.split('?')[0]));

  const checkpoint = loadCrawlCheckpoint('telemart');
  const completedPageSet = new Set(checkpoint.completedCategories);
  const processedKeySet = new Set(checkpoint.processedUrls.map(normalizeUrlDedupKey));

  const startCount = await getStoreOfferCount(supabase, store.id);
  console.log(
    `Start Telemart DB offers=${startCount} | existingKeys=${existingKeys.size} | ` +
      `checkpointPagesDone=${completedPageSet.size}, processed=${processedKeySet.size}`
  );

  const scraper = new TelemartScraper();
  const { ingestion, syncProductMeta } = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();

  let page = 1;
  let totalRawFetched = 0;
  let queuedTotal = 0;
  let handledTotal = 0;

  // Paginate & ingest page-by-page so huge 11k+ payloads stream cleanly without holding 100MB in RAM
  while (true) {
    const pageKey = `products_page_${page}`;
    if (completedPageSet.has(pageKey)) {
      page++;
      continue;
    }

    const apiUrl = `https://www.telemart.pk/products.json?limit=250&page=${page}`;
    let rawProducts: any[] = [];
    let activeOrigin = 'https://www.telemart.pk';

    try {
      const res = await fetchWithBackoff<{ products?: any[] }>(apiUrl, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        maxRetries: 5,
        baseBackoffMs: 3000,
      });
      const finalUrl: string = res.request?.res?.responseUrl || apiUrl;
      try {
        activeOrigin = new URL(finalUrl).origin;
      } catch {}
      rawProducts = Array.isArray(res.data?.products) ? res.data.products : [];
    } catch (err: any) {
      console.error(`[ERR] Telemart page ${page} failed after retries: ${err.message}`);
      throw err;
    }

    if (rawProducts.length === 0) {
      console.log(`[Telemart] Reached end of catalog at empty page ${page}.`);
      break;
    }

    totalRawFetched += rawProducts.length;
    const pageCandidates: Array<{ key: string; scraped: any; categorySlug: string }> = [];

    for (const raw of rawProducts) {
      if (!raw?.handle) continue;
      const extractedList = extractVariantsFromShopifyProduct(raw, scraper, activeOrigin);
      for (const ex of extractedList) {
        const key = normalizeUrlDedupKey(ex.sourceUrl);
        if (existingKeys.has(key) || processedKeySet.has(key)) continue;
        if (!ex.sourceUrl.includes('?variant=') && existingBasePaths.has(key.split('?')[0])) continue;

        const valid = (scraper as any).validateProduct(ex);
        if (!valid) {
          checkpoint.stats.rejected++;
          continue;
        }
        pageCandidates.push({
          key,
          scraped: valid,
          categorySlug: raw.product_type || 'electronics',
        });
      }
    }

    queuedTotal += pageCandidates.length;
    console.log(
      `[Page ${page}] raw=${rawProducts.length}, queued=${pageCandidates.length} ` +
        `(cumRaw=${totalRawFetched}, cumQueued=${queuedTotal})`
    );

    // Interleave page items across brand shards so all 12 workers stay busy in parallel
    const interleavedCandidates = interleaveByShard(pageCandidates, (c) =>
      computeShardKey(c.scraped.name, c.scraped.brand, meta)
    );

    const CONCURRENCY = 16;
    let cursor = 0;
    async function worker() {
      while (true) {
        const idx = cursor++;
        if (idx >= interleavedCandidates.length) break;
        const cand = interleavedCandidates[idx];
        try {
          const outcome = await ingestShardedItem({
            supabase,
            ingestion,
            lockManager,
            scraped: cand.scraped,
            storeId: store.id,
            meta,
            hintCategorySlug: cand.categorySlug,
            onProductMetaSynced: syncProductMeta,
          });
          if (outcome.ok) {
            if (outcome.action === 'inserted_product') checkpoint.stats.insertedProducts++;
            else if (outcome.action === 'inserted_variant') checkpoint.stats.insertedVariants++;
            else checkpoint.stats.updatedPrices++;
            existingKeys.add(cand.key);
          } else {
            checkpoint.stats.rejected++;
          }
        } catch (err: any) {
          checkpoint.stats.errors++;
          checkpoint.failedUrls[cand.key] = err.message || 'error';
        }

        checkpoint.processedUrls.push(cand.scraped.sourceUrl);
        processedKeySet.add(cand.key);
        checkpoint.stats.processed = checkpoint.processedUrls.length;
        handledTotal++;
      }
    }

    if (pageCandidates.length > 0) {
      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    }

    completedPageSet.add(pageKey);
    checkpoint.completedCategories.push(pageKey);
    checkpoint.stats.discovered = totalRawFetched;
    saveCrawlCheckpoint(checkpoint);

    if (page % 8 === 0) {
      await enforceDbStorageGuardrail(supabase, `Telemart page ${page} (handled=${handledTotal})`);
    }

    if (rawProducts.length < 250) {
      console.log(`[Telemart] Final partial page ${page} (${rawProducts.length} < 250). Stopping cleanly.`);
      break;
    }

    page++;
    await sleep(2500);
  }

  const endCount = await getStoreOfferCount(supabase, store.id);
  console.log('\n-----------------------------------------------------------------');
  console.log(
    `Telemart 8C Summary: start=${startCount}, final_offers=${endCount}, raw_fetched=${totalRawFetched}, ` +
      `+products=${checkpoint.stats.insertedProducts}, +variants=${checkpoint.stats.insertedVariants}, ` +
      `updated=${checkpoint.stats.updatedPrices}, rejected=${checkpoint.stats.rejected}, errors=${checkpoint.stats.errors}`
  );
  console.log('-----------------------------------------------------------------\n');
  await enforceDbStorageGuardrail(supabase, 'Post-Telemart 8C');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
