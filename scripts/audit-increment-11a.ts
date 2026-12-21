/**
 * Increment 11A — Live Verification Audit
 *
 * Verifies:
 *   1. Xiaomi Redmi Note 17 5G live in Supabase + Express API search with PriceOye's real live price (Rs 115,495, 8GB/256GB, Mobiles, valid image & HTTP 200 URL)
 *   2. Global SQL invariants (0 dup (variant_id, store_id), 0 active 0-offer variants/products, 0 uncategorized active products)
 *   3. Newly created products today have <= 500 char descriptions and valid category_id
 *   4. DB storage MB / 500 MB cleanly under 445 MB guardrail
 */

import dotenv from 'dotenv';
import path from 'path';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import app from '../apps/api/src/app';
import { createBulkSupabaseClient } from '../apps/scraper/src/utils/bulkRefreshHelpers';
import { measureDbStorage } from '../apps/scraper/src/scripts/crawl-checkpoint';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

async function fetchAllKeyset<T extends { id: string }>(
  supabase: any,
  table: string,
  cols: string,
  filterFn?: (q: any) => any
): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  let lastId: string | null = null;
  while (true) {
    let q = supabase.from(table).select(cols).order('id', { ascending: true }).limit(PAGE);
    if (filterFn) q = filterFn(q);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) throw new Error(`fetchAllKeyset(${table}) failed: ${error.message}`);
    const rows = (data as T[]) || [];
    out.push(...rows);
    if (rows.length < PAGE) break;
    lastId = rows[rows.length - 1].id;
  }
  return out;
}

async function main() {
  console.log('=== Increment 11A Live Verification Audit ===\n');
  const supabase = createBulkSupabaseClient();

  const dbStats = await measureDbStorage(supabase);
  console.log('DB Storage Stats:', {
    databaseMb: dbStats.databaseMb,
    quotaMb: dbStats.quotaMb,
    pctOfQuota: dbStats.pctOfQuota,
    tableCounts: dbStats.tableCounts,
  });
  assert.ok(dbStats.databaseMb < 445, `DB size ${dbStats.databaseMb} MB >= 445 MB`);

  // Priority Check: Xiaomi Redmi Note 17 5G family in Supabase
  const { data: note17Rows, error: nErr } = await supabase
    .from('products')
    .select(
      'id, name, slug, image_url, description, is_active, brand:brands(name, slug), category:categories(name, slug), variants:product_variants(id, name, ram_gb, storage_gb, prices(price, original_price, in_stock, product_url, last_scraped_at, store:stores(slug)))'
    )
    .ilike('name', '%Redmi Note 17%');
  if (nErr) throw nErr;
  console.log('\nSupabase Xiaomi Redmi Note 17 rows:', JSON.stringify(note17Rows, null, 2));

  const target = (note17Rows || []).find((p: any) =>
    /^xiaomi\s+redmi\s+note\s+17\s+5g$/i.test(String(p.name || '').trim())
  );
  assert.ok(target, 'Expected Xiaomi Redmi Note 17 5G in Supabase');
  assert.equal((target as any).category?.slug, 'mobiles', 'Expected Mobiles category');
  assert.equal((target as any).brand?.slug, 'xiaomi', `Expected xiaomi brand, got ${(target as any).brand?.slug}`);
  assert.ok(target.image_url && /^https?:\/\//i.test(target.image_url), 'Expected valid image_url');

  const v = (target as any).variants?.[0];
  assert.equal(v?.ram_gb, 8, `Expected 8GB RAM, got ${v?.ram_gb}`);
  assert.equal(v?.storage_gb, 256, `Expected 256GB storage, got ${v?.storage_gb}`);
  const poOffer = (v?.prices || []).find((pr: any) => pr.store?.slug === 'priceoye');
  assert.ok(poOffer, 'Expected PriceOye offer on Xiaomi Redmi Note 17 5G');
  assert.equal(Number(poOffer.price), 115495, `Expected Rs 115,495, got ${poOffer.price}`);
  assert.equal(poOffer.in_stock, true, 'Expected in_stock=true for priced Preorder launch');

  const [urlRes, imgRes] = await Promise.all([
    fetch(poOffer.product_url, {
      method: 'HEAD',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(15000),
    }),
    fetch(target.image_url, { method: 'HEAD', signal: AbortSignal.timeout(15000) }),
  ]);
  console.log('\nLive URL checks:', { productUrlStatus: urlRes.status, imageUrlStatus: imgRes.status });
  assert.equal(urlRes.status, 200, `Expected HTTP 200 for ${poOffer.product_url}`);
  assert.equal(imgRes.status, 200, `Expected HTTP 200 for ${target.image_url}`);

  // Express API search check
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const apiRes = await fetch(`http://127.0.0.1:${port}/api/v1/products?q=Xiaomi+Redmi+Note+17+5G&limit=5`);
    assert.equal(apiRes.status, 200);
    const apiJson: any = await apiRes.json();
    console.log(
      '\nAPI GET /api/v1/products?q=Xiaomi+Redmi+Note+17+5G:',
      JSON.stringify(
        (apiJson.data || []).slice(0, 3).map((x: any) => ({
          name: x.name,
          slug: x.slug,
          minPrice: x.min_price ?? x.minPrice ?? x.lowest_price,
          category: x.category?.slug ?? x.category_slug,
          storeCount: x.store_count ?? x.storeCount,
        })),
        null,
        2
      )
    );
    const apiHit = (apiJson.data || []).find((x: any) => /xiaomi\s+redmi\s+note\s+17\s+5g/i.test(x.name || ''));
    assert.ok(apiHit, 'Expected Xiaomi Redmi Note 17 5G returned by live Express API search');
  } finally {
    (server as any).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Global SQL invariants
  const [activeProds, activeVars, allPrices] = await Promise.all([
    fetchAllKeyset<{ id: string; category_id: string | null }>(supabase, 'products', 'id, category_id', (q) =>
      q.eq('is_active', true)
    ),
    fetchAllKeyset<{ id: string; product_id: string }>(supabase, 'product_variants', 'id, product_id', (q) =>
      q.eq('is_active', true)
    ),
    fetchAllKeyset<{ id: string; variant_id: string; store_id: string }>(supabase, 'prices', 'id, variant_id, store_id'),
  ]);

  const seenVarStore = new Set<string>();
  let dupVarStoreCount = 0;
  const priceVarIds = new Set<string>();
  for (const pr of allPrices) {
    priceVarIds.add(pr.variant_id);
    const k = `${pr.variant_id}::${pr.store_id}`;
    if (seenVarStore.has(k)) dupVarStoreCount++;
    seenVarStore.add(k);
  }
  const activeZeroOfferVars = activeVars.filter((vr) => !priceVarIds.has(vr.id)).length;
  const prodsWithOffers = new Set(activeVars.filter((vr) => priceVarIds.has(vr.id)).map((vr) => vr.product_id));
  const activeZeroOfferProds = activeProds.filter((p) => !prodsWithOffers.has(p.id)).length;
  const uncategorizedActiveProds = activeProds.filter((p) => !p.category_id).length;

  console.log('\nGlobal SQL Invariants:', {
    activeProds: activeProds.length,
    activeVars: activeVars.length,
    totalPrices: allPrices.length,
    dupVarStoreCount,
    activeZeroOfferVars,
    activeZeroOfferProds,
    uncategorizedActiveProds,
  });
  assert.equal(dupVarStoreCount, 0);
  assert.equal(activeZeroOfferVars, 0);
  assert.equal(activeZeroOfferProds, 0);
  assert.equal(uncategorizedActiveProds, 0);

  // Check newly created products today (2026-12-21)
  const { data: recentProds } = await supabase
    .from('products')
    .select('id, name, category_id, brand_id, description, created_at')
    .gte('created_at', '2026-12-21T10:00:00Z');
  const overDesc = (recentProds || []).filter((p: any) => p.description && String(p.description).length > 500).length;
  const noCatRecent = (recentProds || []).filter((p: any) => !p.category_id).length;
  console.log('\nNewly created products today (2026-12-21):', {
    count: recentProds?.length ?? 0,
    noCatRecent,
    overDesc,
    samples: (recentProds || []).slice(0, 6).map((p: any) => p.name),
  });
  assert.equal(overDesc, 0);
  assert.equal(noCatRecent, 0);

  console.log('\nALL INCREMENT 11A AUDIT CHECKS PASSED.');
}

main().catch((err) => {
  console.error('[Audit 11A Failed]', err);
  process.exit(1);
});
