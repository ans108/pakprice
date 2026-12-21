/**
 * Increment 11B Live Verification Audit
 *
 * Checks:
 *  1. "redmi 17" — unified parent model (4GB/128GB + 8GB/256GB inside one page; 5G/17T/Note 17 separate)
 *  2. "316 ep" — unified Haier HRF-316EP refrigerator (EPB/EPC/EPG/EPR, EPBA, EPRA inside one page)
 *  3. "iphone 16" — phones rank above cases/covers/accessories, in-stock above OOS
 *  4. Typo "samsng a07" — surfaces Samsung Galaxy A07 via didYouMean / relaxedMatches
 *  5. Pakistani shorthand ("fridge", "hrf 316") + rich suggestions ("redmi 17")
 *  6. SQL invariants (0 dup (variant_id, store_id), 0 active zero-offer vars/prods) + DB MB / 500 MB
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { ProductService } from '../apps/api/src/services/productService';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

async function checkInvariants(supabase: any) {
  let dupVarStoreCount = 0;
  const seenVarStore = new Set<string>();
  let offset = 0;
  const PAGE = 1000;
  const activeVarIdsWithPrices = new Set<string>();
  while (true) {
    const { data, error } = await supabase
      .from('prices')
      .select('variant_id, store_id')
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    for (const r of data) {
      const k = `${r.variant_id}|${r.store_id}`;
      if (seenVarStore.has(k)) dupVarStoreCount++;
      seenVarStore.add(k);
      activeVarIdsWithPrices.add(r.variant_id);
    }
    if (data.length < PAGE) break;
    offset += PAGE;
  }

  let activeZeroOfferVars = 0;
  const prodIdsWithOffers = new Set<string>();
  const activeProdIds = new Set<string>();
  offset = 0;
  while (true) {
    const { data, error } = await supabase
      .from('product_variants')
      .select('id, product_id')
      .eq('is_active', true)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    for (const v of data) {
      if (activeVarIdsWithPrices.has(v.id)) prodIdsWithOffers.add(v.product_id);
      else activeZeroOfferVars++;
    }
    if (data.length < PAGE) break;
    offset += PAGE;
  }

  let activeZeroOfferProds = 0;
  offset = 0;
  while (true) {
    const { data, error } = await supabase
      .from('products')
      .select('id')
      .eq('is_active', true)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    for (const p of data) {
      activeProdIds.add(p.id);
      if (!prodIdsWithOffers.has(p.id)) activeZeroOfferProds++;
    }
    if (data.length < PAGE) break;
    offset += PAGE;
  }

  const { data: storageStats } = await supabase.rpc('get_db_storage_stats');
  return {
    totalActiveProducts: activeProdIds.size,
    totalPrices: seenVarStore.size,
    dupVarStoreCount,
    activeZeroOfferVars,
    activeZeroOfferProds,
    storageStats,
  };
}

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');

  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const service = new ProductService(supabase);

  console.log('=== Increment 11B Live Verification Audit ===\n');

  // 1. "redmi 17"
  const redmi = await service.listProducts({
    q: 'redmi 17',
    sort: 'relevance',
    pagination: { page: 1, limit: 10, offset: 0 },
  });
  console.log('--- Search: "redmi 17" (total=' + redmi.pagination.total + ') ---');
  for (const p of redmi.data.slice(0, 8)) {
    console.log(
      `  - ${p.name} | slug=${p.slug} | variants=${p.variant_count} | stores=${p.store_count} | price=${p.lowest_price}`
    );
  }
  const redmi17Base = redmi.data.find((p) => p.name.toLowerCase() === 'xiaomi redmi 17');
  if (redmi17Base) {
    const det = await service.getProductDetail(redmi17Base.slug);
    console.log(
      '  [Detail] Xiaomi Redmi 17 variants:',
      det?.data.variants.map((v: any) => ({ name: v.name, ram: v.ram_gb, storage: v.storage_gb, offers: v.prices?.length || 0 }))
    );
  }

  // 2. "316 ep"
  const haier = await service.listProducts({
    q: '316 ep',
    sort: 'relevance',
    pagination: { page: 1, limit: 10, offset: 0 },
  });
  console.log('\n--- Search: "316 ep" (total=' + haier.pagination.total + ') ---');
  for (const p of haier.data.slice(0, 6)) {
    console.log(
      `  - ${p.name} | slug=${p.slug} | variants=${p.variant_count} | stores=${p.store_count} | price=${p.lowest_price}`
    );
  }
  if (haier.data[0]) {
    const det = await service.getProductDetail(haier.data[0].slug);
    console.log(
      '  [Detail Top]',
      haier.data[0].name,
      'variants:',
      det?.data.variants.map((v: any) => ({ name: v.name, color: v.color, model: v.model_number, offers: v.prices?.length || 0 }))
    );
  }

  // 3. "iphone 16"
  const iphone = await service.listProducts({
    q: 'iphone 16',
    sort: 'relevance',
    pagination: { page: 1, limit: 10, offset: 0 },
  });
  console.log('\n--- Search: "iphone 16" (total=' + iphone.pagination.total + ') ---');
  for (const p of iphone.data.slice(0, 8)) {
    console.log(
      `  - ${p.name} | cat=${p.category?.slug} | stores=${p.store_count} | variants=${p.variant_count} | price=${p.lowest_price}`
    );
  }

  // 4. Typo "samsng a07"
  const typo = await service.listProducts({
    q: 'samsng a07',
    sort: 'relevance',
    pagination: { page: 1, limit: 6, offset: 0 },
  });
  console.log('\n--- Search Typo: "samsng a07" ---');
  console.log('  total:', typo.pagination.total, '| didYouMean:', typo.didYouMean ?? null);
  console.log(
    '  topMatches:',
    typo.data.slice(0, 4).map((p) => p.name)
  );
  console.log(
    '  relaxedMatches:',
    (typo.relaxedMatches || []).map((p) => p.name)
  );

  // 5. Pakistani shorthand ("hrf 316", "fridge") & rich suggest ("redmi 17")
  const shorthandHrf = await service.listProducts({
    q: 'hrf 316',
    sort: 'relevance',
    pagination: { page: 1, limit: 5, offset: 0 },
  });
  console.log('\n--- Shorthand: "hrf 316" (total=' + shorthandHrf.pagination.total + ') ---');
  for (const p of shorthandHrf.data.slice(0, 5)) console.log(`  - ${p.name} | vars=${p.variant_count}`);

  const rich = await service.getRichSearchSuggestions('redmi 17', 6);
  console.log('\n--- Rich Suggest: "redmi 17" ---');
  console.log('  products:', rich.products.map((p) => ({ name: p.name, minPrice: p.minPrice, storeCount: p.storeCount, inStock: p.inStock })));
  console.log('  brands:', rich.brands, '| categories:', rich.categories);

  // 6. Redirect table & backup status
  const { error: redirErr } = await supabase.from('product_slug_redirects').select('old_slug').limit(1);
  const backupPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/slug-redirects-11b.json');
  const backupCount = fs.existsSync(backupPath) ? JSON.parse(fs.readFileSync(backupPath, 'utf8')).length : 0;
  console.log('\n--- Migration 016 Status ---');
  console.log('  product_slug_redirects table deployed:', !redirErr, '| JSON backup redirects:', backupCount);

  // 7. SQL Invariants & Storage
  const invariants = await checkInvariants(supabase);
  console.log('\n--- SQL Invariants & Storage ---');
  console.log(JSON.stringify(invariants, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Audit 11B Failed]', err);
    process.exit(1);
  });
