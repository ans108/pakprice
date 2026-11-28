/**
 * Increment 8C — Phase 2A: Uncapped 100% A-to-Z Full Catalog Ingestion for PriceOye
 *
 * Strategy:
 *   1. Dynamically discovers all genuine product categories from https://priceoye.pk/sitemap/sitemap-category.xml
 *      and homepage navigation (filtering out non-category partner/account slugs).
 *   2. Paginates EVERY category (?page=1..N) until empty/repeated with zero artificial cap.
 *   3. Checkpoints state atomically in apps/scraper/.crawl-state/priceoye.json every 25 items.
 *   4. Uses polite rate-gated HTTP + brand-sharded concurrent DB ingestion + 380 MB guardrail.
 */

import dotenv from 'dotenv';
import path from 'path';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';
import { PriceOyeScraper } from '../apps/scraper/src/scrapers/stores/PriceOyeScraper';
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
  PoliteRateGate,
  ShardLockManager,
  ingestShardedItem,
  interleaveByShard,
  normalizeUrlDedupKey,
} from './lib/batch-runner';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const EXCLUDED_ROOT_SLUGS = new Set([
  'store', 'sale', 'login', 'orders', 'account', 'search', 'blog', 'psl',
  'daraz', 'goto', 'homeshopping', 'hummart', 'ishopping', 'mega', 'metro',
  'mi', 'mygerrys', 'myshop', 'shophive', 'symbios', 'telemart', 'vmart', 'yayvo',
]);

const SEED_CATEGORY_SLUGS = [
  'mobiles', 'wireless-earbuds', 'smart-watches', 'tablets', 'laptops',
  'power-banks', 'bluetooth-speakers', 'trimmers-shaver', 'mobile-chargers',
  'wireless-chargers', 'mobile-car-chargers', 'mobile-cables', 'electric-bikes',
  'motorcycle', 'hair-dryers', 'hair-straightners-curlers', 'epilators',
  'wax-heaters', 'air-purifiers', 'massagers', 'tooth-brushes', 'ac',
  'refrigerators', 'led-tv', 'led-led-tv', 'personal-cares',
  'mobiles-accessories', 'electronic-accessories', 'health-cares', 'auto',
  'tv-home-appliances',
];

function mapPriceOyeCategoryHint(catSlug: string): string {
  const s = catSlug.toLowerCase();
  if (s === 'mobiles') return 'mobiles';
  if (s === 'tablets') return 'tablets';
  if (s === 'laptops') return 'laptops';
  if (s === 'smart-watches') return 'smart-watches';
  if (s.includes('earbud') || s.includes('speaker')) return 'headphones-audio';
  if (s.includes('power-bank') || s.includes('charger') || s.includes('cable') || s.includes('accessor')) {
    return 'computer-accessories';
  }
  if (s === 'ac') return 'air-conditioners';
  if (s === 'refrigerators') return 'refrigerators';
  if (s.includes('led-tv')) return 'tvs';
  if (s.includes('bike') || s.includes('motorcycle')) return 'sports-fitness';
  return 'home-appliances';
}

async function discoverAllCategorySlugs(): Promise<string[]> {
  const found = new Set<string>(SEED_CATEGORY_SLUGS);

  try {
    const smRes = await fetchWithBackoff<string>('https://priceoye.pk/sitemap/sitemap-category.xml', {
      headers: { 'User-Agent': USER_AGENT },
    });
    const urls = [...String(smRes.data).matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
    for (const rawUrl of urls) {
      try {
        const parts = new URL(rawUrl).pathname.replace(/^\/|\/$/g, '').split('/').filter(Boolean);
        if (parts.length >= 1 && parts.length <= 2) {
          const root = parts[0].toLowerCase();
          if (!EXCLUDED_ROOT_SLUGS.has(root) && /^[a-z0-9-]+$/.test(root)) {
            found.add(root);
          }
        }
      } catch {}
    }
  } catch (err: any) {
    console.warn(`[WARN] PriceOye sitemap-category fetch failed, using seed list: ${err.message}`);
  }

  return [...found];
}

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8C — PHASE 2A: PRICEOYE 100% A-TO-Z FULL CATALOG');
  console.log('=================================================================\n');

  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  await enforceDbStorageGuardrail(supabase, 'Pre-PriceOye 8C');

  const { data: store, error: sErr } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', 'priceoye')
    .single();
  if (sErr || !store) throw new Error(`PriceOye store not found: ${sErr?.message}`);

  const meta = await loadCatalogMeta(supabase);
  const existingRawUrls = await getExistingStoreOfferUrls(supabase, store.id);
  const existingKeys = new Set([...existingRawUrls].map(normalizeUrlDedupKey));
  const checkpoint = loadCrawlCheckpoint('priceoye');
  const completedCatSet = new Set(checkpoint.completedCategories);
  const processedKeySet = new Set(checkpoint.processedUrls.map(normalizeUrlDedupKey));

  const startCount = await getStoreOfferCount(supabase, store.id);
  console.log(
    `Start PriceOye DB offers=${startCount} | existingKeys=${existingKeys.size} | ` +
      `checkpointCategories=${completedCatSet.size}, discovered=${Object.keys(checkpoint.discoveredUrls).length}, processed=${processedKeySet.size}`
  );

  // Stage 1: Paginate every genuine category until empty/repeated
  const categorySlugs = await discoverAllCategorySlugs();
  console.log(`Discovered ${categorySlugs.length} PriceOye root categories to paginate.\n`);

  const catRateGate = new PoliteRateGate(350);

  for (const rootCat of categorySlugs) {
    if (completedCatSet.has(rootCat)) continue;

    const hintSlug = mapPriceOyeCategoryHint(rootCat);
    const catSeenLinks = new Set<string>();
    let page = 1;
    let totalInCat = 0;

    while (true) {
      const pageUrl = page === 1 ? `https://priceoye.pk/${rootCat}` : `https://priceoye.pk/${rootCat}?page=${page}`;
      await catRateGate.waitTurn();
      try {
        const res = await fetchWithBackoff<string>(pageUrl, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
        });
        if (res.status !== 200 || typeof res.data !== 'string') break;

        const $ = cheerio.load(res.data);
        const pageLinks: string[] = [];
        $('.productBox a[href], .product-list a[href], .product-card a[href]').each((_, el) => {
          const href = $(el).attr('href');
          if (!href) return;
          const full = href.startsWith('http') ? href.split('?')[0] : `https://priceoye.pk${href.split('?')[0]}`;
          const clean = full.replace(/\/+$/, '');
          try {
            const p = new URL(clean);
            const segs = p.pathname.split('/').filter(Boolean);
            // PriceOye PDPs are /{cat}/{brand}/{slug}
            if (p.hostname.endsWith('priceoye.pk') && segs.length === 3 && !EXCLUDED_ROOT_SLUGS.has(segs[0])) {
              pageLinks.push(clean);
            }
          } catch {}
        });

        let newInCatPage = 0;
        for (const link of new Set(pageLinks)) {
          if (!catSeenLinks.has(link)) {
            catSeenLinks.add(link);
            newInCatPage++;
          }
          const dedupKey = normalizeUrlDedupKey(link);
          if (!checkpoint.discoveredUrls[dedupKey]) {
            checkpoint.discoveredUrls[dedupKey] = { url: link, categorySlug: hintSlug };
          }
        }

        totalInCat += newInCatPage;
        if (pageLinks.length === 0 || newInCatPage === 0) break;

        if (page % 5 === 0) {
          console.log(`  [DISCOVER] /${rootCat} p${page}: +${newInCatPage} links (total cat=${totalInCat})`);
        }
        page++;
      } catch (err: any) {
        console.warn(`  [WARN] /${rootCat} p${page} stopped: ${err.message}`);
        break;
      }
    }

    completedCatSet.add(rootCat);
    checkpoint.completedCategories.push(rootCat);
    checkpoint.stats.discovered = Object.keys(checkpoint.discoveredUrls).length;
    saveCrawlCheckpoint(checkpoint);
    console.log(`[CAT DONE] /${rootCat}: pages=${page - 1}, links=${totalInCat}, globalDiscovered=${checkpoint.stats.discovered}`);
  }

  // Stage 2: Filter to uningested/unprocessed PDPs, round-robin interleave across brand/slug shards, and fetch+ingest
  const rawTodoEntries = Object.entries(checkpoint.discoveredUrls).filter(
    ([key]) => !existingKeys.has(key) && !processedKeySet.has(key)
  );
  const todoEntries = interleaveByShard(rawTodoEntries, ([, item]) => {
    const segs = item.url.split('/').filter(Boolean);
    return segs[segs.length - 2] || item.categorySlug || 'misc';
  });
  console.log(
    `\nPriceOye Stage 2: totalDiscovered=${Object.keys(checkpoint.discoveredUrls).length}, ` +
      `alreadyInDbOrDone=${Object.keys(checkpoint.discoveredUrls).length - todoEntries.length}, remaining=${todoEntries.length}\n`
  );

  const scraper = new PriceOyeScraper();
  const { ingestion, syncProductMeta } = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();
  const pdpGate = new PoliteRateGate(220);

  const CONCURRENCY = 8;
  let cursor = 0;
  let handled = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= todoEntries.length) break;
      const [key, item] = todoEntries[idx];

      await pdpGate.waitTurn();
      try {
        const res = await fetchWithBackoff<string>(item.url, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
          timeout: 12000,
        });
        const finalUrl: string = res.request?.res?.responseUrl || item.url;
        const extracted = typeof res.data === 'string' ? scraper.extractProductFromHtml(res.data, finalUrl) : null;
        const valid = extracted ? (scraper as any).validateProduct(extracted) : null;

        if (!valid) {
          checkpoint.stats.rejected++;
        } else {
          const outcome = await ingestShardedItem({
            supabase,
            ingestion,
            lockManager,
            scraped: valid,
            storeId: store.id,
            meta,
            hintCategorySlug: item.categorySlug,
            onProductMetaSynced: syncProductMeta,
          });
          if (outcome.ok) {
            if (outcome.action === 'inserted_product') checkpoint.stats.insertedProducts++;
            else if (outcome.action === 'inserted_variant') checkpoint.stats.insertedVariants++;
            else checkpoint.stats.updatedPrices++;
          } else {
            checkpoint.stats.rejected++;
          }
        }
      } catch (err: any) {
        checkpoint.stats.errors++;
        checkpoint.failedUrls[key] = err.message || 'error';
      }

      checkpoint.processedUrls.push(item.url);
      processedKeySet.add(key);
      checkpoint.stats.processed = checkpoint.processedUrls.length;

      handled++;
      if (handled % 25 === 0) {
        saveCrawlCheckpoint(checkpoint);
        console.log(
          `[PriceOye Progress] ${handled}/${todoEntries.length} | +prod=${checkpoint.stats.insertedProducts}, ` +
            `+var=${checkpoint.stats.insertedVariants}, upd=${checkpoint.stats.updatedPrices}, ` +
            `rej=${checkpoint.stats.rejected}, err=${checkpoint.stats.errors}`
        );
      }
      if (handled % 1500 === 0) {
        await enforceDbStorageGuardrail(supabase, `PriceOye mid-run (${handled})`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  saveCrawlCheckpoint(checkpoint);

  const endCount = await getStoreOfferCount(supabase, store.id);
  console.log('\n-----------------------------------------------------------------');
  console.log(
    `PriceOye 8C Summary: start=${startCount}, final_offers=${endCount}, ` +
      `+products=${checkpoint.stats.insertedProducts}, +variants=${checkpoint.stats.insertedVariants}, ` +
      `updated=${checkpoint.stats.updatedPrices}, rejected=${checkpoint.stats.rejected}, errors=${checkpoint.stats.errors}`
  );
  console.log('-----------------------------------------------------------------\n');
  await enforceDbStorageGuardrail(supabase, 'Post-PriceOye 8C');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
