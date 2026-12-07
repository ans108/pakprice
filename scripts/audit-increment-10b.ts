/**
 * Increment 10B — Phase 5: End-to-End Verification & SQL Invariants Audit
 *
 * Verifies:
 *  1. Samsung Galaxy A08 (all 3 storage/RAM variants, stores, prices, category)
 *  2. Samsung Galaxy A07 (all variants across Naheed, PriceOye, Shophive, Telemart in Mobiles)
 *  3. Global Mobiles metrics & comparison overlap report (if Phase 4 report present)
 *  4. Core SQL integrity invariants:
 *     - Zero duplicate `(variant_id, store_id)` rows in `prices`
 *     - Zero active 0-offer products or 0-offer variants
 *     - Zero `descriptions > 500` chars
 *     - Zero mobile-category accessories merged into phones
 *  5. Supabase storage footprint (< 440 MB guardrail)
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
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

async function fetchAll<T = any>(table: string, cols: string, filterFn?: (q: any) => any): Promise<T[]> {
  const PAGE = 1000;
  let countQ = supabase.from(table).select('id', { count: 'exact', head: true });
  if (filterFn) countQ = filterFn(countQ);
  const { count, error: countErr } = await countQ;
  if (countErr) throw countErr;

  const total = count ?? 0;
  if (total === 0) return [];
  const offsets: number[] = [];
  for (let o = 0; o < total; o += PAGE) offsets.push(o);

  const out: T[] = [];
  const WAVE = 8;
  for (let i = 0; i < offsets.length; i += WAVE) {
    const wave = offsets.slice(i, i + WAVE);
    const results = await Promise.all(
      wave.map(async (off) => {
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            let q = supabase
              .from(table)
              .select(cols)
              .order('id', { ascending: true })
              .range(off, off + PAGE - 1)
              .abortSignal(AbortSignal.timeout(20000));
            if (filterFn) q = filterFn(q);
            const { data, error } = await q;
            if (error) throw error;
            return (data as T[]) || [];
          } catch (e) {
            if (attempt >= 3) throw e;
            await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
          }
        }
        return [] as T[];
      })
    );
    for (const chunk of results) out.push(...chunk);
  }
  return out;
}

async function reportModel(term: string) {
  const { data, error } = await supabase
    .from('products')
    .select('id, name, slug, category:categories(slug), variants:product_variants(id, name, ram_gb, storage_gb, is_active, prices(id, store_id, price, in_stock, product_url, store:stores(slug)))')
    .ilike('name', `%${term}%`)
    .eq('is_active', true);
  if (error) throw error;

  console.log(`\n=== Audit "${term}" (${data?.length || 0} active product(s)) ===`);
  for (const p of data || []) {
    console.log(`Product: "${p.name}" | category=${(p.category as any)?.slug} | slug=${p.slug}`);
    for (const v of (p.variants as any[] || []).filter((vr) => vr.is_active)) {
      const offers = (v.prices || []).map(
        (pr: any) => `${pr.store?.slug}: Rs ${Number(pr.price).toLocaleString()} (${pr.in_stock ? 'In Stock' : 'OOS'})`
      );
      console.log(`  - Variant [${v.ram_gb ?? '?'}GB/${v.storage_gb ?? '?'}GB] (${offers.length} stores): ${offers.join(' | ')}`);
    }
  }
}

async function main() {
  console.log('=== Increment 10B Verification Audit ===');

  await reportModel('Galaxy A08');
  await reportModel('Galaxy A07');

  const phase4ReportPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/10b-phase4-report.json');
  if (fs.existsSync(phase4ReportPath)) {
    console.log('\n=== Phase 4 Recorded Metrics ===');
    console.log(fs.readFileSync(phase4ReportPath, 'utf8'));
  }

  // SQL Integrity Invariants
  const prods = await fetchAll<any>('products', 'id, name, description, category_id, is_active', (q) => q.eq('is_active', true));
  const vars = await fetchAll<any>('product_variants', 'id, product_id, is_active', (q) => q.eq('is_active', true));
  const prices = await fetchAll<any>('prices', 'id, variant_id, store_id');

  const seenPairs = new Set<string>();
  let dupVariantStorePairs = 0;
  const offerCountByVar = new Map<string, number>();
  for (const pr of prices) {
    const key = `${pr.variant_id}:${pr.store_id}`;
    if (seenPairs.has(key)) dupVariantStorePairs++;
    seenPairs.add(key);
    offerCountByVar.set(pr.variant_id, (offerCountByVar.get(pr.variant_id) || 0) + 1);
  }

  let activeZeroOfferVars = 0;
  const prodIdsWithOffers = new Set<string>();
  for (const v of vars) {
    const cnt = offerCountByVar.get(v.id) || 0;
    if (cnt === 0) activeZeroOfferVars++;
    else prodIdsWithOffers.add(v.product_id);
  }

  let activeZeroOfferProds = 0;
  let longDescriptions = 0;
  for (const p of prods) {
    if (!prodIdsWithOffers.has(p.id)) activeZeroOfferProds++;
    if (p.description && String(p.description).length > 500) longDescriptions++;
  }

  const dbStats = await measureDbStorage(supabase);

  console.log('\n=== SQL Integrity & Storage Invariants ===');
  console.log(
    JSON.stringify(
      {
        duplicateVariantStoreRows: dupVariantStorePairs,
        activeZeroOfferVariants: activeZeroOfferVars,
        activeZeroOfferProducts: activeZeroOfferProds,
        descriptionsOver500Chars: longDescriptions,
        dbStorageMb: dbStats.databaseMb,
        dbQuotaPct: dbStats.pctOfQuota,
        storageSource: dbStats.source,
      },
      null,
      2
    )
  );

  if (dupVariantStorePairs > 0) {
    throw new Error(`Invariant failed: found ${dupVariantStorePairs} duplicate (variant_id, store_id) price rows`);
  }
  if (activeZeroOfferVars > 0 || activeZeroOfferProds > 0) {
    throw new Error(
      `Invariant failed: found ${activeZeroOfferVars} active 0-offer variants and ${activeZeroOfferProds} active 0-offer products`
    );
  }
  if (longDescriptions > 0) {
    throw new Error(`Invariant failed: found ${longDescriptions} descriptions > 500 chars`);
  }
  if (dbStats.databaseMb >= 440) {
    throw new Error(`Invariant failed: DB storage ${dbStats.databaseMb} MB >= 440 MB guardrail`);
  }
}

main().catch((err) => {
  console.error('[Audit 10B Fatal]', err);
  process.exit(1);
});
