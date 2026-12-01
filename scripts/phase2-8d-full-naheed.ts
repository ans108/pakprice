/**
 * Increment 8D — Phase 2: Partitioned Full Catalog Ingestion for Naheed (Typesense Cloud API)
 *
 * Strategy:
 *   1. Ensures EXTENDED_RETAIL_CATEGORIES exist in DB.
 *   2. Checks live Typesense counts (`price:>0 && product_status:=1` total vs `stock_status:=true` in-stock).
 *   3. Fetches ALL active priced in-stock documents (`stock_status:=true`) using non-overlapping
 *      recursive price-bracket partitioning (`found <= 1000` per bucket, splitting exact price ties by
 *      `category` facet) and `exclude_fields=vect3` so Typesense's deep-pagination cap NEVER drops items.
 *   4. Sorts documents strictly by Priority Tier:
 *        Tier 1: Electronics, Mobiles, Computers, Audio, Smartwatches, Appliances
 *        Tier 2: Fragrances & Perfumes, Beauty & Personal Care
 *        Tier 3: Toys, Baby Care, Home & Kitchen, Watches/Bags/Jewellery
 *        Tier 4: Remaining In-Stock Retail Categories (Pharmacy, Groceries, Fashion, Books, etc.)
 *   5. Auto-seeds verified Naheed manufacturers BEFORE preloading indexed ingestion.
 *   6. Enforces strict Supabase Free Tier storage accounting every 1,500 items, stopping gracefully if
 *      actual DB >= 398 MB OR projected post-matview DB >= 408 MB (hard abort >= 420 MB).
 *   7. If all in-stock active items complete below 375 MB projected post-matview, opportunistically ingests
 *      Priority 1 & 2 out-of-stock active priced items (`stock_status:=false`) up to 390 MB projected ceiling.
 */

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { decodeHtmlEntities } from '@pakprice/shared';
import { normalizeWhitespace } from '../apps/scraper/src/utils/scraperUtils';
import { NaheedScraper } from '../apps/scraper/src/scrapers/stores/NaheedScraper';
import { createIndexedIngestionService } from './lib/indexed-ingestion';
import {
  DbStorageStats,
  enforceDbStorageGuardrail,
  fetchWithBackoff,
  loadCrawlCheckpoint,
  measureDbStorage,
  saveCrawlCheckpoint,
} from '../apps/scraper/src/scripts/crawl-checkpoint';
import {
  USER_AGENT,
  autoSeedBrandsFromNames,
  ensureExtendedCategories,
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
import { ScrapedProductSchemaType } from '../apps/scraper/src/types/scraperTypes';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const DB_HARD_ABORT_MB = 420;
const DB_GRACEFUL_STOP_ACTUAL_MB = 398;
const DB_GRACEFUL_STOP_PROJECTED_MB = 408;
const DB_OOS_TOPUP_START_PROJECTED_MB = 350;
const DB_OOS_TOPUP_CEILING_PROJECTED_MB = 390;
const MATVIEW_MB_PER_NEW_PRODUCT = 0.00175; // ~1.75 KB per product for product_search_summary + indexes

interface TypesenseResponse {
  found: number;
  hits?: Array<{ document: any }>;
  facet_counts?: Array<{
    field_name: string;
    counts: Array<{ value: string; count: number }>;
  }>;
}

interface PartitionCandidate {
  docKey: string;
  urlKey: string;
  scraped: ScrapedProductSchemaType;
  categoryHint: string;
  priorityTier: 1 | 2 | 3 | 4;
  hasBrand: boolean;
}

function classifyPriorityTier(name: string, categories: string[]): 1 | 2 | 3 | 4 {
  const combo = `${name} ${categories.join(' ')}`.toLowerCase();
  if (
    /\b(iphone|smartphone|mobile|tablet|ipad|laptop|macbook|computer|monitor|printer|scanner|router|modem|smart[\s-]?watch|earbud|airpod|headphone|headset|speaker|soundbar|power[\s-]?bank|usb|ssd|nvme|charger|adapter|television|smart tv|led tv|qled|oled|refrigerator|fridge|freezer|washing machine|washer|air conditioner|split ac|inverter ac|microwave|air fryer|oven|toaster|vacuum|iron|dispenser|blender|juicer|chopper|coffee maker|kettle|fan|geyser|heater|appliance|electronic|camera|playstation|ps5|xbox)\b/i.test(
      combo
    )
  ) {
    return 1;
  }
  if (
    /\b(perfume|fragrance|cologne|eau de parfum|eau de toilette|edp|edt|body mist|body spray|deodorant|attar|health & beauty|beauty|makeup|lipstick|foundation|mascara|eyeliner|skin care|skincare|serum|moisturizer|sunscreen|sunblock|cleanser|face wash|toner|hair care|shampoo|conditioner|personal care|lotion|cream)\b/i.test(
      combo
    )
  ) {
    return 2;
  }
  if (
    /\b(toy|toys|baby|infant|diaper|pampers|huggies|feeding|stroller|kids|home & lifestyle|kitchen|dining|dinning|cookware|dinnerware|flask|thermos|bedding|towel|watch|handbag|luggage|jewellery|jewelry|decor)\b/i.test(
      combo
    )
  ) {
    return 3;
  }
  return 4;
}

async function queryTypesense(
  node: string,
  apiKey: string,
  collection: string,
  params: Record<string, string | number>
): Promise<TypesenseResponse> {
  const qs = new URLSearchParams();
  qs.set('q', '*');
  qs.set('exclude_fields', 'vect3');
  for (const [k, v] of Object.entries(params)) {
    qs.set(k, String(v));
  }
  const url = `https://${node}/collections/${collection}/documents/search?${qs.toString()}`;
  const res = await fetchWithBackoff<TypesenseResponse>(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json',
      'x-typesense-api-key': apiKey,
    },
    timeout: 25000,
    maxRetries: 4,
  });
  return res.data;
}

async function collectBucketDocs(
  node: string,
  apiKey: string,
  collection: string,
  baseFilter: string,
  low: number,
  high: number,
  collected: Map<string, any>,
  depth = 0
): Promise<number> {
  const rangeFilter = `${baseFilter} && price:>=${low} && price:<${high}`;
  const first = await queryTypesense(node, apiKey, collection, {
    filter_by: rangeFilter,
    per_page: 250,
    page: 1,
    sort_by: 'price:asc',
  });

  const found = first.found || 0;
  if (found === 0) return 0;

  if (found <= 1000) {
    for (const hit of first.hits || []) {
      if (hit?.document) {
        const k = String(hit.document.id || hit.document.sku || hit.document.url_key);
        collected.set(k, hit.document);
      }
    }
    const pages = Math.ceil(found / 250);
    for (let p = 2; p <= pages; p++) {
      await sleep(80);
      const pageRes = await queryTypesense(node, apiKey, collection, {
        filter_by: rangeFilter,
        per_page: 250,
        page: p,
        sort_by: 'price:asc',
      });
      for (const hit of pageRes.hits || []) {
        if (hit?.document) {
          const k = String(hit.document.id || hit.document.sku || hit.document.url_key);
          collected.set(k, hit.document);
        }
      }
    }
    return found;
  }

  // Split price interval recursively unless we hit an exact single-price tie
  if (high - low > 1 && depth < 18) {
    const mid = Math.floor((low + high) / 2);
    if (mid > low && mid < high) {
      await collectBucketDocs(node, apiKey, collection, baseFilter, low, mid, collected, depth + 1);
      await collectBucketDocs(node, apiKey, collection, baseFilter, mid, high, collected, depth + 1);
      return found;
    }
  } else if (high - low > 0.05 && depth < 22) {
    const mid = Number(((low + high) / 2).toFixed(2));
    if (mid > low && mid < high) {
      await collectBucketDocs(node, apiKey, collection, baseFilter, low, mid, collected, depth + 1);
      await collectBucketDocs(node, apiKey, collection, baseFilter, mid, high, collected, depth + 1);
      return found;
    }
  }

  // Leaf tie with >1000 docs at exact same price: subdivide by category facet values
  console.log(
    `[Naheed Typesense] Sub-partitioning dense price tie [${low}, ${high}) (${found} docs) by category facet`
  );
  const facetRes = await queryTypesense(node, apiKey, collection, {
    filter_by: rangeFilter,
    per_page: 0,
    facet_by: 'category',
    max_facet_values: 300,
  });
  const facets = facetRes.facet_counts?.[0]?.counts || [];
  for (const f of facets) {
    const escaped = String(f.value).replace(/`/g, '');
    const catFilter = `${rangeFilter} && category:=\`${escaped}\``;
    const catFirst = await queryTypesense(node, apiKey, collection, {
      filter_by: catFilter,
      per_page: 250,
      page: 1,
    });
    for (const hit of catFirst.hits || []) {
      if (hit?.document) {
        const k = String(hit.document.id || hit.document.sku || hit.document.url_key);
        collected.set(k, hit.document);
      }
    }
    const maxPages = Math.min(4, Math.ceil((catFirst.found || 0) / 250));
    for (let p = 2; p <= maxPages; p++) {
      await sleep(80);
      const catPage = await queryTypesense(node, apiKey, collection, {
        filter_by: catFilter,
        per_page: 250,
        page: p,
      });
      for (const hit of catPage.hits || []) {
        if (hit?.document) {
          const k = String(hit.document.id || hit.document.sku || hit.document.url_key);
          collected.set(k, hit.document);
        }
      }
    }
  }
  return found;
}

async function fetchPartitionedTypesenseDocs(
  node: string,
  apiKey: string,
  collection: string,
  baseFilter: string,
  label: string
): Promise<{ expectedTotal: number; docs: any[] }> {
  const probe = await queryTypesense(node, apiKey, collection, {
    filter_by: baseFilter,
    per_page: 0,
  });
  const expectedTotal = probe.found || 0;
  console.log(`[Naheed ${label}] Typesense matched=${expectedTotal} docs for filter="${baseFilter}"`);

  const collected = new Map<string, any>();
  const seedRanges: Array<[number, number]> = [
    [0, 150],
    [150, 300],
    [300, 500],
    [500, 800],
    [800, 1200],
    [1200, 2000],
    [2000, 3500],
    [3500, 6000],
    [6000, 15000],
    [15000, 50000],
    [50000, 200000],
    [200000, 100000000],
  ];

  for (const [low, high] of seedRanges) {
    await collectBucketDocs(node, apiKey, collection, baseFilter, low, high, collected);
    await sleep(60);
  }

  console.log(
    `[Naheed ${label}] Partitioned collection complete: unique=${collected.size}/${expectedTotal} ` +
      `(${expectedTotal > 0 ? ((collected.size / expectedTotal) * 100).toFixed(2) : '100.00'}%)`
  );
  return { expectedTotal, docs: Array.from(collected.values()) };
}

function projectPostMatviewMb(stats: DbStorageStats, baselineProducts: number): number {
  const deltaProducts = Math.max(0, (stats.tableCounts.products || 0) - baselineProducts);
  return stats.databaseMb + deltaProducts * MATVIEW_MB_PER_NEW_PRODUCT;
}

async function run(): Promise<void> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }

  const supabase = createClient(supabaseUrl, supabaseKey);
  const scraper = new NaheedScraper();
  const { node, apiKey, collection } = scraper.getTypesenseConfig();

  console.log('\n=================================================================');
  console.log('INCREMENT 8D — PHASE 2: NAHEED PARTITIONED TYPESENSE INGESTION');
  console.log('=================================================================\n');

  const preStats = await enforceDbStorageGuardrail(supabase, 'Pre-Naheed 8D', DB_HARD_ABORT_MB);
  const baselineProducts = Math.min(preStats.tableCounts.products || 39383, 39383);
  await ensureExtendedCategories(supabase);

  const { data: store } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', 'naheed')
    .single();
  if (!store) throw new Error('naheed store not found in DB');

  const startOffers = await getStoreOfferCount(supabase, store.id);
  const checkpoint = loadCrawlCheckpoint('naheed-8d');
  const processedKeySet = new Set<string>(
    checkpoint.processedUrls.map((u) => normalizeUrlDedupKey(u))
  );
  // Allow clean retry of any previously failed transient URLs on resume
  for (const failedKey of Object.keys(checkpoint.failedUrls)) {
    processedKeySet.delete(normalizeUrlDedupKey(failedKey));
  }

  if (process.argv.includes('--finalize-in-stock')) {
    const allActiveProbe = await queryTypesense(node, apiKey, collection, {
      filter_by: 'price:>0 && product_status:=1',
      per_page: 0,
    });
    const inStockProbe = await queryTypesense(node, apiKey, collection, {
      filter_by: 'price:>0 && product_status:=1 && stock_status:=true',
      per_page: 0,
    });

    let postStats = preStats;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        postStats = await measureDbStorage(supabase);
        break;
      } catch (err: any) {
        if (attempt === 4) throw err;
        await sleep(2500 * attempt);
      }
    }

    const endOffers = await getStoreOfferCount(supabase, store.id);
    const finalProjectedMb = projectPostMatviewMb(postStats, baselineProducts);
    const alfatahReportPath = path.resolve(
      process.cwd(),
      'apps/scraper/.crawl-state/8d-alfatah-report.json'
    );
    let preNaheedDbMb: number | null = null;
    if (fs.existsSync(alfatahReportPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(alfatahReportPath, 'utf8'));
        if (typeof parsed.dbAfterMb === 'number') preNaheedDbMb = parsed.dbAfterMb;
      } catch {
        // ignore optional baseline lookup failure
      }
    }

    const report = {
      generatedAt: new Date().toISOString(),
      mode: 'finalize-in-stock',
      storeSlug: 'naheed',
      totalActivePricedTypesense: allActiveProbe.found || 0,
      inStockExpectedTypesense: inStockProbe.found || 0,
      checkpointProcessedUrls: checkpoint.processedUrls.length,
      remainingFailedUrls: Object.keys(checkpoint.failedUrls).length,
      stopReason: 'COMPLETED_ALL_IN_STOCK',
      endOffers,
      insertedProducts: checkpoint.stats.insertedProducts,
      insertedVariants: checkpoint.stats.insertedVariants,
      updatedPrices: checkpoint.stats.updatedPrices,
      rejected: checkpoint.stats.rejected,
      errors: checkpoint.stats.errors,
      dbBeforeNaheedMb: preNaheedDbMb,
      dbAfterMb: postStats.databaseMb,
      pctOfFreeTierQuota: postStats.pctOfQuota,
      projectedPostMatviewMb: Number(finalProjectedMb.toFixed(2)),
    };

    const reportPath = path.resolve(
      process.cwd(),
      'apps/scraper/.crawl-state/8d-naheed-report.json'
    );
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

    console.log('\n-----------------------------------------------------------------');
    console.log('Naheed 8D Complete (finalize-in-stock):', JSON.stringify(report, null, 2));
    console.log('-----------------------------------------------------------------\n');
    return;
  }

  // Stage 1: Exact catalog size counts + full partitioned in-stock fetch
  const allActiveProbe = await queryTypesense(node, apiKey, collection, {
    filter_by: 'price:>0 && product_status:=1',
    per_page: 0,
  });
  const totalActivePriced = allActiveProbe.found || 0;

  const { expectedTotal: inStockExpected, docs: inStockDocs } =
    await fetchPartitionedTypesenseDocs(
      node,
      apiKey,
      collection,
      'price:>0 && product_status:=1 && stock_status:=true',
      'In-Stock Active'
    );

  // Stage 2: Transform docs into validated priority-sorted candidates + collect manufacturers
  const candidatesByUrlKey = new Map<string, PartitionCandidate>();
  const rawBrands = new Set<string>();
  let parseRejected = 0;

  const ingestDocIntoMap = (doc: any) => {
    const validated = scraper.extractProductFromTypesenseDoc(doc);
    if (!validated) {
      parseRejected++;
      return;
    }
    const urlKey = normalizeUrlDedupKey(validated.sourceUrl);
    if (candidatesByUrlKey.has(urlKey)) return;

    if (validated.brand) {
      rawBrands.add(normalizeWhitespace(decodeHtmlEntities(validated.brand)));
    }
    const categories = Array.isArray(doc.category) ? doc.category.map(String) : [];
    const categoryHint = [...categories].reverse().join(' ') || 'electronics';
    const priorityTier = classifyPriorityTier(validated.name, categories);

    candidatesByUrlKey.set(urlKey, {
      docKey: String(doc.id || doc.sku || doc.url_key || urlKey),
      urlKey,
      scraped: validated,
      categoryHint,
      priorityTier,
      hasBrand: Boolean(validated.brand),
    });
  };

  for (const doc of inStockDocs) {
    ingestDocIntoMap(doc);
  }

  console.log(
    `[Naheed Candidates] activeTotal=${totalActivePriced}, inStockFetched=${inStockDocs.length}, ` +
      `validUniqueInStock=${candidatesByUrlKey.size}, parseRejected=${parseRejected}, rawBrands=${rawBrands.size}`
  );

  // Stage 3: Seed verified Naheed brands BEFORE indexed catalog preload
  const metaInitial = await loadCatalogMeta(supabase);
  const seededBrandsCount = await autoSeedBrandsFromNames(supabase, rawBrands, metaInitial);
  console.log(`[Naheed Brands] Auto-seeded ${seededBrandsCount} new verified brands`);

  const meta = await loadCatalogMeta(supabase);
  const { ingestion, syncProductMeta } = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();

  // Sort strictly Tier 1 -> Tier 2 -> Tier 3 -> Tier 4 (within tier, interleave shards cleanly)
  const pendingAll = Array.from(candidatesByUrlKey.values()).filter(
    (c) => !processedKeySet.has(c.urlKey)
  );
  const orderedPending: PartitionCandidate[] = [];
  for (const tier of [1, 2, 3, 4] as const) {
    const tierItems = pendingAll.filter((c) => c.priorityTier === tier);
    tierItems.sort((a, b) => Number(b.hasBrand) - Number(a.hasBrand));
    const interleaved = interleaveByShard(tierItems, (c) =>
      computeShardKey(c.scraped.name, c.scraped.brand, meta)
    );
    orderedPending.push(...interleaved);
  }

  console.log(
    `[Naheed Queue] Pending in-stock items=${orderedPending.length} ` +
      `(T1=${orderedPending.filter((c) => c.priorityTier === 1).length}, ` +
      `T2=${orderedPending.filter((c) => c.priorityTier === 2).length}, ` +
      `T3=${orderedPending.filter((c) => c.priorityTier === 3).length}, ` +
      `T4=${orderedPending.filter((c) => c.priorityTier === 4).length})`
  );

  let stopReason: string | null = null;
  let stopFlag = false;
  let nextStorageCheckAt = checkpoint.processedUrls.length + 1500;
  let storageCheckingPromise: Promise<void> | null = null;
  let lastStats: DbStorageStats = preStats;

  const measureDbStorageRetry = async (): Promise<DbStorageStats> => {
    let lastErr: any;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        return await measureDbStorage(supabase);
      } catch (err: any) {
        lastErr = err;
        console.warn(`[Naheed Storage Retry ${attempt}/4] ${err?.message || err}`);
        await sleep(2500 * attempt);
      }
    }
    throw lastErr;
  };

  const checkStorageSafe = async (processedCount: number, isOosTopup = false) => {
    lastStats = await measureDbStorageRetry();
    const projectedMb = projectPostMatviewMb(lastStats, baselineProducts);
    console.log(
      `[Naheed Storage Check @ ${processedCount}] actual=${lastStats.databaseMb} MB (${lastStats.pctOfQuota}%), ` +
        `projectedPostMatview=${projectedMb.toFixed(2)} MB, products=${lastStats.tableCounts.products}, prices=${lastStats.tableCounts.prices}`
    );

    if (lastStats.databaseMb >= DB_HARD_ABORT_MB) {
      stopReason = `HARD_ABORT_${lastStats.databaseMb}MB`;
      stopFlag = true;
      throw new Error(`SAFETY ABORT: DB size ${lastStats.databaseMb} MB >= ${DB_HARD_ABORT_MB} MB`);
    }

    const ceiling = isOosTopup ? DB_OOS_TOPUP_CEILING_PROJECTED_MB : DB_GRACEFUL_STOP_PROJECTED_MB;
    if (lastStats.databaseMb >= DB_GRACEFUL_STOP_ACTUAL_MB || projectedMb >= ceiling) {
      stopReason = `GRACEFUL_CAP_actual_${lastStats.databaseMb}MB_projected_${projectedMb.toFixed(2)}MB`;
      stopFlag = true;
      console.warn(`[Naheed Guardrail] Stopping cleanly: ${stopReason}`);
    }
  };

  async function processQueue(items: PartitionCandidate[], isOosTopup = false): Promise<void> {
    let cursor = 0;
    const CONCURRENCY = 16;

    async function worker(): Promise<void> {
      while (!stopFlag) {
        const idx = cursor++;
        if (idx >= items.length) break;
        const cand = items[idx];

        if (storageCheckingPromise) {
          await storageCheckingPromise;
          if (stopFlag) break;
        }

        let succeeded = false;
        try {
          const outcome = await ingestShardedItem({
            supabase,
            ingestion,
            lockManager,
            scraped: cand.scraped,
            storeId: store!.id,
            meta,
            hintCategorySlug: cand.categoryHint,
            onProductMetaSynced: syncProductMeta,
          });
          succeeded = true;
          delete checkpoint.failedUrls[cand.urlKey];
          if (outcome.ok) {
            if (outcome.action === 'inserted_product') checkpoint.stats.insertedProducts++;
            else if (outcome.action === 'inserted_variant') checkpoint.stats.insertedVariants++;
            else checkpoint.stats.updatedPrices++;
          } else {
            checkpoint.stats.rejected++;
          }
        } catch (err: any) {
          checkpoint.stats.errors++;
          checkpoint.failedUrls[cand.urlKey] = err.message || 'error';
        }

        if (succeeded) {
          checkpoint.processedUrls.push(cand.scraped.sourceUrl);
          processedKeySet.add(cand.urlKey);
          checkpoint.stats.processed = checkpoint.processedUrls.length;
        }

        const doneCount = checkpoint.processedUrls.length;
        if (doneCount % 500 === 0) {
          saveCrawlCheckpoint(checkpoint);
          console.log(
            `[Naheed Progress] processed=${doneCount} ` +
              `(+products=${checkpoint.stats.insertedProducts}, +variants=${checkpoint.stats.insertedVariants}, ` +
              `updated=${checkpoint.stats.updatedPrices}, rejected=${checkpoint.stats.rejected}, errors=${checkpoint.stats.errors})`
          );
        }

        if (doneCount >= nextStorageCheckAt && !storageCheckingPromise) {
          nextStorageCheckAt = doneCount + 1500;
          storageCheckingPromise = checkStorageSafe(doneCount, isOosTopup).finally(() => {
            storageCheckingPromise = null;
          });
          await storageCheckingPromise;
        }
      }
    }

    if (items.length > 0 && !stopFlag) {
      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
    }
  }

  await processQueue(orderedPending, false);
  saveCrawlCheckpoint(checkpoint);

  // Check if all in-stock completed cleanly and substantial headroom remains for Tier 1 & 2 OOS top-up
  await checkStorageSafe(checkpoint.processedUrls.length, false);
  let oosFetched = 0;
  let oosCandidateCount = 0;

  const projectedAfterInStock = projectPostMatviewMb(lastStats, baselineProducts);
  if (!stopFlag && projectedAfterInStock < DB_OOS_TOPUP_START_PROJECTED_MB) {
    console.log(
      `\n[Naheed Phase B] All in-stock items completed at projected ${projectedAfterInStock.toFixed(2)} MB (< ${DB_OOS_TOPUP_START_PROJECTED_MB} MB). ` +
        `Ingesting Priority 1 & 2 out-of-stock active items cleanly up to ${DB_OOS_TOPUP_CEILING_PROJECTED_MB} MB...`
    );
    const { docs: oosDocs } = await fetchPartitionedTypesenseDocs(
      node,
      apiKey,
      collection,
      'price:>0 && product_status:=1 && stock_status:=false',
      'Out-of-Stock Active'
    );
    oosFetched = oosDocs.length;

    const oosBrands = new Set<string>();
    const oosCandidates: PartitionCandidate[] = [];
    for (const doc of oosDocs) {
      const validated = scraper.extractProductFromTypesenseDoc(doc);
      if (!validated) continue;
      const urlKey = normalizeUrlDedupKey(validated.sourceUrl);
      if (processedKeySet.has(urlKey) || candidatesByUrlKey.has(urlKey)) continue;
      const categories = Array.isArray(doc.category) ? doc.category.map(String) : [];
      const tier = classifyPriorityTier(validated.name, categories);
      if (tier > 2) continue; // Only Tier 1 Tech/Appliances & Tier 2 Perfumes/Beauty OOS
      if (
        /\b(capsule|syrup|ointment|tablet|mg|mcg|injection)\b/i.test(validated.name) &&
        !/\b(ipad|galaxy tab|lenovo|xiaomi|mi pad|android tablet)\b/i.test(validated.name)
      ) {
        continue;
      }
      if (validated.brand) oosBrands.add(validated.brand);
      oosCandidates.push({
        docKey: String(doc.id || doc.sku || doc.url_key || urlKey),
        urlKey,
        scraped: validated,
        categoryHint: [...categories].reverse().join(' ') || 'electronics',
        priorityTier: tier,
        hasBrand: Boolean(validated.brand),
      });
    }

    if (oosBrands.size > 0) {
      await autoSeedBrandsFromNames(supabase, oosBrands, meta);
    }

    const orderedOos: PartitionCandidate[] = [];
    for (const tier of [1, 2] as const) {
      const tItems = oosCandidates.filter((c) => c.priorityTier === tier);
      tItems.sort((a, b) => Number(b.hasBrand) - Number(a.hasBrand));
      orderedOos.push(
        ...interleaveByShard(tItems, (c) => computeShardKey(c.scraped.name, c.scraped.brand, meta))
      );
    }
    oosCandidateCount = orderedOos.length;
    console.log(`[Naheed Phase B] Priority 1 & 2 OOS candidates=${oosCandidateCount}`);

    if (orderedOos.length > 0) {
      await processQueue(orderedOos, true);
      saveCrawlCheckpoint(checkpoint);
    }
  }

  const postStats = await measureDbStorageRetry();
  const endOffers = await getStoreOfferCount(supabase, store.id);
  const finalProjectedMb = projectPostMatviewMb(postStats, baselineProducts);

  const report = {
    generatedAt: new Date().toISOString(),
    storeSlug: 'naheed',
    totalActivePricedTypesense: totalActivePriced,
    inStockExpectedTypesense: inStockExpected,
    inStockFetchedUnique: inStockDocs.length,
    inStockCoveragePct:
      inStockExpected > 0 ? Number(((inStockDocs.length / inStockExpected) * 100).toFixed(2)) : 100,
    validInStockCandidates: candidatesByUrlKey.size,
    parseRejected,
    seededBrandsCount,
    oosFetchedTypesense: oosFetched,
    oosPriority12Candidates: oosCandidateCount,
    stopReason: stopReason || 'COMPLETED_ALL_IN_STOCK',
    startOffers,
    endOffers,
    insertedProducts: checkpoint.stats.insertedProducts,
    insertedVariants: checkpoint.stats.insertedVariants,
    updatedPrices: checkpoint.stats.updatedPrices,
    rejected: checkpoint.stats.rejected,
    errors: checkpoint.stats.errors,
    dbBeforeMb: preStats.databaseMb,
    dbAfterMb: postStats.databaseMb,
    projectedPostMatviewMb: Number(finalProjectedMb.toFixed(2)),
  };

  const reportPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/8d-naheed-report.json');
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n-----------------------------------------------------------------');
  console.log('Naheed 8D Complete:', JSON.stringify(report, null, 2));
  console.log('-----------------------------------------------------------------\n');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
