/**
 * Safe TV Parent-Series & Screen-Size Variant Consolidation Script.
 *
 * Defaults strictly to --dry-run (zero DB writes!). Pass --apply ONLY after reviewing
 * the dry-run report.
 *
 * Rules:
 *   - Groups active TV products by deterministic (brand, subBrand?, seriesCode) using parseTvIdentity()
 *   - Creates/selects one child product_variant per exact screenSizeInches (32", 40", 43", 50"...)
 *   - HARD GUARDRAIL: Never merges different screen sizes into the same variant.
 *   - Sizeless / ambiguous / accessory listings stay completely untouched in their own safe buckets.
 *   - When --apply is run: safely migrates prices, price_history, price_alerts,
 *     store_product_identifiers, and favorites, resolves duplicate (variant_id, store_id)
 *     rows cleanly (keeping fresher/in-stock/lower price), logs 301 slug redirects,
 *     deactivates emptied legacy products, and refreshes product_search_summary().
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/consolidate-tv-variants.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/consolidate-tv-variants.ts --apply
 */

import dotenv from 'dotenv';
import path from 'path';
import {
  normalizeProductName,
  parseTvIdentity,
  type TvIdentity,
} from '@pakprice/shared';
import { createBulkSupabaseClient, finalizeBulkRun } from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

interface PriceOffer {
  id: string;
  variant_id: string;
  store_id: string;
  store_slug: string;
  price: number;
  in_stock: boolean;
  product_url: string | null;
  last_scraped_at: string | null;
}

interface VariantRow {
  id: string;
  product_id: string;
  name: string;
  model_number: string | null;
  prices: PriceOffer[];
}

interface TvProductRow {
  id: string;
  name: string;
  slug: string;
  brand_id: string | null;
  brand_name: string | null;
  category_id: string;
  image_url: string | null;
  variants: VariantRow[];
  tvId: TvIdentity;
  totalOffers: number;
}

interface ConsolidationBucket {
  parentGroupKey: string;
  parentTitle: string;
  canonicalProduct: TvProductRow;
  sourceProducts: TvProductRow[];
  bySize: Map<
    number,
    {
      screenSizeInches: number;
      variantLabel: string;
      canonicalModelCode: string;
      offers: Array<{ offer: PriceOffer; sourceProductName: string; sourceProductSlug: string }>;
      duplicateStoreConflicts: number;
    }
  >;
}

function scoreCanonicalOffer(a: PriceOffer, b: PriceOffer): PriceOffer {
  // Prefer in-stock, then fresher last_scraped_at, then lower valid price
  if (a.in_stock !== b.in_stock) return a.in_stock ? a : b;
  const tA = a.last_scraped_at ? new Date(a.last_scraped_at).getTime() : 0;
  const tB = b.last_scraped_at ? new Date(b.last_scraped_at).getTime() : 0;
  if (tA !== tB) return tA > tB ? a : b;
  return a.price <= b.price ? a : b;
}

async function loadActiveTvProducts(supabase: any): Promise<TvProductRow[]> {
  const { data: cat, error: catErr } = await supabase
    .from('categories')
    .select('id, slug')
    .eq('slug', 'tvs')
    .single();
  if (catErr || !cat?.id) {
    throw new Error(`Failed loading TVs category: ${catErr?.message || 'not found'}`);
  }

  const results: TvProductRow[] = [];
  let lastId: string | null = null;
  const PAGE = 200;

  while (true) {
    let q = supabase
      .from('products')
      .select(
        'id, name, slug, brand_id, category_id, image_url, brands(name), product_variants(id, product_id, name, model_number, is_active, prices(id, variant_id, store_id, price, in_stock, product_url, last_scraped_at, stores(slug)))'
      )
      .eq('category_id', cat.id)
      .eq('is_active', true)
      .order('id', { ascending: true })
      .limit(PAGE);
    if (lastId) q = q.gt('id', lastId);

    const { data, error } = await q;
    if (error) throw new Error(`Failed loading TV products: ${error.message}`);
    if (!data || data.length === 0) break;
    lastId = data[data.length - 1].id;

    for (const p of data as any[]) {
      const brandName = Array.isArray(p.brands) ? p.brands[0]?.name || null : p.brands?.name || null;
      const variants: VariantRow[] = (p.product_variants || [])
        .filter((v: any) => v.is_active !== false)
        .map((v: any) => ({
          id: v.id,
          product_id: v.product_id,
          name: v.name || 'Default',
          model_number: v.model_number || null,
          prices: (v.prices || []).map((pr: any) => ({
            id: pr.id,
            variant_id: pr.variant_id,
            store_id: pr.store_id,
            store_slug: Array.isArray(pr.stores) ? pr.stores[0]?.slug || '' : pr.stores?.slug || '',
            price: Number(pr.price),
            in_stock: Boolean(pr.in_stock),
            product_url: pr.product_url || null,
            last_scraped_at: pr.last_scraped_at || null,
          })),
        }));

      const allOfferUrls = variants.flatMap((v) => v.prices).map((pr) => pr.product_url).filter((u): u is string => Boolean(u));
      const tvId = parseTvIdentity(p.name, brandName, allOfferUrls[0] || null);
      // Safety guard: skip products where an offer URL explicitly encodes a different TV size or series than the title
      // (e.g., a 75" URL or QN85F URL mis-attached to a 43" or QN70F product title).
      const hasUrlConflict = allOfferUrls.some((u) => {
        const uId = parseTvIdentity('', brandName, u);
        if (tvId.screenSizeInches !== null && uId.screenSizeInches !== null && tvId.screenSizeInches !== uId.screenSizeInches) {
          return true;
        }
        if (tvId.seriesCode !== null && uId.seriesCode !== null && tvId.seriesCode !== uId.seriesCode) {
          return true;
        }
        return false;
      });
      if (hasUrlConflict) {
        console.warn(`  [SKIP URL MISMATCH] "${p.name}" (${p.slug}) — offer URL encodes conflicting size/series`);
        continue;
      }
      const totalOffers = variants.reduce((acc, v) => acc + v.prices.length, 0);

      results.push({
        id: p.id,
        name: p.name,
        slug: p.slug,
        brand_id: p.brand_id,
        brand_name: brandName,
        category_id: p.category_id,
        image_url: p.image_url || null,
        variants,
        tvId,
        totalOffers,
      });
    }

    if (data.length < PAGE) break;
  }

  return results;
}

function buildPlan(tvProducts: TvProductRow[]) {
  const byParentKey = new Map<string, TvProductRow[]>();
  const skippedAccessories: TvProductRow[] = [];
  const skippedSizeless: TvProductRow[] = [];
  const skippedNoSeries: TvProductRow[] = [];

  for (const prod of tvProducts) {
    if (prod.tvId.isAccessory) {
      skippedAccessories.push(prod);
      continue;
    }
    if (!prod.tvId.parentGroupKey || !prod.tvId.seriesCode) {
      skippedNoSeries.push(prod);
      continue;
    }
    if (prod.tvId.screenSizeInches === null) {
      skippedSizeless.push(prod);
      continue;
    }

    const list = byParentKey.get(prod.tvId.parentGroupKey);
    if (list) list.push(prod);
    else byParentKey.set(prod.tvId.parentGroupKey, [prod]);
  }

  const actionableBuckets: ConsolidationBucket[] = [];
  let productsMergedAway = 0;
  let totalDuplicateStoreConflicts = 0;

  for (const [parentGroupKey, group] of byParentKey.entries()) {
    // Only act on series that have >= 2 product rows to consolidate
    if (group.length < 2) continue;

    // Pick canonical parent product: prefer most offers, tie-break with image_url, then shortest slug
    const sorted = [...group].sort((a, b) => {
      if (b.totalOffers !== a.totalOffers) return b.totalOffers - a.totalOffers;
      if (Boolean(b.image_url) !== Boolean(a.image_url)) return b.image_url ? 1 : -1;
      return a.slug.length - b.slug.length;
    });
    const canonicalProduct = sorted[0];
    const parentTitle =
      group.find((p) => p.tvId.panelType && p.tvId.panelType !== 'LED')?.tvId.parentTitle ||
      group.find((p) => p.tvId.panelType)?.tvId.parentTitle ||
      canonicalProduct.tvId.parentTitle ||
      canonicalProduct.name;

    const bySize = new Map<
      number,
      {
        screenSizeInches: number;
        variantLabel: string;
        canonicalModelCode: string;
        offers: Array<{ offer: PriceOffer; sourceProductName: string; sourceProductSlug: string }>;
        duplicateStoreConflicts: number;
      }
    >();

    for (const prod of group) {
      const size = prod.tvId.screenSizeInches!;
      const existingBucket = bySize.get(size) || {
        screenSizeInches: size,
        variantLabel: `${size}"`,
        canonicalModelCode: `${size}${prod.tvId.seriesCode}`,
        offers: [],
        duplicateStoreConflicts: 0,
      };
      for (const v of prod.variants) {
        for (const offer of v.prices) {
          existingBucket.offers.push({
            offer,
            sourceProductName: prod.name,
            sourceProductSlug: prod.slug,
          });
        }
      }
      bySize.set(size, existingBucket);
    }

    // Count duplicate (store_id) collisions inside each exact size bucket
    for (const sb of bySize.values()) {
      const byStore = new Map<string, number>();
      for (const item of sb.offers) {
        const key = item.offer.store_id;
        byStore.set(key, (byStore.get(key) || 0) + 1);
      }
      for (const count of byStore.values()) {
        if (count > 1) {
          sb.duplicateStoreConflicts += count - 1;
          totalDuplicateStoreConflicts += count - 1;
        }
      }
    }

    productsMergedAway += group.length - 1;
    actionableBuckets.push({
      parentGroupKey,
      parentTitle,
      canonicalProduct,
      sourceProducts: group,
      bySize,
    });
  }

  actionableBuckets.sort((a, b) => b.sourceProducts.length - a.sourceProducts.length);

  return {
    totalBefore: tvProducts.length,
    totalAfter: tvProducts.length - productsMergedAway,
    productsMergedAway,
    seriesConsolidated: actionableBuckets.length,
    totalDuplicateStoreConflicts,
    skippedAccessories,
    skippedSizeless,
    skippedNoSeries,
    actionableBuckets,
  };
}

function printSeriesDetail(bucket: ConsolidationBucket | undefined, label: string) {
  console.log(`\n--- Detailed Plan: ${label} ---`);
  if (!bucket) {
    console.log(`  (No multi-product consolidation bucket found for ${label})`);
    return;
  }
  console.log(
    `  ParentKey: ${bucket.parentGroupKey} -> "${bucket.parentTitle}" (canonical slug: ${bucket.canonicalProduct.slug})`
  );
  console.log(`  Source products merged: ${bucket.sourceProducts.length}`);
  const sizes = Array.from(bucket.bySize.keys()).sort((a, b) => a - b);
  for (const size of sizes) {
    const sb = bucket.bySize.get(size)!;
    console.log(
      `  [Size ${sb.variantLabel}] model=${sb.canonicalModelCode} | offers=${sb.offers.length} | dupStoreConflicts=${sb.duplicateStoreConflicts}`
    );
    for (const item of sb.offers) {
      console.log(
        `    - [${item.offer.store_slug}] Rs. ${item.offer.price.toLocaleString('en-PK')} (${item.offer.in_stock ? 'In Stock' : 'OOS'}) <- "${item.sourceProductName}"`
      );
    }
  }
}

async function applyConsolidationPlan(supabase: any, buckets: ConsolidationBucket[]) {
  console.log(`\n[APPLY] Executing consolidation for ${buckets.length} TV series buckets...`);
  let movedPrices = 0;
  let dedupedPrices = 0;
  let deactivatedProducts = 0;
  let redirectsInserted = 0;

  for (const bucket of buckets) {
    const parentId = bucket.canonicalProduct.id;
    const nowIso = new Date().toISOString();

    await supabase
      .from('products')
      .update({
        name: bucket.parentTitle,
        normalized_name: normalizeProductName(bucket.parentTitle),
        updated_at: nowIso,
      })
      .eq('id', parentId);

    const sizes = Array.from(bucket.bySize.keys()).sort((a, b) => a - b);
    for (const size of sizes) {
      const sb = bucket.bySize.get(size)!;

      // Ensure target size variant exists on canonical parent product
      let targetVariantId: string | null = null;
      const { data: existingVars } = await supabase
        .from('product_variants')
        .select('id, name, model_number')
        .eq('product_id', parentId);

      const matchedVar = (existingVars || []).find(
        (v: any) =>
          v.model_number === sb.canonicalModelCode ||
          String(v.name || '').trim() === sb.variantLabel
      );

      if (matchedVar) {
        targetVariantId = matchedVar.id;
        await supabase
          .from('product_variants')
          .update({
            name: sb.variantLabel,
            model_number: sb.canonicalModelCode,
            normalized_name: `${size}-inch`,
            is_active: true,
            updated_at: nowIso,
          })
          .eq('id', targetVariantId);
      } else {
        const { data: created, error: cErr } = await supabase
          .from('product_variants')
          .insert({
            product_id: parentId,
            name: sb.variantLabel,
            model_number: sb.canonicalModelCode,
            normalized_name: `${size}-inch`,
            is_active: true,
          })
          .select('id')
          .single();
        if (cErr || !created?.id) {
          console.error(`  [ERROR] Failed creating ${sb.variantLabel} variant on ${parentId}:`, cErr?.message);
          continue;
        }
        targetVariantId = created.id;
      }

      // Deduplicate offers per store_id inside this size bucket
      const winnerByStore = new Map<string, PriceOffer>();
      const losers: PriceOffer[] = [];
      for (const item of sb.offers) {
        const cur = winnerByStore.get(item.offer.store_id);
        if (!cur) {
          winnerByStore.set(item.offer.store_id, item.offer);
        } else {
          const winner = scoreCanonicalOffer(cur, item.offer);
          const loser = winner.id === cur.id ? item.offer : cur;
          winnerByStore.set(item.offer.store_id, winner);
          losers.push(loser);
        }
      }

      const affectedOldVariantIds = new Set<string>(
        sb.offers.map((i) => i.offer.variant_id).filter((vid) => vid !== targetVariantId)
      );

      // Re-point history/alerts/identifiers/favorites from old variants to targetVariantId
      for (const oldVarId of affectedOldVariantIds) {
        await supabase.from('price_history').update({ variant_id: targetVariantId }).eq('variant_id', oldVarId);
        await supabase.from('price_alerts').update({ variant_id: targetVariantId }).eq('variant_id', oldVarId);

        const { data: favs } = await supabase.from('favorites').select('id, user_id').eq('variant_id', oldVarId);
        for (const f of favs || []) {
          const { error: fErr } = await supabase.from('favorites').update({ variant_id: targetVariantId }).eq('id', f.id);
          if (fErr) await supabase.from('favorites').delete().eq('id', f.id);
        }

        const { data: idents } = await supabase
          .from('store_product_identifiers')
          .select('id, store_id, identifier_type')
          .eq('variant_id', oldVarId);
        for (const ident of idents || []) {
          const { error: iErr } = await supabase
            .from('store_product_identifiers')
            .update({ variant_id: targetVariantId })
            .eq('id', ident.id);
          if (iErr) await supabase.from('store_product_identifiers').delete().eq('id', ident.id);
        }
      }

      // Delete duplicate loser price rows before moving winners onto targetVariantId
      for (const loser of losers) {
        await supabase.from('prices').delete().eq('id', loser.id);
        dedupedPrices++;
      }

      // Move winning price rows to targetVariantId
      for (const winner of winnerByStore.values()) {
        if (winner.variant_id !== targetVariantId) {
          const { error: mErr } = await supabase
            .from('prices')
            .update({ variant_id: targetVariantId, updated_at: nowIso })
            .eq('id', winner.id);
          if (!mErr) movedPrices++;
        }
      }

      // Deactivate emptied old variants
      for (const oldVarId of affectedOldVariantIds) {
        const { count } = await supabase
          .from('prices')
          .select('id', { count: 'exact', head: true })
          .eq('variant_id', oldVarId);
        if (!count || count === 0) {
          await supabase.from('product_variants').update({ is_active: false, updated_at: nowIso }).eq('id', oldVarId);
        }
      }
    }

    // Deactivate merged source products + add 301 slug redirects
    for (const src of bucket.sourceProducts) {
      if (src.id === parentId) continue;
      const { error: rErr } = await supabase
        .from('product_slug_redirects')
        .upsert({ old_slug: src.slug, canonical_slug: bucket.canonicalProduct.slug }, { onConflict: 'old_slug' });
      if (rErr) {
        console.warn(`  [WARN] Redirect upsert failed (${src.slug} -> ${bucket.canonicalProduct.slug}): ${rErr.message}`);
      } else {
        redirectsInserted++;
      }

      await supabase
        .from('products')
        .update({ is_active: false, updated_at: nowIso })
        .eq('id', src.id);
      deactivatedProducts++;
    }
  }

  console.log(
    '[APPLY DONE]',
    JSON.stringify({ movedPrices, dedupedPrices, deactivatedProducts, redirectsInserted })
  );
  await finalizeBulkRun(supabase, 'Consolidate TV Variants');
}

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply;
  const supabase = createBulkSupabaseClient();

  console.log(`=== TV Parent-Series & Screen-Size Consolidation | mode=${dryRun ? 'DRY-RUN' : 'APPLY'} ===`);
  const tvProducts = await loadActiveTvProducts(supabase);
  const plan = buildPlan(tvProducts);

  console.log(
    JSON.stringify(
      {
        mode: dryRun ? 'dry-run' : 'apply',
        totalActiveTvProductsBefore: plan.totalBefore,
        totalActiveTvProductsAfter: plan.totalAfter,
        productsMergedIntoParents: plan.productsMergedAway,
        seriesConsolidated: plan.seriesConsolidated,
        duplicateStoreConflictsResolved: plan.totalDuplicateStoreConflicts,
        skippedSizelessListings: plan.skippedSizeless.length,
        skippedNoSeriesListings: plan.skippedNoSeries.length,
        skippedAccessories: plan.skippedAccessories.length,
      },
      null,
      2
    )
  );

  // Explicit detailed dry-run verification for TCL S51K & TCL S59K
  printSeriesDetail(
    plan.actionableBuckets.find((b) => b.parentGroupKey === 'tcl||s51k'),
    'TCL S51K'
  );
  printSeriesDetail(
    plan.actionableBuckets.find((b) => b.parentGroupKey === 'tcl||s59k'),
    'TCL S59K'
  );

  const sizelessS51 = plan.skippedSizeless.filter((p) => /s51k|s59k/i.test(p.name));
  if (sizelessS51.length > 0) {
    console.log('\n--- Sizeless S51K/S59K Kept Isolated (NOT Merged) ---');
    for (const p of sizelessS51) {
      console.log(`  - "${p.name}" | slug=${p.slug} | offers=${p.totalOffers}`);
    }
  }

  console.log('\n--- Top 10 Consolidated TV Series ---');
  for (const b of plan.actionableBuckets.slice(0, 10)) {
    const sizes = Array.from(b.bySize.keys())
      .sort((a, b) => a - b)
      .map((s) => `${s}"`)
      .join(' | ');
    console.log(`  ${b.parentTitle} (${b.sourceProducts.length} products -> 1 parent) : [${sizes}]`);
  }

  if (apply) {
    await applyConsolidationPlan(supabase, plan.actionableBuckets);
  } else {
    console.log('\n[DRY-RUN] Zero database changes made. Re-run with --apply after reviewing.');
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Consolidate TV Variants] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
