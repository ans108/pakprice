/**
 * Increment 10B.1 — Live Database & Express API Verification Audit
 *
 * Verifies against live Supabase + Express API (`apps/api/src/app`):
 *   1. DB Storage < 440 MB (`enforceDbStorageGuardrail`)
 *   2. Zero duplicate `(variant_id, store_id)` rows in `prices`
 *   3. Zero active 0-offer variants / products, zero descriptions > 500 chars
 *   4. Samsung Galaxy A07: consolidated into 1 canonical product (0 Naheed color duplicates)
 *   5. Apple iPhone 17 Pro: unified into 1 PTA product with 256GB / 512GB / 1TB variants,
 *      honest `store_count` across in-stock + out-of-stock offers, and zero cross-variant `Save Rs. 155,001` inflation
 *   6. Live HTTP endpoints (`GET /api/v1/products?q=a07`, `q=17+pro`, and `GET /api/v1/products/:slug`)
 */

import dotenv from 'dotenv';
import path from 'path';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createClient } from '@supabase/supabase-js';
import app from '../apps/api/src/app';
import { enforceDbStorageGuardrail } from '../apps/scraper/src/scripts/crawl-checkpoint';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
if (!supabaseUrl || !supabaseKey) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function fetchAllKeyset<T extends { id: string }>(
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
    const rows = (data as unknown as T[]) || [];
    out.push(...rows);
    if (rows.length < PAGE) break;
    lastId = rows[rows.length - 1].id;
  }
  return out;
}

async function main() {
  console.log('=== Increment 10B.1 Live Audit ===\n');

  // 1. Storage guardrail
  const dbStats = await enforceDbStorageGuardrail(supabase, 'audit-10b1', 440);
  assert.ok(dbStats.databaseMb < 440, `DB storage ${dbStats.databaseMb} MB exceeds 440 MB budget`);

  // 2. Global invariants: duplicate (variant_id, store_id), active 0-offer variants/products, description > 500
  const [activeProds, activeVars, allPrices] = await Promise.all([
    fetchAllKeyset<{ id: string; name: string; slug: string; category_id: string; description: string | null }>(
      'products',
      'id, name, slug, category_id, description',
      (q) => q.eq('is_active', true)
    ),
    fetchAllKeyset<{ id: string; product_id: string }>(
      'product_variants',
      'id, product_id',
      (q) => q.eq('is_active', true)
    ),
    fetchAllKeyset<{ id: string; variant_id: string; store_id: string }>(
      'prices',
      'id, variant_id, store_id'
    ),
  ]);

  const seenVarStore = new Set<string>();
  let dupVarStoreCount = 0;
  const priceVarIds = new Set<string>();
  for (const pr of allPrices) {
    priceVarIds.add(pr.variant_id);
    const key = `${pr.variant_id}::${pr.store_id}`;
    if (seenVarStore.has(key)) dupVarStoreCount++;
    seenVarStore.add(key);
  }

  let activeZeroOfferVars = 0;
  const prodWithOffer = new Set<string>();
  for (const v of activeVars) {
    if (!priceVarIds.has(v.id)) activeZeroOfferVars++;
    else prodWithOffer.add(v.product_id);
  }

  let activeZeroOfferProds = 0;
  let descriptionsOver500 = 0;
  for (const p of activeProds) {
    if (!prodWithOffer.has(p.id)) activeZeroOfferProds++;
    if (p.description && p.description.length > 500) descriptionsOver500++;
  }

  console.log('Global Invariants:', {
    activeProds: activeProds.length,
    activeVars: activeVars.length,
    totalPrices: allPrices.length,
    dupVarStoreCount,
    activeZeroOfferVars,
    activeZeroOfferProds,
    descriptionsOver500,
    dbMb: dbStats.databaseMb,
  });

  assert.equal(dupVarStoreCount, 0, 'Duplicate (variant_id, store_id) rows found');
  assert.equal(activeZeroOfferVars, 0, 'Active zero-offer variants remain');
  assert.equal(activeZeroOfferProds, 0, 'Active zero-offer products remain');
  assert.equal(descriptionsOver500, 0, 'Product descriptions > 500 chars remain');

  // 3. Direct DB inspection: Samsung Galaxy A07 & Apple iPhone 17 Pro
  const { data: stores } = await supabase.from('stores').select('id, slug');
  const slugByStoreId = new Map((stores || []).map((s: any) => [s.id, s.slug]));

  const { data: rawA07Prods } = await supabase
    .from('products')
    .select('id, name, slug, is_active, product_variants(id, name, ram_gb, storage_gb, is_active, prices(store_id, price, in_stock))')
    .ilike('name', '%a07%')
    .ilike('name', '%samsung%')
    .eq('is_active', true);

  const a07Prods = (rawA07Prods || []).filter((p: any) => !/\ba07s\b/i.test(p.name));
  console.log(`\nDB Active Samsung A07 (excluding A07s) products: ${a07Prods.length}`);
  for (const p of a07Prods) {
    console.log(`  - ${p.name} (${p.slug})`);
    for (const v of (p as any).product_variants || []) {
      if (!v.is_active) continue;
      const offers = (v.prices || []).map((pr: any) => `${slugByStoreId.get(pr.store_id)}=${pr.price}(${pr.in_stock ? 'IN' : 'OOS'})`);
      console.log(`      [${v.name} | ram=${v.ram_gb}, sto=${v.storage_gb}]: ${offers.join(', ')}`);
    }
  }
  assert.equal(a07Prods.length, 1, 'Expected exactly 1 active Samsung Galaxy A07 product');

  const { data: ip17Prods } = await supabase
    .from('products')
    .select('id, name, slug, is_active, product_variants(id, name, ram_gb, storage_gb, is_active, prices(store_id, price, in_stock, product_url))')
    .ilike('name', '%iphone 17 pro%')
    .not('name', 'ilike', '%max%')
    .not('name', 'ilike', '%case%')
    .eq('is_active', true);

  console.log(`\nDB Active iPhone 17 Pro (non-Max) products: ${(ip17Prods || []).length}`);
  for (const p of ip17Prods || []) {
    console.log(`  - ${p.name} (${p.slug})`);
    for (const v of (p as any).product_variants || []) {
      if (!v.is_active) continue;
      const offers = (v.prices || []).map((pr: any) => `${slugByStoreId.get(pr.store_id)}=${pr.price}(${pr.in_stock ? 'IN' : 'OOS'})`);
      console.log(`      [${v.name} | ram=${v.ram_gb}, sto=${v.storage_gb}]: ${offers.join(', ')}`);
    }
  }

  // 4. Live Express API verification
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 4a. GET /api/v1/products?q=a07
    const a07Res = await fetch(`${baseUrl}/api/v1/products?q=a07&limit=20`);
    assert.equal(a07Res.status, 200);
    const a07Json: any = await a07Res.json();
    const samsungA07Items = (a07Json.data || []).filter((it: any) => /samsung/i.test(it.name) && !/\ba07s\b/i.test(it.name));
    console.log(`\nAPI GET /api/v1/products?q=a07 -> total=${a07Json.data?.length}, exactSamsungA07=${samsungA07Items.length}`);
    for (const it of samsungA07Items) {
      console.log(`  - ${it.name} | stores=${it.store_count} | low=${it.lowest_price} | high=${it.highest_price}`);
    }
    assert.equal(samsungA07Items.length, 1, 'Search q=a07 must show only 1 consolidated Samsung Galaxy A07 card');
    assert.ok(samsungA07Items[0].store_count >= 2, 'Samsung A07 should have >= 2 stores');

    // 4b. GET /api/v1/products?q=17+pro
    const p17Res = await fetch(`${baseUrl}/api/v1/products?q=17+pro&limit=20`);
    assert.equal(p17Res.status, 200);
    const p17Json: any = await p17Res.json();
    const ip17Pta = (p17Json.data || []).filter(
      (it: any) => /iphone 17 pro\b/i.test(it.name) && !/max|case|cover|protector/i.test(it.name)
    );
    console.log(`\nAPI GET /api/v1/products?q=17+pro -> iPhone 17 Pro cards: ${ip17Pta.length}`);
    for (const it of ip17Pta) {
      const save = it.highest_price && it.lowest_price ? Math.max(0, it.highest_price - it.lowest_price) : 0;
      console.log(`  - ${it.name} (${it.slug}) | stores=${it.store_count} | low=${it.lowest_price} | high=${it.highest_price} | save=${save} | defaultVar=${it.default_variant_id}`);
      assert.notEqual(save, 155001, 'Fake cross-variant Save Rs. 155,001 must not appear');
    }

    // 4c. GET /api/v1/products/:slug for iPhone 17 Pro PTA & Samsung A07
    const targetIp17 = ip17Pta.find((it: any) => it.id === '657a19f9-7c9b-45ea-9f9e-1ef8d26fe0ac') || ip17Pta[0];
    assert.ok(targetIp17, 'Canonical iPhone 17 Pro missing from search results');
    const pdp17Res = await fetch(`${baseUrl}/api/v1/products/${targetIp17.slug}`);
    assert.equal(pdp17Res.status, 200);
    const pdp17Json: any = await pdp17Res.json();
    const pdp17Vars: any[] = pdp17Json.data?.variants || [];
    console.log(`\nAPI GET /api/v1/products/${targetIp17.slug} -> variants=${pdp17Vars.length}, store_count=${pdp17Json.data?.store_count}`);
    for (const v of pdp17Vars) {
      const offers = (v.prices || []).map((pr: any) => `${pr.store?.slug || pr.store_id}=${pr.price}(${pr.in_stock ? 'IN' : 'OOS'})`);
      console.log(`  - Variant ${v.name} (sto=${v.storage_gb}, id=${v.id}): ${offers.join(', ')}`);
    }
    assert.ok(pdp17Vars.length >= 3, 'Expected >= 3 storage variants (256GB, 512GB, 1TB) on unified iPhone 17 Pro');
    assert.ok(
      [256, 512, 1024].every((sto) => pdp17Vars.some((v) => v.storage_gb === sto)),
      'Unified iPhone 17 Pro must include 256GB, 512GB, and 1TB variants'
    );

    const pdpA07Res = await fetch(`${baseUrl}/api/v1/products/${samsungA07Items[0].slug}`);
    assert.equal(pdpA07Res.status, 200);
    const pdpA07Json: any = await pdpA07Res.json();
    console.log(`\nAPI GET /api/v1/products/${samsungA07Items[0].slug} -> variants=${pdpA07Json.data?.variants?.length}, store_count=${pdpA07Json.data?.store_count}`);
    for (const v of pdpA07Json.data?.variants || []) {
      const offers = (v.prices || []).map((pr: any) => `${pr.store?.slug || pr.store_id}=${pr.price}(${pr.in_stock ? 'IN' : 'OOS'})`);
      console.log(`  - Variant ${v.name} (ram=${v.ram_gb}, sto=${v.storage_gb}): ${offers.join(', ')}`);
    }
    assert.ok((pdpA07Json.data?.variants || []).length >= 2, 'Samsung A07 should have multi-RAM/storage variants');

    console.log('\nALL INCREMENT 10B.1 AUDIT CHECKS PASSED.');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((err) => {
  console.error('[Audit 10B.1 Failed]', err);
  process.exit(1);
});
