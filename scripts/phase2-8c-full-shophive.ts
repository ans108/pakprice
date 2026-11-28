/**
 * Increment 8C — Phase 2B: Uncapped 100% A-to-Z Full Catalog Ingestion for Shophive
 *
 * Strategy:
 *   1. Dynamically extracts all category links from https://www.shophive.com/ nav alongside
 *      core Magento categories.
 *   2. Paginates EVERY category (?p=1..N) until empty or repeated with zero artificial item cap.
 *   3. Checkpoints state atomically in apps/scraper/.crawl-state/shophive.json every 25 items.
 *   4. Uses polite rate-gated HTTP + brand-sharded concurrent DB ingestion + 380 MB guardrail.
 */

import dotenv from 'dotenv';
import path from 'path';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';
import { ShophiveScraper } from '../apps/scraper/src/scrapers/stores/ShophiveScraper';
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

const SEED_CATEGORIES: Array<{ path: string; categorySlug: string }> = [
  { path: '/mobile-phones', categorySlug: 'mobiles' },
  { path: '/apple', categorySlug: 'electronics' },
  { path: '/tablets', categorySlug: 'tablets' },
  { path: '/smart-watches', categorySlug: 'smart-watches' },
  { path: '/laptops-computers', categorySlug: 'laptops' },
  { path: '/tv', categorySlug: 'tvs' },
  { path: '/audio', categorySlug: 'headphones-audio' },
  { path: '/video-games', categorySlug: 'gaming-consoles' },
  { path: '/appliances', categorySlug: 'home-appliances' },
  { path: '/cameras', categorySlug: 'cameras' },
  { path: '/office-products', categorySlug: 'printers' },
  { path: '/electric-scooters', categorySlug: 'sports-fitness' },
  { path: '/printers-scanners', categorySlug: 'printers' },
  { path: '/networking', categorySlug: 'networking' },
];

function mapShophivePathToCategory(catPath: string): string {
  const p = catPath.toLowerCase();
  if (p.includes('mobile') || p.includes('iphone')) return 'mobiles';
  if (p.includes('laptop') || p.includes('macbook') || p.includes('/mac')) return 'laptops';
  if (p.includes('tablet') || p.includes('ipad')) return 'tablets';
  if (p.includes('watch')) return 'smart-watches';
  if (p.includes('tv')) return 'tvs';
  if (p.includes('audio') || p.includes('earbud') || p.includes('speaker') || p.includes('airpod')) {
    return 'headphones-audio';
  }
  if (p.includes('video-games') || p.includes('gaming')) return 'gaming-consoles';
  if (p.includes('camera')) return 'cameras';
  if (p.includes('printer') || p.includes('scanner') || p.includes('office')) return 'printers';
  if (p.includes('network')) return 'networking';
  if (p.includes('monitor')) return 'monitors';
  if (p.includes('scooter') || p.includes('fitness')) return 'sports-fitness';
  if (p.includes('appliance')) return 'home-appliances';
  return 'electronics';
}

async function discoverCategories(): Promise<Array<{ url: string; categorySlug: string }>> {
  const map = new Map<string, string>();
  for (const s of SEED_CATEGORIES) {
    map.set(`https://www.shophive.com${s.path}`, s.categorySlug);
  }

  try {
    const res = await fetchWithBackoff<string>('https://www.shophive.com/', {
      headers: { 'User-Agent': USER_AGENT },
    });
    const $ = cheerio.load(String(res.data));
    $('nav a[href], .navigation a[href]').each((_, el) => {
      const href = $(el).attr('href')?.split('#')[0]?.split('?')[0]?.replace(/\/+$/, '');
      if (!href || !href.startsWith('https://www.shophive.com/')) return;
      const rel = href.slice('https://www.shophive.com'.length);
      if (
        !rel ||
        rel.includes('.html') ||
        /\/(checkout|customer|wishlist|contact|blog|privacy|terms|about|cart)/i.test(rel)
      ) {
        return;
      }
      const segs = rel.split('/').filter(Boolean);
      // Only crawl top-level or 2nd-level category pages cleanly
      if (segs.length >= 1 && segs.length <= 2) {
        const topUrl = `https://www.shophive.com/${segs[0]}`;
        if (!map.has(topUrl)) {
          map.set(topUrl, mapShophivePathToCategory(rel));
        }
      }
    });
  } catch (err: any) {
    console.warn(`[WARN] Shophive nav discovery failed, using seed list: ${err.message}`);
  }

  return [...map.entries()].map(([url, categorySlug]) => ({ url, categorySlug }));
}

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8C — PHASE 2B: SHOPHIVE 100% A-TO-Z FULL CATALOG');
  console.log('=================================================================\n');

  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  await enforceDbStorageGuardrail(supabase, 'Pre-Shophive 8C');

  const { data: store, error: sErr } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', 'shophive')
    .single();
  if (sErr || !store) throw new Error(`Shophive store not found: ${sErr?.message}`);

  const meta = await loadCatalogMeta(supabase);
  const existingRawUrls = await getExistingStoreOfferUrls(supabase, store.id);
  const existingKeys = new Set([...existingRawUrls].map(normalizeUrlDedupKey));
  const checkpoint = loadCrawlCheckpoint('shophive');
  const completedCatSet = new Set(checkpoint.completedCategories);
  const processedKeySet = new Set(checkpoint.processedUrls.map(normalizeUrlDedupKey));

  const startCount = await getStoreOfferCount(supabase, store.id);
  console.log(
    `Start Shophive DB offers=${startCount} | existingKeys=${existingKeys.size} | ` +
      `checkpointCategories=${completedCatSet.size}, discovered=${Object.keys(checkpoint.discoveredUrls).length}, processed=${processedKeySet.size}`
  );

  const categories = await discoverCategories();
  console.log(`Discovered ${categories.length} Shophive top-level categories to paginate.\n`);

  const catGate = new PoliteRateGate(350);

  for (const cat of categories) {
    if (completedCatSet.has(cat.url)) continue;

    const catSeenLinks = new Set<string>();
    let page = 1;
    let totalInCat = 0;

    while (true) {
      const pageUrl = page === 1 ? cat.url : `${cat.url}?p=${page}`;
      await catGate.waitTurn();
      try {
        const res = await fetchWithBackoff<string>(pageUrl, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
        });
        if (res.status !== 200 || typeof res.data !== 'string') break;

        const $ = cheerio.load(res.data);
        const pageLinks: string[] = [];
        $('a.product-item-link, ol.products li a.product-item-link').each((_, el) => {
          const href = $(el).attr('href')?.split('#')[0]?.split('?')[0]?.replace(/\/+$/, '');
          if (
            href &&
            href.startsWith('https://www.shophive.com/') &&
            !/\/(checkout|customer|wishlist|contact)\//i.test(href)
          ) {
            pageLinks.push(href);
          }
        });

        let newInCatPage = 0;
        for (const link of new Set(pageLinks)) {
          if (!catSeenLinks.has(link)) {
            catSeenLinks.add(link);
            newInCatPage++;
          }
          const key = normalizeUrlDedupKey(link);
          if (!checkpoint.discoveredUrls[key]) {
            checkpoint.discoveredUrls[key] = { url: link, categorySlug: cat.categorySlug };
          }
        }

        totalInCat += newInCatPage;
        // Magento repeats the last page cleanly when exceeding max page number
        if (pageLinks.length === 0 || (page > 1 && newInCatPage === 0)) break;

        if (page % 10 === 0) {
          console.log(`  [DISCOVER] ${cat.url} p${page}: +${newInCatPage} links (cat=${totalInCat})`);
        }
        page++;
      } catch (err: any) {
        console.warn(`  [WARN] ${pageUrl} stopped: ${err.message}`);
        break;
      }
    }

    completedCatSet.add(cat.url);
    checkpoint.completedCategories.push(cat.url);
    checkpoint.stats.discovered = Object.keys(checkpoint.discoveredUrls).length;
    saveCrawlCheckpoint(checkpoint);
    console.log(`[CAT DONE] ${cat.url}: pages=${page - 1}, links=${totalInCat}, globalDiscovered=${checkpoint.stats.discovered}`);
  }

  const rawTodoEntries = Object.entries(checkpoint.discoveredUrls).filter(
    ([key]) => !existingKeys.has(key) && !processedKeySet.has(key)
  );
  const todoEntries = interleaveByShard(rawTodoEntries, ([, item]) => {
    const slug = item.url.split('/').filter(Boolean).pop() || '';
    const firstWord = slug.split('-')[0] || 'misc';
    return `${item.categorySlug || 'cat'}:${firstWord}`;
  });
  console.log(
    `\nShophive Stage 2: totalDiscovered=${Object.keys(checkpoint.discoveredUrls).length}, ` +
      `alreadyInDbOrDone=${Object.keys(checkpoint.discoveredUrls).length - todoEntries.length}, remaining=${todoEntries.length}\n`
  );

  const scraper = new ShophiveScraper();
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
        const extracted =
          typeof res.data === 'string'
            ? scraper.extractProductFromHtml(res.data, finalUrl, item.categorySlug || 'electronics')
            : null;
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
          `[Shophive Progress] ${handled}/${todoEntries.length} | +prod=${checkpoint.stats.insertedProducts}, ` +
            `+var=${checkpoint.stats.insertedVariants}, upd=${checkpoint.stats.updatedPrices}, ` +
            `rej=${checkpoint.stats.rejected}, err=${checkpoint.stats.errors}`
        );
      }
      if (handled % 1500 === 0) {
        await enforceDbStorageGuardrail(supabase, `Shophive mid-run (${handled})`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  saveCrawlCheckpoint(checkpoint);

  const endCount = await getStoreOfferCount(supabase, store.id);
  console.log('\n-----------------------------------------------------------------');
  console.log(
    `Shophive 8C Summary: start=${startCount}, final_offers=${endCount}, ` +
      `+products=${checkpoint.stats.insertedProducts}, +variants=${checkpoint.stats.insertedVariants}, ` +
      `updated=${checkpoint.stats.updatedPrices}, rejected=${checkpoint.stats.rejected}, errors=${checkpoint.stats.errors}`
  );
  console.log('-----------------------------------------------------------------\n');
  await enforceDbStorageGuardrail(supabase, 'Post-Shophive 8C');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
