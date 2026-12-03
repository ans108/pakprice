/**
 * Increment 9A — Phase 2 (Store 4/5): Telemart Zero-Miss Shopify API + Sitemap Diff & Backfill
 */

import { extractRamFromTitle, extractStorageFromTitle } from '@pakprice/shared';
import { TelemartScraper } from '../apps/scraper/src/scrapers/stores/TelemartScraper';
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

function extractPhysicalSizeToken(title: string): string | null {
  const m = title.match(/\b(\d{2}(?:\.\d)?\s*(?:mm|inch|inches|in|"))\b/i);
  return m ? m[1].replace(/\s+/g, '').toLowerCase() : null;
}

function normHandle(rawH: string) {
  try {
    return decodeURIComponent(rawH).toLowerCase().trim();
  } catch {
    return rawH.toLowerCase().trim();
  }
}

function extractVariantsFromShopifyProduct(raw: any, scraper: TelemartScraper, activeOrigin: string): any[] {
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
    const cloneRaw = { ...raw, id: entry.variant.id, variants: [entry.variant] };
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

async function main() {
  const supabase = createSupabaseAdmin();
  console.log('\n=================================================================');
  console.log('INCREMENT 9A PHASE 2 — TELEMART ZERO-MISS SITEMAP & API BACKFILL');
  console.log('=================================================================\n');

  await enforce9aStorageGuardrail(supabase, 'Pre-Telemart 9A');
  await ensureExtendedCategories(supabase);

  const store = await getActiveStore(supabase, 'telemart');
  const dbBefore = await getStoreOfferCount(supabase, store.id);
  const existingKeys = new Set([...(await getExistingStoreOfferUrls(supabase, store.id))].map(normalizeUrlDedupKey));
  const decodedExistingBasePaths = new Set([...existingKeys].map((k) => normHandle(k.split('?')[0])));

  // 1. Fetch sitemap_products_*.xml handles
  const idxLocs = await fetchXmlLocsWithRetry('https://www.telemart.pk/sitemap.xml');
  const smFiles = idxLocs.filter((u) => u.includes('sitemap_products'));
  const sitemapHandleSet = new Set<string>();
  let activeOrigin = 'https://www.telemart.pk';

  for (const sm of smFiles) {
    await sleep(300);
    const locs = await fetchXmlLocsWithRetry(sm);
    for (const u of locs) {
      const clean = u.split('?')[0].replace(/\/+$/, '');
      const h = clean.split('/products/')[1];
      if (h) sitemapHandleSet.add(normHandle(h));
    }
  }

  // 2. Paginate Shopify bulk /products.json?limit=250&page=1..N
  const rawByHandle = new Map<string, any>();
  let page = 1;
  while (true) {
    await sleep(650);
    const baseHost = page === 1 ? 'https://www.telemart.pk' : activeOrigin;
    const res = await fetchWithBackoff<{ products?: any[] }>(
      `${baseHost}/products.json?limit=250&page=${page}`,
      {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        maxRetries: 6,
        baseBackoffMs: 4000,
      }
    );
    try {
      const fin = res.request?.res?.responseUrl;
      if (fin) activeOrigin = new URL(fin).origin;
    } catch {}
    const prods = Array.isArray(res.data?.products) ? res.data.products : [];
    if (prods.length === 0) break;
    for (const p of prods) {
      if (p?.handle) rawByHandle.set(normHandle(String(p.handle)), p);
    }
    if (page % 10 === 0) console.log(`  [Telemart API] page=${page}, handles=${rawByHandle.size}`);
    page++;
  }

  const allHandles = new Set<string>([...sitemapHandleSet, ...rawByHandle.keys()]);
  const missingHandles = [...allHandles].filter((h) => !decodedExistingBasePaths.has(`telemart.pk/products/${h}`));
  console.log(
    `[Telemart 9A] uniqueHandles=${allHandles.size} (sitemap=${sitemapHandleSet.size}, api=${rawByHandle.size}), ` +
      `dbBefore=${dbBefore}, missingHandles=${missingHandles.length}`
  );

  const scraper = new TelemartScraper();
  const exclusions: Record<string, number> = {
    zero_or_invalid_price: 0,
    http_404_410: 0,
    validation_rejected: 0,
    fetch_errors: 0,
  };
  const candidates: Array<{ key: string; scraped: any; categorySlug: string }> = [];
  const brandSet = new Set<string>();

  for (const h of missingHandles) {
    let raw = rawByHandle.get(h);
    if (!raw) {
      await sleep(1500);
      try {
        const single = await fetchWithBackoff<{ product?: any }>(
          `${activeOrigin}/products/${encodeURIComponent(h)}.json`,
          { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, maxRetries: 2, baseBackoffMs: 4000 }
        );
        raw = single.data?.product;
      } catch (err: any) {
        const st = err?.response?.status;
        if (st === 404 || st === 410) exclusions.http_404_410++;
        else exclusions.fetch_errors++;
        continue;
      }
    }
    if (!raw) {
      exclusions.zero_or_invalid_price++;
      continue;
    }
    const extractedList = extractVariantsFromShopifyProduct(raw, scraper, activeOrigin);
    if (extractedList.length === 0) {
      exclusions.zero_or_invalid_price++;
      continue;
    }
    for (const ex of extractedList) {
      const k = normalizeUrlDedupKey(ex.sourceUrl);
      if (existingKeys.has(k)) continue;
      const valid = (scraper as any).validateProduct(ex);
      if (!valid) {
        exclusions.validation_rejected++;
        continue;
      }
      if (valid.brand) brandSet.add(valid.brand);
      candidates.push({ key: k, scraped: valid, categorySlug: raw.product_type || 'electronics' });
    }
  }

  let meta = await loadCatalogMeta(supabase);
  await autoSeedBrandsFromNames(supabase, brandSet, meta);
  meta = await loadCatalogMeta(supabase);

  const indexed = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();
  const interleaved = interleaveByShard(candidates, (c) => computeShardKey(c.scraped.name, c.scraped.brand, meta));

  let ingestedNewOrRestored = 0;
  let cursor = 0;
  let handled = 0;

  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= interleaved.length) break;
      const item = interleaved[i];
      try {
        const out = await ingestShardedItem({
          supabase,
          ingestion: indexed.ingestion,
          lockManager,
          scraped: item.scraped,
          storeId: store.id,
          meta,
          hintCategorySlug: item.categorySlug,
          onProductMetaSynced: indexed.syncProductMeta,
        });
        if (out.ok) ingestedNewOrRestored++;
        else exclusions.validation_rejected++;
      } catch {
        exclusions.fetch_errors++;
      }
      handled++;
      if (handled % 100 === 0) {
        await enforce9aStorageGuardrail(supabase, `Telemart 9A (${handled}/${interleaved.length})`);
      }
    }
  }

  await Promise.all(Array.from({ length: 10 }, () => worker()));
  const postStats = await enforce9aStorageGuardrail(supabase, 'Post-Telemart 9A');
  const dbAfter = await getStoreOfferCount(supabase, store.id);

  const report: Store9aBackfillReport = {
    generatedAt: new Date().toISOString(),
    storeSlug: 'telemart',
    discoveredSitemapOrApi: allHandles.size,
    dbBefore,
    missingGapTested: missingHandles.length,
    ingestedNewOrRestored,
    dbAfter,
    exclusions,
    dbSizeMb: postStats.databaseMb,
    pctOfQuota: postStats.pctOfQuota,
  };
  savePhase2Report('9a-telemart-report.json', report);
  console.log('\nTelemart 9A Complete:', JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
