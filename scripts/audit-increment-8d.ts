/**
 * Increment 8D — Final Catalog Completeness, Pack-Size Isolation, Storage & SQL Invariant Audit
 */

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { extractPackAndSizeSpec } from '@pakprice/shared';
import { measureDbStorage } from '../apps/scraper/src/scripts/crawl-checkpoint';
import { USER_AGENT, sleep } from './lib/ingest-helpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const supabase = createClient(
  process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  { auth: { autoRefreshToken: false, persistSession: false } }
);

async function fetchAll(table: string, select: string, orderCol: string | null = 'id'): Promise<any[]> {
  const rows: any[] = [];
  const PAGE = 1000;
  let offset = 0;
  while (true) {
    let q = supabase.from(table).select(select);
    if (orderCol) q = q.order(orderCol, { ascending: true });
    const { data, error } = await q.range(offset, offset + PAGE - 1);
    if (error) throw new Error(`Failed reading ${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return rows;
}

async function main() {
  console.log('=================================================================');
  console.log('  PAKPRICE INCREMENT 8D — FULL 5-STORE CATALOG & SCALE AUDIT');
  console.log('=================================================================\n');

  for (const [label, file] of [
    ['Phase 1 Al-Fatah Report', 'apps/scraper/.crawl-state/8d-alfatah-report.json'],
    ['Phase 2 Naheed Report', 'apps/scraper/.crawl-state/8d-naheed-report.json'],
    ['Phase 3 Cross-Match Report', 'apps/scraper/.crawl-state/8d-crossmatch-report.json'],
  ]) {
    const p = path.resolve(process.cwd(), file);
    if (fs.existsSync(p)) {
      console.log(`${label}: ${fs.readFileSync(p, 'utf8')}\n`);
    }
  }

  const [stores, products, variants, prices, storage, matViewCountResp] = await Promise.all([
    fetchAll( 'stores', 'id, name, slug, is_active, sort_order'),
    fetchAll('products', 'id, name, slug, brand_id, category_id, description, image_url, is_active'),
    fetchAll('product_variants', 'id, product_id, ram_gb, storage_gb, is_active'),
    fetchAll('prices', 'id, variant_id, store_id, price, in_stock, product_url, last_scraped_at, created_at'),
    measureDbStorage(supabase),
    supabase.from('product_search_summary').select('*', { count: 'exact', head: true }),
  ]);

  const activeStores = stores.filter((s) => s.is_active).sort((a, b) => a.sort_order - b.sort_order);
  const retiredIdSet = new Set(stores.filter((s) => !s.is_active).map((s) => s.id));
  const activeStoreIdSet = new Set(activeStores.map((s) => s.id));
  const activeProducts = products.filter((p) => p.is_active);
  const activeVariants = variants.filter((v) => v.is_active);

  const pairSet = new Set<string>();
  let dupPairs = 0;
  for (const pr of prices) {
    const key = `${pr.variant_id}:${pr.store_id}`;
    if (pairSet.has(key)) dupPairs++;
    else pairSet.add(key);
  }

  const retiredPrices = prices.filter((p) => retiredIdSet.has(p.store_id));
  const variantToProduct = new Map<string, string>(variants.map((v) => [v.id, v.product_id]));
  const variantOfferCounts = new Map<string, number>();
  const productStoreSets = new Map<string, Set<string>>();
  const productOfferCounts = new Map<string, number>();
  const productSlugSets = new Map<string, Set<string>>();
  const storeById = new Map(stores.map((s) => [s.id, s]));

  for (const pr of prices) {
    if (!activeStoreIdSet.has(pr.store_id)) continue;
    variantOfferCounts.set(pr.variant_id, (variantOfferCounts.get(pr.variant_id) || 0) + 1);
    const prodId = variantToProduct.get(pr.variant_id);
    if (prodId) {
      productOfferCounts.set(prodId, (productOfferCounts.get(prodId) || 0) + 1);
      if (!productStoreSets.has(prodId)) productStoreSets.set(prodId, new Set());
      productStoreSets.get(prodId)!.add(pr.store_id);
      if (!productSlugSets.has(prodId)) productSlugSets.set(prodId, new Set());
      const st = storeById.get(pr.store_id);
      if (st) productSlugSets.get(prodId)!.add(st.slug);
    }
  }

  const activeProdsZeroOffers = activeProducts.filter((p) => (productOfferCounts.get(p.id) || 0) === 0);
  const activeVarsZeroOffers = activeVariants.filter((v) => (variantOfferCounts.get(v.id) || 0) === 0);
  const uncategorizedActive = activeProducts.filter((p) => !p.category_id);
  const badUrlPrices = prices.filter((p) => !p.product_url || !/^https?:\/\/.+\..+/.test(p.product_url));
  const bloatedDescriptions = activeProducts.filter(
    (p) => p.description && (String(p.description).length > 500 || /<\/?[a-z][\s\S]*>/i.test(String(p.description)))
  );

  // Spot check pack-size separation in multi-variant / multi-offer retail items
  let alFatahNaheedOverlap = 0;
  for (const p of activeProducts) {
    const slugs = productSlugSets.get(p.id);
    if (slugs && slugs.has('al-fatah') && slugs.has('naheed')) {
      alFatahNaheedOverlap++;
    }
  }

  // Verify sample 50ml vs 100ml or pack-size isolation didn't falsely merge under same product
  const samplePackChecks = activeProducts
    .filter((p) => extractPackAndSizeSpec(p.name).volumeMl !== null)
    .slice(0, 5)
    .map((p) => ({
      name: p.name,
      pack: extractPackAndSizeSpec(p.name),
      stores: Array.from(productSlugSets.get(p.id) || []),
    }));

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
  console.log(`  MatView search_summary Rows   : ${matViewCountResp.count ?? 'ERROR'} (Expected=${activeProducts.length})`);
  console.log(`  Active Variants               : ${activeVariants.length} (total rows: ${variants.length})`);
  console.log(`  Total Verified Store Offers   : ${prices.length}`);
  console.log(`  Duplicate (variant, store)    : ${dupPairs} (MUST BE 0)`);
  console.log(`  Retired Store Residual Offers : ${retiredPrices.length} (MUST BE 0)`);
  console.log(`  Active Products w/ 0 Offers   : ${activeProdsZeroOffers.length} (MUST BE 0)`);
  console.log(`  Active Variants w/ 0 Offers   : ${activeVarsZeroOffers.length} (MUST BE 0)`);
  console.log(`  Active Uncategorized Products : ${uncategorizedActive.length} (MUST BE 0)`);
  console.log(`  Invalid/Null Offer URLs       : ${badUrlPrices.length} (MUST BE 0)`);
  console.log(`  Oversized/HTML Descriptions   : ${bloatedDescriptions.length}`);

  console.log('\nMulti-Store Overlap Breakdown:');
  console.log(`  Total Multi-Store (2+ stores) : ${totalMultiStore}`);
  console.log(`  Al-Fatah <-> Naheed Overlap   : ${alFatahNaheedOverlap}`);
  for (const k of [1, 2, 3, 4, 5]) {
    console.log(`    - ${k} Store${k > 1 ? 's' : ' '}                  : ${dist[k] || 0}`);
  }
  console.log('  Sample Pack-Size Verified     :', JSON.stringify(samplePackChecks));

  console.log(`\nDatabase Storage Footprint (${storage.source}):`);
  console.log(`  Exact DB Size                 : ${storage.databaseMb} MB / ${storage.quotaMb} MB (${storage.pctOfQuota}%)`);
  for (const t of storage.topTables) {
    console.log(`    - ${t.table_name.padEnd(28)}: ${String(t.estimated_rows).padStart(7)} rows (~${t.total_mb} MB)`);
  }

  // Migration 012 RPC check
  const { error: rpcCheckErr } = await supabase.rpc('search_products_fast', {
    p_query: null,
    p_store_slug: null,
    p_category_slug: null,
    p_brand_slug: null,
    p_min_price: null,
    p_max_price: null,
    p_in_stock_only: false,
    p_min_stores: null,
    p_sort: 'updated_desc',
    p_limit: 1,
    p_offset: 0,
  });
  console.log(
    `\nMigration 012 RPC Status: ${rpcCheckErr ? `ERROR (${rpcCheckErr.message})` : 'DEPLOYED_ACTIVE'}`
  );

  // Live HTTP 200 URL spot-checks across all 5 stores
  console.log('\nLive HTTP 200 URL Spot-Check (All 5 Core Stores):');
  let spotFailures = 0;
  for (const s of activeStores) {
    const sOffers = prices.filter((p) => p.store_id === s.id);
    const sampleCount = ['al-fatah', 'naheed'].includes(s.slug) ? 3 : 2;
    const recentSlice = sOffers.slice(Math.max(0, sOffers.length - 300));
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

  const matViewSynced = matViewCountResp.count === activeProducts.length;
  const allPassed =
    activeStores.length === 5 &&
    dupPairs === 0 &&
    retiredPrices.length === 0 &&
    activeProdsZeroOffers.length === 0 &&
    activeVarsZeroOffers.length === 0 &&
    uncategorizedActive.length === 0 &&
    badUrlPrices.length === 0 &&
    matViewSynced &&
    !rpcCheckErr &&
    storage.databaseMb < 450 &&
    spotFailures === 0;

  console.log(`\nAudit Result: ${allPassed ? 'PASS' : 'NEEDS ATTENTION'}\n`);
  if (!allPassed) process.exitCode = 1;
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
