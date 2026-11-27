/**
 * Increment 8B — Phase 1: Transition Database to the 5 Core Stores
 *
 * Core Stores (sort_order 1..5):
 *   1. priceoye
 *   2. telemart
 *   3. shophive
 *   4. naheed
 *   5. al-fatah
 *
 * Actions:
 *   1. Set is_active = false, sort_order = 99 on all non-core stores
 *      (daraz, mega-pk, paklap, ishopping, metro, carrefour, homeshopping, etc.)
 *   2. Re-index sequential sort_order (1..5) and is_active = true for the 5 core stores.
 *   3. Delete prices, price_history, store_product_identifiers, bank_offers, coupons
 *      referencing retired store IDs.
 *   4. Deactivate (is_active = false) any product_variants and products that now have 0 active offers.
 *   5. Ensure active bank_offers & coupons exist for all 5 core stores.
 */

import dotenv from 'dotenv';
import path from 'path';
import { createClient } from '@supabase/supabase-js';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

if (!supabaseUrl || !supabaseKey) {
  console.error('ERROR: Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const CORE_5_SLUGS = ['priceoye', 'telemart', 'shophive', 'naheed', 'al-fatah'] as const;

async function fetchAllIds(table: string, selectCols = 'id', eqCol?: string, eqVal?: any): Promise<any[]> {
  const rows: any[] = [];
  const PAGE = 1000;
  let offset = 0;
  while (true) {
    let q = supabase.from(table).select(selectCols).range(offset, offset + PAGE - 1);
    if (eqCol !== undefined) {
      q = q.eq(eqCol, eqVal);
    }
    const { data, error } = await q;
    if (error) throw new Error(`Failed querying ${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return rows;
}

async function batchUpdateInactive(table: string, ids: string[]): Promise<void> {
  const BATCH = 200;
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const { error } = await supabase
      .from(table)
      .update({ is_active: false })
      .in('id', chunk);
    if (error) {
      throw new Error(`Failed deactivating batch in ${table}: ${error.message}`);
    }
  }
}

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8B — PHASE 1: TRANSITION TO 5 CORE STORES');
  console.log('=================================================================\n');

  // 1. Load all stores from DB
  const { data: allStores, error: storeErr } = await supabase
    .from('stores')
    .select('id, name, slug, is_active, sort_order');

  if (storeErr || !allStores) {
    throw new Error(`Failed loading stores: ${storeErr?.message}`);
  }

  const coreSet = new Set<string>(CORE_5_SLUGS);
  const retiredStores = allStores.filter((s) => !coreSet.has(s.slug));
  const retiredIds = retiredStores.map((s) => s.id);

  console.log(`Core 5 stores   : ${CORE_5_SLUGS.join(', ')}`);
  console.log(`Retired stores  : ${retiredStores.map((s) => s.slug).join(', ')}\n`);

  // 2. Clean up data belonging to retired stores FIRST, then deactivate stores
  for (const rs of retiredStores) {
    const tablesToDeleteFrom = [
      'prices',
      'price_history',
      'store_product_identifiers',
      'bank_offers',
      'coupons',
    ] as const;

    const counts: Record<string, number> = {};
    for (const tbl of tablesToDeleteFrom) {
      const { count } = await supabase
        .from(tbl)
        .select('*', { count: 'exact', head: true })
        .eq('store_id', rs.id);

      counts[tbl] = count || 0;
      if (count && count > 0) {
        const { error: delErr } = await supabase.from(tbl).delete().eq('store_id', rs.id);
        if (delErr) {
          throw new Error(`Failed deleting ${tbl} for ${rs.slug}: ${delErr.message}`);
        }
      }
    }

    const { error: updErr } = await supabase
      .from('stores')
      .update({ is_active: false, sort_order: 99 })
      .eq('id', rs.id);

    if (updErr) {
      throw new Error(`Failed deactivating store ${rs.slug}: ${updErr.message}`);
    }

    console.log(
      `[RETIRED] ${rs.slug.padEnd(14)} -> is_active=false | deleted: prices=${counts.prices}, history=${counts.price_history}, ids=${counts.store_product_identifiers}, bank_offers=${counts.bank_offers}, coupons=${counts.coupons}`
    );
  }

  // 3. Re-index sort_order 1..5 and is_active = true on the 5 core stores
  console.log('\nRe-indexing 5 Core Stores:');
  const coreStoreMap = new Map<string, string>();
  for (let i = 0; i < CORE_5_SLUGS.length; i++) {
    const slug = CORE_5_SLUGS[i];
    const sortOrder = i + 1;
    const { data: updated, error: coreErr } = await supabase
      .from('stores')
      .update({ is_active: true, sort_order: sortOrder })
      .eq('slug', slug)
      .select('id, name, slug, sort_order')
      .single();

    if (coreErr || !updated) {
      throw new Error(`Core store "${slug}" missing or update failed: ${coreErr?.message}`);
    }
    coreStoreMap.set(slug, updated.id);
    console.log(`  [${sortOrder}] ${updated.name} (${updated.slug}) -> active`);
  }

  // 4. Clean up orphaned variants and products with 0 remaining prices
  console.log('\nChecking for orphaned variants & products (0 remaining active offers)...');
  const allPrices = await fetchAllIds('prices', 'id, variant_id');
  const activeVariantIdsWithPrice = new Set<string>(allPrices.map((p) => p.variant_id));

  const allActiveVariants = await fetchAllIds('product_variants', 'id, product_id, is_active', 'is_active', true);
  const orphanVariantIds = allActiveVariants
    .filter((v) => !activeVariantIdsWithPrice.has(v.id))
    .map((v) => v.id);

  if (orphanVariantIds.length > 0) {
    await batchUpdateInactive('product_variants', orphanVariantIds);
  }
  console.log(`  Deactivated ${orphanVariantIds.length} orphaned product_variants with 0 offers.`);

  // Reload remaining active variants to determine active products
  const remainingActiveVariants = await fetchAllIds('product_variants', 'id, product_id', 'is_active', true);
  const productsWithActiveVariants = new Set<string>(
    remainingActiveVariants
      .filter((v) => activeVariantIdsWithPrice.has(v.id))
      .map((v) => v.product_id)
  );

  const allActiveProducts = await fetchAllIds('products', 'id, is_active', 'is_active', true);
  const orphanProductIds = allActiveProducts
    .filter((p) => !productsWithActiveVariants.has(p.id))
    .map((p) => p.id);

  if (orphanProductIds.length > 0) {
    await batchUpdateInactive('products', orphanProductIds);
  }
  console.log(`  Deactivated ${orphanProductIds.length} orphaned products with 0 active offers.`);

  // 5. Ensure bank_offers & coupons exist for all 5 core stores
  console.log('\nVerifying Bank Offers & Coupons across the 5 Core Stores:');
  const VALID_FROM = '2026-01-01T00:00:00.000Z';
  const VALID_UNTIL = '2028-12-31T23:59:59.000Z';

  const defaultBankOffers: Record<string, Array<{ bank_name: string; card_type: string; discount_percent: number | null; cashback_percent: number | null; description: string }>> = {
    priceoye: [
      { bank_name: 'HBL', card_type: 'Credit Card', discount_percent: 10, cashback_percent: null, description: '10% instant discount (up to Rs. 4,000) on HBL Credit Cards for smartphones, tablets, and smartwatches.' },
    ],
    telemart: [
      { bank_name: 'Standard Chartered', card_type: 'Credit Card', discount_percent: 15, cashback_percent: null, description: '15% instant savings (up to Rs. 7,500) on SCB Titanium & Platinum cards on laptops, gaming gear, and wearables.' },
    ],
    shophive: [
      { bank_name: 'Bank Alfalah', card_type: 'Credit Card', discount_percent: 10, cashback_percent: null, description: '10% discount (up to Rs. 5,000) on Alfa credit cards on branded audio, earbuds, and tablets.' },
    ],
    naheed: [
      { bank_name: 'HBL', card_type: 'All Cards', discount_percent: 15, cashback_percent: null, description: '15% savings every Wednesday with HBL Credit & Debit cards on personal care and electronics.' },
    ],
    'al-fatah': [
      { bank_name: 'UBL', card_type: 'Credit Card', discount_percent: 10, cashback_percent: null, description: '10% discount (up to Rs. 3,000) with UBL credit cards on home appliances and tech gadgets.' },
    ],
  };

  const defaultCoupons: Record<string, Array<{ code: string; discount_type: 'fixed' | 'percent'; discount_value: number; min_order: number; description: string }>> = {
    priceoye: [
      { code: 'PO500', discount_type: 'fixed', discount_value: 500, min_order: 10000, description: 'Flat Rs. 500 off on orders above Rs. 10,000 on PriceOye.' },
    ],
    telemart: [
      { code: 'TMDEAL1000', discount_type: 'fixed', discount_value: 1000, min_order: 25000, description: 'Flat Rs. 1,000 discount on smart gadgets and appliances over Rs. 25,000.' },
    ],
    shophive: [
      { code: 'SHOPSAVE', discount_type: 'fixed', discount_value: 750, min_order: 12000, description: 'Rs. 750 off storewide electronics on minimum cart value of Rs. 12,000.' },
    ],
    naheed: [
      { code: 'NAHEED10', discount_type: 'percent', discount_value: 10, min_order: 5000, description: '10% off (up to Rs. 1,500) on electronic accessories and household gear.' },
    ],
    'al-fatah': [
      { code: 'ONLINE1000', discount_type: 'fixed', discount_value: 1000, min_order: 20000, description: 'Flat Rs. 1,000 off web orders over Rs. 20,000 across appliances & personal care.' },
    ],
  };

  for (const slug of CORE_5_SLUGS) {
    const storeId = coreStoreMap.get(slug)!;
    const { count: boCount } = await supabase
      .from('bank_offers')
      .select('*', { count: 'exact', head: true })
      .eq('store_id', storeId)
      .eq('is_active', true);

    if ((boCount || 0) === 0 && defaultBankOffers[slug]) {
      await supabase.from('bank_offers').insert(
        defaultBankOffers[slug].map((bo) => ({
          store_id: storeId,
          ...bo,
          valid_from: VALID_FROM,
          valid_until: VALID_UNTIL,
          is_active: true,
        }))
      );
    }

    const { count: cCount } = await supabase
      .from('coupons')
      .select('*', { count: 'exact', head: true })
      .eq('store_id', storeId)
      .eq('is_active', true);

    if ((cCount || 0) === 0 && defaultCoupons[slug]) {
      await supabase.from('coupons').insert(
        defaultCoupons[slug].map((cp) => ({
          store_id: storeId,
          ...cp,
          valid_from: VALID_FROM,
          valid_until: VALID_UNTIL,
          is_active: true,
        }))
      );
    }

    const { count: finalBo } = await supabase.from('bank_offers').select('*', { count: 'exact', head: true }).eq('store_id', storeId).eq('is_active', true);
    const { count: finalCp } = await supabase.from('coupons').select('*', { count: 'exact', head: true }).eq('store_id', storeId).eq('is_active', true);
    const { count: offerCnt } = await supabase.from('prices').select('*', { count: 'exact', head: true }).eq('store_id', storeId);
    console.log(`  ${slug.padEnd(10)} | offers=${String(offerCnt || 0).padStart(4)} | bank_offers=${finalBo || 0} | coupons=${finalCp || 0}`);
  }

  // 6. Final Phase 1 Baseline Summary
  const { count: activeProds } = await supabase.from('products').select('*', { count: 'exact', head: true }).eq('is_active', true);
  const { count: activeVars } = await supabase.from('product_variants').select('*', { count: 'exact', head: true }).eq('is_active', true);
  const { count: totalPrices } = await supabase.from('prices').select('*', { count: 'exact', head: true });
  const { count: activeStoresCnt } = await supabase.from('stores').select('*', { count: 'exact', head: true }).eq('is_active', true);

  console.log('\n-----------------------------------------------------------------');
  console.log(`Active Stores   : ${activeStoresCnt} (Expected: 5)`);
  console.log(`Active Products : ${activeProds}`);
  console.log(`Active Variants : ${activeVars}`);
  console.log(`Total Offers    : ${totalPrices}`);
  console.log('-----------------------------------------------------------------\n');
}

run().catch((err) => {
  console.error('FATAL ERROR:', err);
  process.exit(1);
});
