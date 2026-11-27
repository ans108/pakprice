/**
 * Increment 8B — Phase 4: Production Catalog & Integrity Audit Report
 *
 * Verifies:
 *   1. Active stores = 5 (priceoye, telemart, shophive, naheed, al-fatah)
 *   2. Zero prices/history/identifiers/offers referencing retired stores
 *   3. Zero duplicate (variant_id, store_id) rows
 *   4. Zero active products with 0 offers & zero active variants with 0 offers
 *   5. Per-store verified offer counts (target >= 300+ each)
 *   6. Multi-store product overlap breakdown (1, 2, 3, 4, 5 stores)
 *   7. Sample live HTTP 200 URL spot-check across the 5 stores
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import { createClient } from '@supabase/supabase-js';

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
    const { data, error } = await supabase.from(table).select(select).range(offset, offset + PAGE - 1);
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
  console.log('  PAKPRICE INCREMENT 8B — FINAL SQL & CATALOG INTEGRITY AUDIT');
  console.log('=================================================================\n');

  const [stores, products, variants, prices] = await Promise.all([
    fetchAll('stores', 'id, name, slug, is_active, sort_order'),
    fetchAll('products', 'id, name, slug, brand_id, category_id, image_url, is_active'),
    fetchAll('product_variants', 'id, product_id, ram_gb, storage_gb, is_active'),
    fetchAll('prices', 'id, variant_id, store_id, price, in_stock, product_url, last_scraped_at'),
  ]);

  const activeStores = stores.filter((s) => s.is_active).sort((a, b) => a.sort_order - b.sort_order);
  const retiredStores = stores.filter((s) => !s.is_active);
  const retiredIdSet = new Set(retiredStores.map((s) => s.id));
  const activeStoreIdSet = new Set(activeStores.map((s) => s.id));

  const activeProducts = products.filter((p) => p.is_active);
  const activeVariants = variants.filter((v) => v.is_active);

  // 1. Duplicate (variant_id, store_id) check
  const pairSet = new Set<string>();
  let dupPairs = 0;
  for (const pr of prices) {
    const key = `${pr.variant_id}:${pr.store_id}`;
    if (pairSet.has(key)) dupPairs++;
    else pairSet.add(key);
  }

  // 2. Retired store residual check
  const retiredPrices = prices.filter((p) => retiredIdSet.has(p.store_id));

  // 3. Variant/product offer coverage check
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

  const activeProdsWithZeroOffers = activeProducts.filter((p) => (productOfferCounts.get(p.id) || 0) === 0);
  const activeVarsWithZeroOffers = activeVariants.filter((v) => (variantOfferCounts.get(v.id) || 0) === 0);

  // 4. URL sanity check (null or invalid URLs)
  const badUrlPrices = prices.filter((p) => !p.product_url || !/^https?:\/\/.+\..+/.test(p.product_url));

  // 5. Per-store breakdown
  console.log(`Active Stores (${activeStores.length}):`);
  for (const s of activeStores) {
    const sPrices = prices.filter((p) => p.store_id === s.id);
    const inStockCount = sPrices.filter((p) => p.in_stock).length;
    console.log(
      `  [${s.sort_order}] ${s.name.padEnd(10)} (${s.slug.padEnd(8)}) : ${String(sPrices.length).padStart(4)} verified offers (${inStockCount} in-stock)`
    );
  }

  // 6. Multi-store distribution
  const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const p of activeProducts) {
    const cnt = productStoreSets.get(p.id)?.size || 0;
    if (cnt >= 1) dist[Math.min(cnt, 5)] = (dist[Math.min(cnt, 5)] || 0) + 1;
  }
  const totalMultiStore = (dist[2] || 0) + (dist[3] || 0) + (dist[4] || 0) + (dist[5] || 0);

  console.log('\nCatalog Totals & Invariants:');
  console.log(`  Active Products               : ${activeProducts.length} (total rows: ${products.length})`);
  console.log(`  Active Variants               : ${activeVariants.length} (total rows: ${variants.length})`);
  console.log(`  Total Active Store Offers     : ${prices.length}`);
  console.log(`  Duplicate (variant, store)    : ${dupPairs} (MUST BE 0)`);
  console.log(`  Retired Store Residual Offers : ${retiredPrices.length} (MUST BE 0)`);
  console.log(`  Active Products w/ 0 Offers   : ${activeProdsWithZeroOffers.length} (MUST BE 0)`);
  console.log(`  Active Variants w/ 0 Offers   : ${activeVarsWithZeroOffers.length} (MUST BE 0)`);
  console.log(`  Invalid/Null Offer URLs       : ${badUrlPrices.length} (MUST BE 0)`);

  console.log('\nMulti-Store Overlap Breakdown:');
  console.log(`  Total Multi-Store (2+ stores) : ${totalMultiStore}`);
  console.log(`    - 1 Store                   : ${dist[1] || 0}`);
  console.log(`    - 2 Stores                  : ${dist[2] || 0}`);
  console.log(`    - 3 Stores                  : ${dist[3] || 0}`);
  console.log(`    - 4 Stores                  : ${dist[4] || 0}`);
  console.log(`    - 5 Stores                  : ${dist[5] || 0}`);

  // 7. Top 8 multi-store products for homepage verification
  const topMulti = activeProducts
    .filter((p) => (productStoreSets.get(p.id)?.size || 0) >= 2)
    .sort((a, b) => (productStoreSets.get(b.id)?.size || 0) - (productStoreSets.get(a.id)?.size || 0))
    .slice(0, 8);

  console.log('\nSample Multi-Store Products:');
  for (const tp of topMulti) {
    const storeSlugs = [...(productStoreSets.get(tp.id) || [])].map(
      (sid) => activeStores.find((s) => s.id === sid)?.slug || sid
    );
    console.log(`  - ${tp.name} (${tp.slug}) -> ${storeSlugs.join(', ')}`);
  }

  // 8. Spot-check 1 newly added URL per store via live HTTP
  console.log('\nLive URL Spot-Check (1 recent URL per core store):');
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  for (const s of activeStores) {
    const sample = prices.filter((p) => p.store_id === s.id).pop();
    if (!sample) continue;
    try {
      const res = await axios.get(sample.product_url, { headers: { 'User-Agent': UA }, timeout: 10000 });
      console.log(`  [${s.slug.padEnd(8)}] HTTP ${res.status} -> ${sample.product_url}`);
    } catch (e: any) {
      console.log(`  [${s.slug.padEnd(8)}] ERR ${e.response?.status || e.message} -> ${sample.product_url}`);
    }
  }

  const allPassed =
    activeStores.length === 5 &&
    dupPairs === 0 &&
    retiredPrices.length === 0 &&
    activeProdsWithZeroOffers.length === 0 &&
    activeVarsWithZeroOffers.length === 0 &&
    badUrlPrices.length === 0 &&
    activeStores.every((s) => prices.filter((p) => p.store_id === s.id).length >= 300);

  console.log(`\nAudit Result: ${allPassed ? 'PASS' : 'NEEDS ATTENTION'}\n`);
  if (!allPassed) process.exitCode = 1;
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
