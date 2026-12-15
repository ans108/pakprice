/**
 * Increment 10C — Phase 5: Live Verification & Database / API Audit
 *
 * Verifies against live Supabase + Express API (`apps/api/src/app`):
 *   1. Apple iPhone 6s Plus (discontinued on PriceOye): 0 rows remaining in Supabase (`products`, `product_variants`, `prices`)
 *   2. Soundpeats Q3 Pro ANC Wireless Earbuds: live DB `in_stock` reflects true store availability (`false` on PriceOye & Telemart)
 *   3. Global DB invariants: 0 duplicate `(variant_id, store_id)`, 0 active 0-offer products/variants, `get_db_storage_stats()` MB reported cleanly
 *   4. Multi-store safety check & search endpoint check via Express API (`GET /api/v1/products?q=...`)
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createClient } from '@supabase/supabase-js';
import app from '../apps/api/src/app';
import { measureDbStorage } from '../apps/scraper/src/scripts/crawl-checkpoint';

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
  console.log('=== Increment 10C Live Verification Audit ===\n');

  const afterStats = await measureDbStorage(supabase);
  console.log('DB Storage Stats:', {
    databaseMb: afterStats.databaseMb,
    quotaMb: afterStats.quotaMb,
    pctOfQuota: afterStats.pctOfQuota,
    tableCounts: afterStats.tableCounts,
  });
  assert.ok(afterStats.databaseMb < 440, `DB storage ${afterStats.databaseMb} MB exceeds 440 MB guardrail`);

  // Check sweep checkpoint if present
  const ckPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/purge-discontinued-10c.json');
  if (fs.existsSync(ckPath)) {
    const ck = JSON.parse(fs.readFileSync(ckPath, 'utf8'));
    console.log('\nPhase 3 Sweep Summary (from checkpoint):', {
      initialDbMb: ck.initialDbMb,
      afterDbMb: afterStats.databaseMb,
      mbDelta: Number((ck.initialDbMb - afterStats.databaseMb).toFixed(2)),
      stats: ck.stats,
    });
  }

  // 1. Priority Check 1 — Apple iPhone 6s Plus (0 rows in Supabase)
  const { data: ip6sPlusRows } = await supabase
    .from('products')
    .select('id, name, slug, is_active, product_variants(id, prices(id, store_id, price))')
    .ilike('name', '%iphone 6s plus%');
  console.log(`\nPriority Check 1 — Apple iPhone 6s Plus rows in products: ${(ip6sPlusRows || []).length}`);
  if ((ip6sPlusRows || []).length > 0) {
    console.log(JSON.stringify(ip6sPlusRows, null, 2));
  }
  assert.equal((ip6sPlusRows || []).length, 0, 'Expected Apple iPhone 6s Plus to be completely deleted from Supabase (0 rows)');

  // 2. Priority Check 2 — Soundpeats Q3 Pro ANC Wireless Earbuds
  const { data: stores } = await supabase.from('stores').select('id, slug');
  const slugByStore = new Map((stores || []).map((s: any) => [s.id, s.slug]));
  const { data: soundpeatsRows } = await supabase
    .from('products')
    .select('id, name, slug, is_active, product_variants(id, name, prices(id, store_id, price, in_stock, product_url, last_scraped_at))')
    .ilike('name', '%soundpeats q3 pro anc%');
  console.log(`\nPriority Check 2 — Soundpeats Q3 Pro ANC rows (${(soundpeatsRows || []).length}):`);
  for (const p of soundpeatsRows || []) {
    console.log(`  - ${p.name} (${p.slug}) active=${p.is_active}`);
    for (const v of (p as any).product_variants || []) {
      for (const pr of v.prices || []) {
        const sSlug = slugByStore.get(pr.store_id) || pr.store_id;
        console.log(`      ${sSlug}: Rs ${pr.price} | in_stock=${pr.in_stock} | scraped=${pr.last_scraped_at} | url=${pr.product_url}`);
        assert.equal(pr.in_stock, false, `Expected Soundpeats Q3 Pro ANC on ${sSlug} to be in_stock=false`);
      }
    }
  }
  assert.ok((soundpeatsRows || []).length >= 1, 'Expected Soundpeats Q3 Pro ANC product to remain cleanly with accurate OOS status');

  // 3. Global SQL invariants
  const [activeProds, activeVars, allPrices] = await Promise.all([
    fetchAllKeyset<{ id: string }>('products', 'id', (q) => q.eq('is_active', true)),
    fetchAllKeyset<{ id: string; product_id: string }>('product_variants', 'id, product_id', (q) => q.eq('is_active', true)),
    fetchAllKeyset<{ id: string; variant_id: string; store_id: string }>('prices', 'id, variant_id, store_id'),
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
  const prodWithOffers = new Set<string>();
  for (const v of activeVars) {
    if (!priceVarIds.has(v.id)) activeZeroOfferVars++;
    else prodWithOffers.add(v.product_id);
  }
  let activeZeroOfferProds = 0;
  for (const p of activeProds) {
    if (!prodWithOffers.has(p.id)) activeZeroOfferProds++;
  }

  console.log('\nGlobal SQL Invariants:', {
    activeProds: activeProds.length,
    activeVars: activeVars.length,
    totalPrices: allPrices.length,
    dupVarStoreCount,
    activeZeroOfferVars,
    activeZeroOfferProds,
  });
  assert.equal(dupVarStoreCount, 0, 'Duplicate (variant_id, store_id) rows detected');
  assert.equal(activeZeroOfferVars, 0, 'Active zero-offer variants detected');
  assert.equal(activeZeroOfferProds, 0, 'Active zero-offer products detected');

  // 4. Live Express API check confirming `product_search_summary` synced
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const r6s = await fetch(`${baseUrl}/api/v1/products?q=iphone+6s+plus&limit=10`);
    assert.equal(r6s.status, 200);
    const j6s: any = await r6s.json();
    const hits6s = (j6s.data || []).filter((x: any) => /iphone\s*6s\s*plus/i.test(x.name || ''));
    console.log(`\nAPI GET /api/v1/products?q=iphone+6s+plus -> matching hits=${hits6s.length}`);
    assert.equal(hits6s.length, 0, 'Search index still returns deleted Apple iPhone 6s Plus');

    const rQ3 = await fetch(`${baseUrl}/api/v1/products?q=soundpeats+q3+pro+anc&limit=10`);
    assert.equal(rQ3.status, 200);
    const jQ3: any = await rQ3.json();
    console.log(
      'API GET /api/v1/products?q=soundpeats+q3+pro+anc ->',
      (jQ3.data || []).slice(0, 3).map((x: any) => ({ name: x.name, in_stock: x.in_stock, stores: x.store_count }))
    );

    console.log('\nALL INCREMENT 10C AUDIT CHECKS PASSED.');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((err) => {
  console.error('[Audit 10C Failed]', err);
  process.exit(1);
});
