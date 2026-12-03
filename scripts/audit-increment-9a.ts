/**
 * Increment 9A — Pre-Launch 5-Store Completeness, Model-Code Dedupe, Search & Guardrail Audit
 */

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { extractPackAndSizeSpec, extractScreenSizeInches, normalizeProductName } from '@pakprice/shared';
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
  console.log('  PAKPRICE INCREMENT 9A — PRE-LAUNCH 5-STORE & SEARCH AUDIT');
  console.log('=================================================================\n');

  for (const [label, file] of [
    ['Al-Fatah 9A Report', 'apps/scraper/.crawl-state/9a-alfatah-report.json'],
    ['Shophive 9A Report', 'apps/scraper/.crawl-state/9a-shophive-report.json'],
    ['PriceOye 9A Report', 'apps/scraper/.crawl-state/9a-priceoye-report.json'],
    ['Telemart 9A Report', 'apps/scraper/.crawl-state/9a-telemart-report.json'],
    ['Naheed 9A Report', 'apps/scraper/.crawl-state/9a-naheed-report.json'],
    ['Phase 3 Dedupe Report', 'apps/scraper/.crawl-state/9a-dedupe-report.json'],
    ['Global Dedupe 9A Report', 'apps/scraper/.crawl-state/9a-global-dedupe-report.json'],
  ]) {
    const p = path.resolve(process.cwd(), file);
    if (fs.existsSync(p)) {
      console.log(`${label}: ${fs.readFileSync(p, 'utf8')}\n`);
    }
  }

  const [stores, products, variants, prices, storage, matViewCountResp] = await Promise.all([
    fetchAll('stores', 'id, name, slug, is_active, sort_order'),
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
  const storeById = new Map(stores.map((s) => [s.id, s]));

  const pairSet = new Set<string>();
  let dupPairs = 0;
  for (const pr of prices) {
    const key = `${pr.variant_id}:${pr.store_id}`;
    if (pairSet.has(key)) dupPairs++;
    else pairSet.add(key);
  }

  const retiredPrices = prices.filter((p) => retiredIdSet.has(p.store_id));
  const variantToProduct = new Map<string, string>(variants.map((v) => [v.id, v.product_id]));
  const productById = new Map<string, any>(products.map((p) => [p.id, p]));
  const variantOfferCounts = new Map<string, number>();
  const productStoreSets = new Map<string, Set<string>>();
  const productOfferCounts = new Map<string, number>();
  const productSlugSets = new Map<string, Set<string>>();
  const productPricesMap = new Map<string, any[]>();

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
      if (!productPricesMap.has(prodId)) productPricesMap.set(prodId, []);
      productPricesMap.get(prodId)!.push({ ...pr, storeSlug: st?.slug });
    }
  }

  const activeProdsZeroOffers = activeProducts.filter((p) => (productOfferCounts.get(p.id) || 0) === 0);
  const activeVarsZeroOffers = activeVariants.filter((v) => (variantOfferCounts.get(v.id) || 0) === 0);
  const uncategorizedActive = activeProducts.filter((p) => !p.category_id);
  const badUrlPrices = prices.filter((p) => !p.product_url || !/^https?:\/\/.+\..+/.test(p.product_url));
  const bloatedDescriptions = activeProducts.filter(
    (p) => p.description && (String(p.description).length > 500 || /<\/?[a-z][\s\S]*>/i.test(String(p.description)))
  );
  const activeVarsByProd = new Map<string, any[]>();
  for (const v of activeVariants) {
    if (!activeVarsByProd.has(v.product_id)) activeVarsByProd.set(v.product_id, []);
    activeVarsByProd.get(v.product_id)!.push(v);
  }
  const dupGroupsByKey = new Map<string, any[]>();
  for (const p of activeProducts) {
    const norm = normalizeProductName(p.name);
    if (!norm) continue;
    const pVars = activeVarsByProd.get(p.id) || [];
    const specKey =
      pVars.length === 1 && (pVars[0].ram_gb != null || pVars[0].storage_gb != null)
        ? `${pVars[0].ram_gb ?? '*'}:${pVars[0].storage_gb ?? '*'}`
        : 'default';
    const k = `${p.brand_id || 'null'}::${norm}::${specKey}`;
    if (!dupGroupsByKey.has(k)) dupGroupsByKey.set(k, []);
    dupGroupsByKey.get(k)!.push(p);
  }
  let exactBrandNormSameSpecDups = 0;
  let priceGapProtectedDups = 0;
  for (const list of dupGroupsByKey.values()) {
    if (list.length <= 1) continue;
    const allPrices = list
      .flatMap((p) => (productPricesMap.get(p.id) || []).map((x: any) => Number(x.price)))
      .filter((n) => n > 0);
    const ratio = allPrices.length >= 2 ? Math.max(...allPrices) / Math.min(...allPrices) : 1;
    if (ratio > 3.5) {
      priceGapProtectedDups++;
    } else {
      exactBrandNormSameSpecDups++;
    }
  }

  let alFatahNaheedOverlap = 0;
  let shophiveAlFatahOverlap = 0;
  let priceoyeShophiveOverlap = 0;
  for (const p of activeProducts) {
    const slugs = productSlugSets.get(p.id);
    if (!slugs) continue;
    if (slugs.has('al-fatah') && slugs.has('naheed')) alFatahNaheedOverlap++;
    if (slugs.has('al-fatah') && slugs.has('shophive')) shophiveAlFatahOverlap++;
    if (slugs.has('priceoye') && slugs.has('shophive')) priceoyeShophiveOverlap++;
  }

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
  console.log(`  Exact Duplicate Active Groups : ${exactBrandNormSameSpecDups} (MUST BE 0; ${priceGapProtectedDups} >3.5x price-gap protected)`);
  console.log(`  Invalid/Null Offer URLs       : ${badUrlPrices.length} (MUST BE 0)`);
  console.log(`  Oversized/HTML Descriptions   : ${bloatedDescriptions.length}`);

  console.log('\nMulti-Store Overlap Breakdown:');
  console.log(`  Total Multi-Store (2+ stores) : ${totalMultiStore} (8D baseline: 1843)`);
  console.log(`  Al-Fatah <-> Naheed Overlap   : ${alFatahNaheedOverlap}`);
  console.log(`  Al-Fatah <-> Shophive Overlap : ${shophiveAlFatahOverlap}`);
  console.log(`  PriceOye <-> Shophive Overlap : ${priceoyeShophiveOverlap}`);
  for (const k of [1, 2, 3, 4, 5]) {
    console.log(`    - ${k} Store${k > 1 ? 's' : ' '}                  : ${dist[k] || 0}`);
  }

  console.log(`\nDatabase Storage Footprint (${storage.source}):`);
  console.log(`  Exact DB Size                 : ${storage.databaseMb} MB / ${storage.quotaMb} MB (${storage.pctOfQuota}%)`);
  for (const t of storage.topTables) {
    console.log(`    - ${t.table_name.padEnd(28)}: ${String(t.estimated_rows).padStart(7)} rows (~${t.total_mb} MB)`);
  }

  // User-Reported Cases & Model-Code Search Verification
  console.log('\nUser-Reported Cases & Search RPC Checks:');
  let case19hfabOk = false;
  let case43s80Ok = false;
  let case43s51kOk = false;
  let caseTabS11Ok = false;

  const p19hfab = activeProducts.filter((p) => /19hfab/i.test(p.name));
  console.log(`  [Case 0: 19hfab] DB matches (${p19hfab.length}):`);
  for (const p of p19hfab) {
    const slugs = Array.from(productSlugSets.get(p.id) || []);
    const prList = (productPricesMap.get(p.id) || []).map((x) => `${x.storeSlug}:Rs${x.price}`);
    if (
      p19hfab.length === 1 &&
      slugs.includes('al-fatah') &&
      slugs.includes('shophive') &&
      slugs.includes('priceoye')
    ) {
      case19hfabOk = true;
    }
    console.log(`    - ${p.name} [${slugs.join(', ')}] -> ${prList.join(' | ')}`);
  }

  const p43s80 = activeProducts.filter((p) => /43s80|h43s80/i.test(p.name));
  console.log(`  [Case 1: 43s80] DB matches (${p43s80.length}):`);
  for (const p of p43s80) {
    const slugs = Array.from(productSlugSets.get(p.id) || []);
    const prList = (productPricesMap.get(p.id) || []).map((x) => `${x.storeSlug}:Rs${x.price}`);
    if (slugs.includes('al-fatah') && !((productPricesMap.get(p.id) || []).some((x) => /50s800/i.test(x.product_url)))) {
      case43s80Ok = true;
    }
    console.log(`    - ${p.name} [${slugs.join(', ')}] -> ${prList.join(' | ')}`);
  }

  const p43s51k = activeProducts.filter((p) => /43s51k/i.test(p.name));
  console.log(`  [Case 2: 43s51k] DB matches (${p43s51k.length}):`);
  for (const p of p43s51k) {
    const slugs = Array.from(productSlugSets.get(p.id) || []);
    const prList = (productPricesMap.get(p.id) || []).map((x) => `${x.storeSlug}:Rs${x.price}`);
    if (slugs.includes('al-fatah') && slugs.includes('shophive')) case43s51kOk = true;
    console.log(`    - ${p.name} [${slugs.join(', ')}] -> ${prList.join(' | ')}`);
  }
  const p43s59kWrong = prices.filter((pr) => /tcl-43s51k/i.test(pr.product_url) && /43s59k/i.test(productById.get(variantToProduct.get(pr.variant_id) || '')?.name || ''));
  console.log(`  [Case 2 Guard] tcl-43s51k wrongly attached to 43S59K: ${p43s59kWrong.length} (MUST BE 0)`);

  const ps11 = activeProducts.filter((p) => /s11\s*ultra/i.test(p.name));
  console.log(`  [Case 3: Tab S11 Ultra] DB matches (${ps11.length}):`);
  for (const p of ps11) {
    const slugs = Array.from(productSlugSets.get(p.id) || []);
    const vars = variants.filter((v) => v.product_id === p.id && v.is_active).map((v) => `${v.ram_gb ?? '?'}GB/${v.storage_gb ?? '?'}GB`);
    const prList = (productPricesMap.get(p.id) || []).map((x) => `${x.storeSlug}:Rs${x.price}`);
    if (slugs.includes('priceoye') && slugs.includes('shophive')) caseTabS11Ok = true;
    console.log(`    - ${p.name} [${slugs.join(', ')}] vars=${vars.join(',')} -> ${prList.join(' | ')}`);
  }

  let searchRpcErrCount = 0;
  let search19hfabStores = 0;
  let searchTabS11Count = 0;
  for (const q of ['19hfab', '43s80', '43s51k', 'tab s11 ultra', 'a08']) {
    const { data: rpcRows, error: rpcErr } = await supabase.rpc('search_products_fast', {
      p_query: q,
      p_store_slug: null,
      p_category_slug: null,
      p_brand_slug: null,
      p_min_price: null,
      p_max_price: null,
      p_in_stock_only: null,
      p_min_stores: null,
      p_sort: 'relevance',
      p_limit: 5,
      p_offset: 0,
    });
    if (rpcErr) searchRpcErrCount++;
    if (q === '19hfab' && rpcRows?.length) {
      search19hfabStores = productStoreSets.get(rpcRows[0].product_id)?.size || 0;
    }
    if (q === 'tab s11 ultra') searchTabS11Count = rpcRows?.length || 0;
    const topNames = (rpcRows || []).map((r: any) => {
      const pr = productById.get(r.product_id);
      const cnt = productStoreSets.get(r.product_id)?.size || 0;
      return `${pr?.name || r.product_id} (${cnt} stores, Rs${r.effective_price})`;
    });
    console.log(`  RPC search("${q}") => ${rpcErr ? `ERR: ${rpcErr.message}` : `${rpcRows?.length || 0} hits -> ${topNames.slice(0, 3).join(' ; ')}`}`);
  }

  // Spot check pack-size & screen-size separation integrity
  const samplePack = activeProducts
    .filter((p) => extractPackAndSizeSpec(p.name).volumeMl !== null)
    .slice(0, 3)
    .map((p) => `${p.name} [${Array.from(productSlugSets.get(p.id) || []).join(',')}]`);
  console.log(`\nPack-Size Sample Isolation: ${samplePack.join(' | ')}`);

  // Live HTTP 200 URL spot-checks across all 5 stores (rate-limit safe for Shopify/Cloudflare)
  console.log('\nLive HTTP 200 URL Spot-Check (All 5 Core Stores):');
  let spotFailures = 0;
  for (const s of activeStores) {
    const sOffers = prices.filter((p) => p.store_id === s.id);
    const recentSlice = sOffers.slice(Math.max(0, sOffers.length - 500));
    const picks: any[] = [];
    for (let k = 0; k < 3 && recentSlice.length > 0; k++) {
      const idx = Math.floor(((k + 0.5) / 3) * recentSlice.length);
      picks.push(recentSlice[Math.min(idx, recentSlice.length - 1)]);
    }
    for (const pk of picks) {
      let checkedUrl = pk.product_url;
      let statusCode = 0;
      let errMsg = '';
      for (let attempt = 1; attempt <= 3; attempt++) {
        await sleep(s.slug === 'telemart' || s.slug === 'al-fatah' ? 1600 * attempt : 350);
        try {
          let res = await fetch(pk.product_url, {
            headers: s.slug === 'telemart' ? {} : { 'User-Agent': USER_AGENT },
            redirect: 'follow',
            signal: AbortSignal.timeout(15000),
          });
          checkedUrl = res.url || pk.product_url;
          if (s.slug === 'telemart' && res.status === 429) {
            const u = new URL(pk.product_url);
            const jsonUrl = `${u.origin}${u.pathname.replace(/\/+$/, '')}.json`;
            res = await fetch(jsonUrl, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
            checkedUrl = jsonUrl;
          }
          statusCode = res.status;
          if (statusCode === 429 && attempt < 3) continue;
          break;
        } catch (e: any) {
          errMsg = e.message;
        }
      }
      if (statusCode >= 200 && statusCode < 400) {
        console.log(`  [${s.slug.padEnd(8)}] HTTP ${statusCode} -> ${checkedUrl}`);
      } else {
        spotFailures++;
        console.log(`  [${s.slug.padEnd(8)}] FAIL (${statusCode || errMsg}) -> ${checkedUrl}`);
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
    exactBrandNormSameSpecDups === 0 &&
    badUrlPrices.length === 0 &&
    bloatedDescriptions.length === 0 &&
    p43s59kWrong.length === 0 &&
    case19hfabOk &&
    case43s80Ok &&
    case43s51kOk &&
    caseTabS11Ok &&
    matViewSynced &&
    searchRpcErrCount === 0 &&
    search19hfabStores >= 3 &&
    searchTabS11Count >= 2 &&
    storage.databaseMb < 435 &&
    spotFailures === 0;

  console.log(`\nAudit Result: ${allPassed ? 'PASS' : 'NEEDS ATTENTION'}\n`);
  if (!allPassed) process.exitCode = 1;
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
