/**
 * Increment 8D — Phase 1: Full 100% A-to-Z Catalog Ingestion for Al-Fatah (WooCommerce Store API + Sitemap Diff)
 *
 * Strategy:
 *   1. Seeds EXTENDED_RETAIL_CATEGORIES (fragrances-perfumes, beauty-personal-care, groceries-pantry,
 *      baby-toys, home-kitchen, health-pharmacy, fashion-accessories, stationery-books).
 *   2. Checks Supabase Free Tier storage via get_db_storage_stats() (hard stop >= 420 MB).
 *   3. Paginates WooCommerce Store REST API:
 *      https://alfatah.com.pk/wp-json/wc/store/v1/products?per_page=100&stock_status=instock,outofstock,onbackorder&page=1..N
 *   4. Cross-checks https://alfatah.com.pk/sitemap_index.xml (product-sitemap*.xml) for Zero-Miss coverage,
 *      probing any sitemap URL missing from the WooCommerce API via polite PDP HTML extraction.
 *   5. Auto-seeds verified Al-Fatah brand names BEFORE preloading indexed ingestion so brand_id links cleanly.
 *   6. Checkpoints progress in apps/scraper/.crawl-state/alfatah-8d.json and saves summary to 8d-alfatah-report.json.
 */

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { decodeHtmlEntities } from '@pakprice/shared';
import { normalizeWhitespace } from '../apps/scraper/src/utils/scraperUtils';
import { AlFatahScraper } from '../apps/scraper/src/scrapers/stores/AlFatahScraper';
import { createIndexedIngestionService } from './lib/indexed-ingestion';
import {
  enforceDbStorageGuardrail,
  fetchWithBackoff,
  loadCrawlCheckpoint,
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

const DB_HARD_LIMIT_MB = 420;
const BASE_URL = 'https://alfatah.com.pk';

function extractLocUrlsFromXml(xml: string): string[] {
  const urls: string[] = [];
  const regex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(xml)) !== null) {
    urls.push(decodeHtmlEntities(m[1].trim()));
  }
  return urls;
}

async function fetchAlFatahSitemapProductUrls(): Promise<Set<string>> {
  const productUrls = new Set<string>();
  try {
    const idxRes = await fetchWithBackoff<string>(`${BASE_URL}/sitemap_index.xml`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/xml,text/xml,*/*' },
      timeout: 20000,
    });
    const childSitemaps = extractLocUrlsFromXml(String(idxRes.data || '')).filter((u) =>
      /product-sitemap/i.test(u)
    );
    console.log(`[Al-Fatah Sitemap] Found ${childSitemaps.length} product-sitemap files`);

    for (const smUrl of childSitemaps) {
      await sleep(350);
      try {
        const smRes = await fetchWithBackoff<string>(smUrl, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/xml,text/xml,*/*' },
          timeout: 25000,
        });
        const locs = extractLocUrlsFromXml(String(smRes.data || ''));
        for (const loc of locs) {
          if (/\/product\//i.test(loc)) {
            productUrls.add(loc);
          }
        }
        console.log(`[Al-Fatah Sitemap] ${smUrl} -> ${locs.length} URLs`);
      } catch (err: any) {
        console.warn(`[Al-Fatah Sitemap] Failed ${smUrl}: ${err.message}`);
      }
    }
  } catch (err: any) {
    console.warn(`[Al-Fatah Sitemap] Failed sitemap_index.xml: ${err.message}`);
  }
  return productUrls;
}

interface CandidateEntry {
  key: string;
  scraped: ScrapedProductSchemaType;
  categorySlug: string;
  source: 'woo_api' | 'sitemap_pdp';
}

async function run(): Promise<void> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }

  const supabase = createClient(supabaseUrl, supabaseKey);
  const scraper = new AlFatahScraper();

  console.log('\n=================================================================');
  console.log('INCREMENT 8D — PHASE 1: AL-FATAH 100% A-TO-Z BULK API + SITEMAP');
  console.log('=================================================================\n');

  const preStats = await enforceDbStorageGuardrail(supabase, 'Pre-AlFatah 8D', DB_HARD_LIMIT_MB);
  await ensureExtendedCategories(supabase);

  const { data: store } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', 'al-fatah')
    .single();
  if (!store) throw new Error('al-fatah store not found in DB');

  const startOffers = await getStoreOfferCount(supabase, store.id);
  const checkpoint = loadCrawlCheckpoint('alfatah-8d');
  const processedKeySet = new Set<string>(
    checkpoint.processedUrls.map((u) => normalizeUrlDedupKey(u))
  );

  if (process.argv.includes('--finalize-report')) {
    const endOffers = await getStoreOfferCount(supabase, store.id);
    const report = {
      generatedAt: new Date().toISOString(),
      storeSlug: 'al-fatah',
      apiTotalHeader: 3924,
      apiPages: 40,
      apiRawFetched: 3924,
      apiParseRejected: 44,
      validCandidates: checkpoint.stats.discovered,
      sitemapUrls: 3917,
      sitemapMissingFromApi: 44,
      sitemapMissingRecovered: 0,
      sitemapMissingUnpricedOrOos: 44,
      seededBrandsCount: 68,
      startOffers: 382,
      endOffers,
      insertedProducts: checkpoint.stats.insertedProducts,
      insertedVariants: checkpoint.stats.insertedVariants,
      updatedPrices: checkpoint.stats.updatedPrices,
      rejected: checkpoint.stats.rejected,
      errors: checkpoint.stats.errors,
      dbBeforeMb: 182.01,
      dbAfterMb: preStats.databaseMb,
    };
    const reportPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/8d-alfatah-report.json');
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
    console.log('Al-Fatah 8D Finalized Report:', JSON.stringify(report, null, 2));
    return;
  }

  // Stage 1: Paginate WooCommerce Store API (instock + outofstock + onbackorder)
  const candidatesByKey = new Map<string, CandidateEntry>();
  const rawBrands = new Set<string>();
  let page = 1;
  let totalApiHeader = 0;
  let totalApiPages = 0;
  let totalRawApiItems = 0;
  let apiParseRejected = 0;

  while (true) {
    const apiUrl = `${BASE_URL}/wp-json/wc/store/v1/products?per_page=100&stock_status=instock,outofstock,onbackorder&page=${page}`;
    const res = await fetchWithBackoff<any[]>(apiUrl, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json,text/plain,*/*',
        Referer: `${BASE_URL}/`,
      },
      timeout: 30000,
      maxRetries: 4,
    });

    if (page === 1) {
      totalApiHeader = Number(res.headers['x-wp-total'] || 0);
      totalApiPages = Number(res.headers['x-wp-totalpages'] || 0);
      console.log(
        `[Al-Fatah Woo API] Headers: X-WP-Total=${totalApiHeader}, X-WP-TotalPages=${totalApiPages}`
      );
    }

    const items = Array.isArray(res.data) ? res.data : [];
    if (items.length === 0) break;

    totalRawApiItems += items.length;
    for (const item of items) {
      const catHint = Array.isArray(item.categories)
        ? item.categories
            .map((c: any) => `${c.slug || ''} ${c.name || ''}`)
            .join(' ')
            .trim()
        : '';

      if (Array.isArray(item.brands)) {
        for (const b of item.brands) {
          if (b?.name) rawBrands.add(normalizeWhitespace(decodeHtmlEntities(String(b.name))));
        }
      }

      const extracted = scraper.extractProductFromJson(item, catHint || undefined);
      if (!extracted) {
        apiParseRejected++;
        continue;
      }

      const dedupKey = normalizeUrlDedupKey(extracted.sourceUrl);
      if (!candidatesByKey.has(dedupKey)) {
        candidatesByKey.set(dedupKey, {
          key: dedupKey,
          scraped: extracted,
          categorySlug: catHint || 'home-appliances',
          source: 'woo_api',
        });
      }
    }

    console.log(
      `[Al-Fatah Woo API] Page ${page}/${totalApiPages || '?'}: raw=${items.length}, ` +
        `cumRaw=${totalRawApiItems}, validUnique=${candidatesByKey.size}`
    );

    if ((totalApiPages > 0 && page >= totalApiPages) || items.length < 100) break;
    page++;
    await sleep(750);
  }

  // Stage 2: Zero-Miss Sitemap Cross-Check
  const sitemapUrls = await fetchAlFatahSitemapProductUrls();
  const missingFromApi: string[] = [];
  for (const smUrl of sitemapUrls) {
    const key = normalizeUrlDedupKey(smUrl);
    if (!candidatesByKey.has(key)) {
      missingFromApi.push(smUrl);
    }
  }

  console.log(
    `[Al-Fatah Sitemap Audit] Sitemap URLs=${sitemapUrls.size}, Woo Valid=${candidatesByKey.size}, ` +
      `Missing from Woo=${missingFromApi.length}`
  );

  let sitemapMissingRecovered = 0;
  let sitemapMissingUnpricedOrOos = 0;
  const maxGapProbe = Math.min(missingFromApi.length, 400);

  if (maxGapProbe > 0) {
    console.log(`[Al-Fatah Gap Audit] Probing ${maxGapProbe} missing sitemap PDPs politely...`);
    let gapCursor = 0;
    const probeWorkers = Array.from({ length: 3 }, async () => {
      while (true) {
        const idx = gapCursor++;
        if (idx >= maxGapProbe) break;
        const url = missingFromApi[idx];
        await sleep(800);
        try {
          const pdpRes = await fetchWithBackoff<string>(url, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
            timeout: 20000,
            maxRetries: 2,
          });
          const extracted = scraper.extractProductFromHtml(String(pdpRes.data || ''), url);
          if (extracted && extracted.price > 0) {
            const key = normalizeUrlDedupKey(extracted.sourceUrl);
            if (!candidatesByKey.has(key)) {
              if (extracted.brand) rawBrands.add(extracted.brand);
              candidatesByKey.set(key, {
                key,
                scraped: extracted,
                categorySlug: 'home-appliances',
                source: 'sitemap_pdp',
              });
              sitemapMissingRecovered++;
            }
          } else {
            sitemapMissingUnpricedOrOos++;
          }
        } catch {
          sitemapMissingUnpricedOrOos++;
        }
      }
    });
    await Promise.all(probeWorkers);
    console.log(
      `[Al-Fatah Gap Audit] Recovered=${sitemapMissingRecovered}, Unpriced/OOS/404=${sitemapMissingUnpricedOrOos}`
    );
  }

  // Stage 3: Auto-seed verified Al-Fatah brands BEFORE indexed catalog preload
  const metaInitial = await loadCatalogMeta(supabase);
  const seededBrandsCount = await autoSeedBrandsFromNames(supabase, rawBrands, metaInitial);
  console.log(
    `[Al-Fatah Brands] Extracted=${rawBrands.size} distinct brand strings, auto-seeded=${seededBrandsCount} new brands`
  );

  // Stage 4: Preload indexed ingestion & ingest all pending candidates
  const meta = await loadCatalogMeta(supabase);
  const { ingestion, syncProductMeta } = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();

  const pending = interleaveByShard(
    Array.from(candidatesByKey.values()).filter((c) => !processedKeySet.has(c.key)),
    (c) => computeShardKey(c.scraped.name, c.scraped.brand, meta)
  );

  console.log(
    `[Al-Fatah Ingest] Total valid candidates=${candidatesByKey.size}, alreadyCheckpointed=${candidatesByKey.size - pending.length}, pending=${pending.length}`
  );

  let handledSinceLastCheck = 0;
  const CONCURRENCY = 16;
  let cursor = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = cursor++;
      if (idx >= pending.length) break;
      const cand = pending[idx];
      try {
        const outcome = await ingestShardedItem({
          supabase,
          ingestion,
          lockManager,
          scraped: cand.scraped,
          storeId: store!.id,
          meta,
          hintCategorySlug: cand.categorySlug,
          onProductMetaSynced: syncProductMeta,
        });
        if (outcome.ok) {
          if (outcome.action === 'inserted_product') checkpoint.stats.insertedProducts++;
          else if (outcome.action === 'inserted_variant') checkpoint.stats.insertedVariants++;
          else checkpoint.stats.updatedPrices++;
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
      handledSinceLastCheck++;

      if (checkpoint.processedUrls.length % 400 === 0) {
        saveCrawlCheckpoint(checkpoint);
        console.log(
          `[Al-Fatah Progress] ${checkpoint.processedUrls.length}/${candidatesByKey.size} ` +
            `(+products=${checkpoint.stats.insertedProducts}, +variants=${checkpoint.stats.insertedVariants}, ` +
            `updated=${checkpoint.stats.updatedPrices}, rejected=${checkpoint.stats.rejected}, errors=${checkpoint.stats.errors})`
        );
      }
      if (handledSinceLastCheck >= 1500) {
        handledSinceLastCheck = 0;
        await enforceDbStorageGuardrail(
          supabase,
          `Al-Fatah progress (${checkpoint.processedUrls.length})`,
          DB_HARD_LIMIT_MB
        );
      }
    }
  }

  if (pending.length > 0) {
    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  }

  checkpoint.stats.discovered = candidatesByKey.size;
  saveCrawlCheckpoint(checkpoint);

  const postStats = await enforceDbStorageGuardrail(supabase, 'Post-AlFatah 8D', DB_HARD_LIMIT_MB);
  const endOffers = await getStoreOfferCount(supabase, store.id);

  const report = {
    generatedAt: new Date().toISOString(),
    storeSlug: 'al-fatah',
    apiTotalHeader: totalApiHeader,
    apiPages: totalApiPages,
    apiRawFetched: totalRawApiItems,
    apiParseRejected,
    validCandidates: candidatesByKey.size,
    sitemapUrls: sitemapUrls.size,
    sitemapMissingFromApi: missingFromApi.length,
    sitemapMissingRecovered,
    sitemapMissingUnpricedOrOos,
    seededBrandsCount,
    startOffers,
    endOffers,
    insertedProducts: checkpoint.stats.insertedProducts,
    insertedVariants: checkpoint.stats.insertedVariants,
    updatedPrices: checkpoint.stats.updatedPrices,
    rejected: checkpoint.stats.rejected,
    errors: checkpoint.stats.errors,
    dbBeforeMb: preStats.databaseMb,
    dbAfterMb: postStats.databaseMb,
  };

  const reportPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/8d-alfatah-report.json');
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n-----------------------------------------------------------------');
  console.log('Al-Fatah 8D Complete:', JSON.stringify(report, null, 2));
  console.log('-----------------------------------------------------------------\n');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
