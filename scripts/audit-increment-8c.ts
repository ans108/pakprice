/**
 * Increment 8C — Phase 4: Production Scale, Catalog & Storage Audit Report
 *
 * Verifies:
 *   1. Active stores = 5 (priceoye, telemart, shophive, naheed, al-fatah)
 *   2. 0 duplicate (variant_id, store_id) rows
 *   3. 0 retired-store residual offers
 *   4. 0 active products/variants with 0 offers
 *   5. 0 uncategorized active products (category_id IS NULL)
 *   6. 0 invalid/null offer URLs
 *   7. Full per-store totals & multi-store overlap breakdown
 *   8. DB storage report (MB & % of 500 MB + top 5 tables)
 *   9. Live HTTP 200 URL spot-check across random newly added offers
 */

import dotenv from 'dotenv';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { measureDbStorage } from '../apps/scraper/src/scripts/crawl-checkpoint';
import { USER_AGENT, sleep } from './lib/ingest-helpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const supabase = createClient(
  process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  { auth: { autoRefreshToken: false, persistSession: false } }
);

async function fetchAll(table: string, select: string): Promise<any[]> {
  const rows: any[] = [];
  const PAGE = 1000;
  let offset = 0;
  while (true) {
    const { data, error } = await supabase.from(table).select(select).order('id', { ascending: true }).range(offset, offset + PAGE - 1);
    if (error) throw new Error(`Failed reading ${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return rows;
}

async function run() {
  console.log('=================================================================');
  console.log('  PAKPRICE INCREMENT 8C — FULL SCALE CATALOG & STORAGE AUDIT');
  console.log('=================================================================\n');

  const [stores, products, variants, prices, storage] = await Promise.all([
    fetchAll('stores', 'id, name, slug, is_active, sort_order'),
    fetchAll('products', 'id, name, slug, brand_id, category_id, image_url, is_active'),
    fetchAll('product_variants', 'id, product_id, ram_gb, storage_gb, is_active'),
    fetchAll('prices', 'id, variant_id, store_id, price, in_stock, product_url, last_scraped_at, created_at'),
    measureDbStorage(supabase),
  ]);

  const activeStores = stores.filter((s) => s.is_active).sort((a, b) => a.sort_order - b.sort_order);
  const retiredStores = stores.filter((s) => !s.is_active);
  const retiredIdSet = new Set(retiredStores.map((s) => s.id));
  const activeStoreIdSet = new Set(activeStores.map((s) => s.id));

  const activeProducts = products.filter((p) => p.is_active);
  const activeVariants = variants.filter((v) => v.is_active);

  // 1. Duplicate (variant_id, store_id)
  const pairSet = new Set<string>();
  let dupPairs = 0;
  for (const pr of prices) {
    const key = `${pr.variant_id}:${pr.store_id}`;
    if (pairSet.has(key)) dupPairs++;
    else pairSet.add(key);
  }

  // 2. Retired store residual offers
  const retiredPrices = prices.filter((p) => retiredIdSet.has(p.store_id));

  // 3. Variant/Product offer coverage & uncategorized check
  const variantToProduct = new Map<string, string>();
  for (const v of variants) variantToProduct.set(v.id, v.product_id);

  const variantOfferCounts = new Map<string, number>();
  const productStoreSets = new Map<string, Set<string>>();
  const productOfferCounts = new Map<string, number>();

  for (const pr of prices) {
    if (!activeStoreIdSet.has(pr.store_id)) continue;
    variantOfferCounts.set(pr.variant_id, (variantOfferCounts.get(pr.variant_id) || 0) + 1);
    const prodId = variantToProduct.get(pr.variant_id);
    if (prodId) {
      productOfferCounts.set(prodId, (productOfferCounts.get(prodId) || 0) + 1);
      if (!productStoreSets.has(prodId)) productStoreSets.set(prodId, new Set());
      productStoreSets.get(prodId)!.add(pr.store_id);
    }
  }

  const activeProdsZeroOffers = activeProducts.filter((p) => (productOfferCounts.get(p.id) || 0) === 0);
  const activeVarsZeroOffers = activeVariants.filter((v) => (variantOfferCounts.get(v.id) || 0) === 0);
  const uncategorizedActive = activeProducts.filter((p) => !p.category_id);
  const unbrandedActive = activeProducts.filter((p) => !p.brand_id);
  const badUrlPrices = prices.filter((p) => !p.product_url || !/^https?:\/\/.+\..+/.test(p.product_url));

  console.log(`Active Stores (${activeStores.length}):`);
  for (const s of activeStores) {
    const sPrices = prices.filter((p) => p.store_id === s.id);
    const inStockCount = sPrices.filter((p) => p.in_stock).length;
    console.log(
      `  [${s.sort_order}] ${s.name.padEnd(10)} (${s.slug.padEnd(8)}) : ${String(sPrices.length).padStart(6)} verified offers (${inStockCount} in-stock)`
    );
  }

  const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const p of activeProducts) {
    const cnt = productStoreSets.get(p.id)?.size || 0;
    if (cnt >= 1) dist[Math.min(cnt, 5)] = (dist[Math.min(cnt, 5)] || 0) + 1;
  }
  const totalMultiStore = (dist[2] || 0) + (dist[3] || 0) + (dist[4] || 0) + (dist[5] || 0);

  console.log('\nCatalog Totals & SQL Invariants:');
  console.log(`  Active Products               : ${activeProducts.length} (total rows: ${products.length})`);
  console.log(`  Active Variants               : ${activeVariants.length} (total rows: ${variants.length})`);
  console.log(`  Total Verified Store Offers   : ${prices.length}`);
  console.log(`  Duplicate (variant, store)    : ${dupPairs} (MUST BE 0)`);
  console.log(`  Retired Store Residual Offers : ${retiredPrices.length} (MUST BE 0)`);
  console.log(`  Active Products w/ 0 Offers   : ${activeProdsZeroOffers.length} (MUST BE 0)`);
  console.log(`  Active Variants w/ 0 Offers   : ${activeVarsZeroOffers.length} (MUST BE 0)`);
  console.log(`  Active Uncategorized Products : ${uncategorizedActive.length} (MUST BE 0)`);
  console.log(`  Active Products Missing Brand : ${unbrandedActive.length}`);
  console.log(`  Invalid/Null Offer URLs       : ${badUrlPrices.length} (MUST BE 0)`);

  console.log('\nMulti-Store Overlap Breakdown:');
  console.log(`  Total Multi-Store (2+ stores) : ${totalMultiStore}`);
  console.log(`    - 1 Store                   : ${dist[1] || 0}`);
  console.log(`    - 2 Stores                  : ${dist[2] || 0}`);
  console.log(`    - 3 Stores                  : ${dist[3] || 0}`);
  console.log(`    - 4 Stores                  : ${dist[4] || 0}`);
  console.log(`    - 5 Stores                  : ${dist[5] || 0}`);

  console.log(`\nDatabase Storage Footprint (${storage.source}):`);
  console.log(`  Estimated / Exact DB Size     : ${storage.databaseMb} MB / ${storage.quotaMb} MB (${storage.pctOfQuota}%)`);
  for (const t of storage.topTables) {
    console.log(`    - ${t.table_name.padEnd(28)}: ${String(t.estimated_rows).padStart(7)} rows (~${t.total_mb} MB)`);
  }

  // Spot-check random recent URLs per store (3 each for PriceOye, Shophive, Telemart; 1 each for Naheed, Al-Fatah)
  console.log('\nLive HTTP 200 URL Spot-Check:');
  let spotFailures = 0;
  for (const s of activeStores) {
    const sOffers = prices.filter((p) => p.store_id === s.id);
    const sampleCount = ['priceoye', 'shophive', 'telemart'].includes(s.slug) ? 3 : 1;
    // Draw from the latter half (recently added) deterministically spaced
    const recentSlice = sOffers.slice(Math.max(0, sOffers.length - 200));
    const picks: any[] = [];
    for (let k = 0; k < sampleCount && recentSlice.length > 0; k++) {
      const idx = Math.floor(((k + 0.5) / sampleCount) * recentSlice.length);
      picks.push(recentSlice[Math.min(idx, recentSlice.length - 1)]);
    }
    for (const pk of picks) {
      await sleep(s.slug === 'telemart' ? 1200 : 300);
      try {
        let res = await fetch(pk.product_url, {
          headers: s.slug === 'telemart' ? {} : { 'User-Agent': USER_AGENT },
          redirect: 'follow',
          signal: AbortSignal.timeout(15000),
        });
        let checkedUrl = res.url || pk.product_url;
        if (s.slug === 'telemart' && res.status === 429) {
          const u = new URL(pk.product_url);
          const jsonUrl = `${u.origin}${u.pathname.replace(/\/+$/, '')}.json`;
          res = await fetch(jsonUrl, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
          checkedUrl = jsonUrl;
        }
        if (res.status >= 200 && res.status < 400) {
          console.log(`  [${s.slug.padEnd(8)}] HTTP ${res.status} -> ${checkedUrl}`);
        } else {
          spotFailures++;
          console.log(`  [${s.slug.padEnd(8)}] FAIL (${res.status}) -> ${checkedUrl}`);
        }
      } catch (e: any) {
        spotFailures++;
        console.log(`  [${s.slug.padEnd(8)}] FAIL (${e.message}) -> ${pk.product_url}`);
      }
    }
  }

  const allPassed =
    activeStores.length === 5 &&
    dupPairs === 0 &&
    retiredPrices.length === 0 &&
    activeProdsZeroOffers.length === 0 &&
    activeVarsZeroOffers.length === 0 &&
    uncategorizedActive.length === 0 &&
    badUrlPrices.length === 0 &&
    storage.databaseMb < 380 &&
    spotFailures === 0;

  console.log(`\nAudit Result: ${allPassed ? 'PASS' : 'NEEDS ATTENTION'}\n`);
  if (!allPassed) process.exitCode = 1;
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
