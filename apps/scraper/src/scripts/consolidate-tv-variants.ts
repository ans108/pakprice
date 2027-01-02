/**
 * Safe TV Parent-Series & Screen-Size Consolidation Script.
 *
 * Defaults strictly to --dry-run (zero DB writes!). Pass --apply ONLY after reviewing
 * the dry-run report.
 *
 * Upgrades:
 *   - Uses Haier resolution-suffix normalization (FX/FUX/FFX/UX -> S80E, K85, S800) with
 *     strict tier isolation (S80E != S80G != S800 != S800 PRO).
 *   - Evaluates URL size/series mismatches PER OFFER (quarantining only the mismatched offer,
 *     never blocking legitimate sibling offers like PriceOye's H75S80EUX from joining Haier S80E!).
 *   - Chooses canonical parent title panel type via majority vote (pickMajorityPanelType)
 *     across all child products + offer URLs so a single "OLED" typo never renames a QLED series.
 *   - Exports reusable loader, planner, and transaction applier for classify-tv-series-ai.ts.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/consolidate-tv-variants.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/consolidate-tv-variants.ts --apply
 */

import dotenv from 'dotenv';
import path from 'path';
import {
  detectTvPanelType,
  extractTvSizeInchesFromVariant,
  normalizeProductName,
  parseTvIdentity,
  pickMajorityPanelType,
  type TvIdentity,
} from '@pakprice/shared';
import { createBulkSupabaseClient, finalizeBulkRun } from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

export interface PriceOffer {
  id: string;
  variant_id: string;
  store_id: string;
  store_slug: string;
  price: number;
  in_stock: boolean;
  product_url: string | null;
  last_scraped_at: string | null;
}

export interface VariantRow {
  id: string;
  product_id: string;
  name: string;
  normalized_name?: string | null;
  model_number: string | null;
  sizeInches: number | null;
  prices: PriceOffer[];
}

export interface TvProductRow {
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
  quarantinedOffers: PriceOffer[];
}

export interface SizeBucket {
  screenSizeInches: number;
  variantLabel: string;
  canonicalModelCode: string;
  offers: Array<{ offer: PriceOffer; sourceProductName: string; sourceProductSlug: string }>;
  duplicateStoreConflicts: number;
}

export interface ConsolidationBucket {
  parentGroupKey: string;
  parentTitle: string;
  panelType: string | null;
  canonicalProduct: TvProductRow;
  sourceProducts: TvProductRow[];
  bySize: Map<number, SizeBucket>;
}

function scoreCanonicalOffer(a: PriceOffer, b: PriceOffer): PriceOffer {
  if (a.in_stock !== b.in_stock) return a.in_stock ? a : b;
  const tA = a.last_scraped_at ? new Date(a.last_scraped_at).getTime() : 0;
  const tB = b.last_scraped_at ? new Date(b.last_scraped_at).getTime() : 0;
  if (tA !== tB) return tA > tB ? a : b;
  return a.price <= b.price ? a : b;
}

export function computeMajorityParentTitle(
  group: TvProductRow[],
  detectedBrand: string | null,
  seriesCode: string | null,
  subBrand: string | null,
  fallbackTitle: string
): { parentTitle: string; panelType: string | null } {
  const panelVotes: Array<string | null> = [];
  for (const prod of group) {
    // Vote once per product title
    panelVotes.push(detectTvPanelType(prod.name));
    // Vote once per clean matching offer URL (gives weight to actual retailer catalog agreement)
    for (const v of prod.variants) {
      for (const pr of v.prices) {
        if (pr.product_url) {
          panelVotes.push(detectTvPanelType(pr.product_url.replace(/[-_/]+/g, ' ')));
        }
      }
    }
  }
  const majorityPanel = pickMajorityPanelType(panelVotes);
  if (!detectedBrand || !seriesCode) {
    return { parentTitle: fallbackTitle, panelType: majorityPanel };
  }
  const parentTitle = [detectedBrand, subBrand, seriesCode, majorityPanel, 'Smart TV']
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { parentTitle, panelType: majorityPanel };
}

export async function loadActiveTvProducts(supabase: any): Promise<TvProductRow[]> {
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
        'id, name, slug, brand_id, category_id, image_url, brands(name), product_variants(id, product_id, name, normalized_name, model_number, is_active, prices(id, variant_id, store_id, price, in_stock, product_url, last_scraped_at, stores(slug)))'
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
      const rawVariants: VariantRow[] = (p.product_variants || [])
        .filter((v: any) => v.is_active !== false)
        .map((v: any) => ({
          id: v.id,
          product_id: v.product_id,
          name: v.name || 'Default',
          normalized_name: v.normalized_name || null,
          model_number: v.model_number || null,
          // Never treat Telemart's stale default-variant TM-* SKU as an authoritative screen size
          sizeInches: extractTvSizeInchesFromVariant({
            name: v.name,
            normalized_name: v.normalized_name,
            model_number: /^TM-/i.test(String(v.model_number || '').trim()) ? null : v.model_number,
          }),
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

      // Derive parent identity from title (fallback URL only when title lacks series/size on single-variant rows)
      const isAlreadyMultiVariant = rawVariants.length > 1;
      const firstUrl = isAlreadyMultiVariant ? null : rawVariants.flatMap((v) => v.prices)[0]?.product_url || null;
      const tvId = parseTvIdentity(p.name, brandName, firstUrl);

      // Per-offer URL mismatch quarantine comparing against each variant's own size & parent series
      const quarantinedOffers: PriceOffer[] = [];
      const cleanVariants: VariantRow[] = rawVariants.map((v) => {
        const singleVarConflict =
          !isAlreadyMultiVariant &&
          v.sizeInches !== null &&
          tvId.screenSizeInches !== null &&
          v.sizeInches !== tvId.screenSizeInches;
        const expectedSize = singleVarConflict ? null : (v.sizeInches ?? tvId.screenSizeInches);
        const keptPrices: PriceOffer[] = [];
        for (const pr of v.prices) {
          if (singleVarConflict) {
            quarantinedOffers.push(pr);
            continue;
          }
          if (pr.product_url && tvId.seriesCode) {
            const uId = parseTvIdentity('', brandName, pr.product_url);
            const sizeMismatch =
              expectedSize !== null &&
              uId.screenSizeInches !== null &&
              expectedSize !== uId.screenSizeInches;
            const seriesMismatch =
              uId.seriesCode !== null &&
              tvId.seriesCode !== uId.seriesCode &&
              !(tvId.tier && uId.seriesCode === tvId.seriesCode.replace(/\s+(?:PRO|PLUS|MAX|ULTRA)$/i, ''));
            if (sizeMismatch || seriesMismatch) {
              quarantinedOffers.push(pr);
              continue;
            }
          }
          keptPrices.push(pr);
        }
        return { ...v, sizeInches: expectedSize, prices: keptPrices };
      });

      const totalOffers = cleanVariants.reduce((acc, v) => acc + v.prices.length, 0);

      results.push({
        id: p.id,
        name: p.name,
        slug: p.slug,
        brand_id: p.brand_id,
        brand_name: brandName,
        category_id: p.category_id,
        image_url: p.image_url || null,
        variants: cleanVariants,
        tvId,
        totalOffers,
        quarantinedOffers,
      });
    }

    if (data.length < PAGE) break;
  }

  return results;
}

export function buildConsolidationPlan(tvProducts: TvProductRow[]) {
  const byParentKey = new Map<string, TvProductRow[]>();
  const skippedAccessories: TvProductRow[] = [];
  const skippedSizeless: TvProductRow[] = [];
  const skippedNoSeries: TvProductRow[] = [];
  const singletonWithSeries: TvProductRow[] = [];

  for (const prod of tvProducts) {
    if (prod.tvId.isAccessory) {
      skippedAccessories.push(prod);
      continue;
    }
    if (!prod.tvId.parentGroupKey || !prod.tvId.seriesCode) {
      skippedNoSeries.push(prod);
      continue;
    }
    if (prod.tvId.screenSizeInches === null && !prod.variants.some((v) => v.sizeInches !== null)) {
      skippedSizeless.push(prod);
      continue;
    }

    const list = byParentKey.get(prod.tvId.parentGroupKey);
    if (list) list.push(prod);
    else byParentKey.set(prod.tvId.parentGroupKey, [prod]);
  }

  const actionableBuckets: ConsolidationBucket[] = [];
  const panelFixesOnly: Array<{ product: TvProductRow; oldTitle: string; newTitle: string }> = [];
  let productsMergedAway = 0;
  let totalDuplicateStoreConflicts = 0;

  for (const [parentGroupKey, group] of byParentKey.entries()) {
    const sorted = [...group].sort((a, b) => {
      if (b.totalOffers !== a.totalOffers) return b.totalOffers - a.totalOffers;
      if (Boolean(b.image_url) !== Boolean(a.image_url)) return b.image_url ? 1 : -1;
      return a.slug.length - b.slug.length;
    });
    const canonicalProduct = sorted[0];
    const detectedBrand =
      canonicalProduct.brand_name ||
      canonicalProduct.tvId.parentTitle?.split(' ')[0] ||
      null;
    const { parentTitle, panelType } = computeMajorityParentTitle(
      group,
      detectedBrand,
      canonicalProduct.tvId.seriesCode,
      canonicalProduct.tvId.subBrand,
      canonicalProduct.tvId.parentTitle || canonicalProduct.name
    );

    if (group.length < 2) {
      singletonWithSeries.push(group[0]);
      // Flag already-consolidated multi-variant parent products whose title still carries a wrong panel typo (e.g. OLED -> QLED)
      if (
        group[0].variants.length > 1 &&
        group[0].name !== parentTitle &&
        /Smart TV$/i.test(group[0].name) &&
        /\bOLED\b/i.test(group[0].name) &&
        panelType &&
        panelType !== 'OLED'
      ) {
        panelFixesOnly.push({ product: group[0], oldTitle: group[0].name, newTitle: parentTitle });
      }
      continue;
    }

    const bySize = new Map<number, SizeBucket>();
    for (const prod of group) {
      const baseSeries = (prod.tvId.seriesCode || '').replace(/\s+/g, '-');
      for (const v of prod.variants) {
        const size = v.sizeInches ?? prod.tvId.screenSizeInches;
        if (size === null) continue;
        const existingBucket = bySize.get(size) || {
          screenSizeInches: size,
          variantLabel: `${size}"`,
          canonicalModelCode: `${size}${baseSeries}`,
          offers: [],
          duplicateStoreConflicts: 0,
        };
        for (const offer of v.prices) {
          existingBucket.offers.push({
            offer,
            sourceProductName: prod.name,
            sourceProductSlug: prod.slug,
          });
        }
        bySize.set(size, existingBucket);
      }
    }

    for (const sb of bySize.values()) {
      const byStore = new Map<string, number>();
      for (const item of sb.offers) {
        byStore.set(item.offer.store_id, (byStore.get(item.offer.store_id) || 0) + 1);
      }
      for (const count of byStore.values()) {
        if (count > 1) {
          sb.duplicateStoreConflicts += count - 1;
          totalDuplicateStoreConflicts += count - 1;
        }
      }
    }

    // Also include existing multi-size products inside canonical if they already have sized child variants!
    for (const prod of group) {
      if (prod.id !== canonicalProduct.id) {
        if (prod.quarantinedOffers.length === 0) {
          productsMergedAway++;
        }
      }
    }

    actionableBuckets.push({
      parentGroupKey,
      parentTitle,
      panelType,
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
    panelFixesOnly,
    skippedAccessories,
    skippedSizeless,
    skippedNoSeries,
    singletonWithSeries,
    actionableBuckets,
  };
}

function printSeriesDetail(bucket: ConsolidationBucket | undefined, fallbackProducts: TvProductRow[], label: string) {
  console.log(`\n--- Detailed Plan: ${label} ---`);
  if (!bucket) {
    if (fallbackProducts.length > 0) {
      console.log(`  (Already single parent product — no multi-product merge needed)`);
      for (const p of fallbackProducts) {
        console.log(`  Parent: "${p.name}" | slug=${p.slug} | quarantined=${p.quarantinedOffers.length}`);
        for (const v of p.variants) {
          console.log(`    [${v.name}] model=${v.model_number} | offers=${v.prices.length}`);
        }
      }
      return;
    }
    console.log(`  (No consolidation bucket found for ${label})`);
    return;
  }

  console.log(
    `  ParentKey: ${bucket.parentGroupKey} -> "${bucket.parentTitle}" (panel=${bucket.panelType}, canonical slug: ${bucket.canonicalProduct.slug})`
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
  const qList = bucket.sourceProducts.flatMap((p) =>
    p.quarantinedOffers.map((q) => ({ q, prodName: p.name }))
  );
  if (qList.length > 0) {
    console.log(`  [Quarantined URL-mismatch offers kept untouched: ${qList.length}]`);
    for (const { q, prodName } of qList) {
      console.log(`    ! [${q.store_slug}] Rs. ${q.price.toLocaleString('en-PK')} ${q.product_url} <- "${prodName}"`);
    }
  }
}

export async function applyConsolidationPlan(
  supabase: any,
  buckets: ConsolidationBucket[],
  panelFixesOnly: Array<{ product: TvProductRow; oldTitle: string; newTitle: string }> = []
) {
  console.log(`\n[APPLY] Executing consolidation for ${buckets.length} TV series buckets + ${panelFixesOnly.length} panel title fixes...`);
  let movedPrices = 0;
  let dedupedPrices = 0;
  let deactivatedProducts = 0;
  let redirectsInserted = 0;
  let titlesFixed = 0;
  const nowIso = new Date().toISOString();

  for (const fix of panelFixesOnly) {
    const { error } = await supabase
      .from('products')
      .update({
        name: fix.newTitle,
        normalized_name: normalizeProductName(fix.newTitle),
        updated_at: nowIso,
      })
      .eq('id', fix.product.id);
    if (!error) titlesFixed++;
  }

  for (const bucket of buckets) {
    const parentId = bucket.canonicalProduct.id;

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

      for (const oldVarId of affectedOldVariantIds) {
        await supabase.from('price_history').update({ variant_id: targetVariantId }).eq('variant_id', oldVarId);
        await supabase.from('price_alerts').update({ variant_id: targetVariantId }).eq('variant_id', oldVarId);

        const { data: favs } = await supabase.from('favorites').select('id').eq('variant_id', oldVarId);
        for (const f of favs || []) {
          const { error: fErr } = await supabase.from('favorites').update({ variant_id: targetVariantId }).eq('id', f.id);
          if (fErr) await supabase.from('favorites').delete().eq('id', f.id);
        }

        const { data: idents } = await supabase
          .from('store_product_identifiers')
          .select('id')
          .eq('variant_id', oldVarId);
        for (const ident of idents || []) {
          const { error: iErr } = await supabase
            .from('store_product_identifiers')
            .update({ variant_id: targetVariantId })
            .eq('id', ident.id);
          if (iErr) await supabase.from('store_product_identifiers').delete().eq('id', ident.id);
        }
      }

      for (const loser of losers) {
        await supabase.from('prices').delete().eq('id', loser.id);
        dedupedPrices++;
      }

      for (const winner of winnerByStore.values()) {
        if (winner.variant_id !== targetVariantId) {
          const { error: mErr } = await supabase
            .from('prices')
            .update({ variant_id: targetVariantId, updated_at: nowIso })
            .eq('id', winner.id);
          if (!mErr) movedPrices++;
        }
      }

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

    // Only deactivate source products that have ZERO quarantined offers remaining
    for (const src of bucket.sourceProducts) {
      if (src.id === parentId) continue;
      if (src.quarantinedOffers.length > 0) continue;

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
    JSON.stringify({ titlesFixed, movedPrices, dedupedPrices, deactivatedProducts, redirectsInserted })
  );
  await finalizeBulkRun(supabase, 'Consolidate TV Variants');
}

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply;
  const supabase = createBulkSupabaseClient();

  console.log(`=== TV Parent-Series & Screen-Size Consolidation | mode=${dryRun ? 'DRY-RUN' : 'APPLY'} ===`);
  const tvProducts = await loadActiveTvProducts(supabase);
  const plan = buildConsolidationPlan(tvProducts);

  console.log(
    JSON.stringify(
      {
        mode: dryRun ? 'dry-run' : 'apply',
        totalActiveTvProductsBefore: plan.totalBefore,
        totalActiveTvProductsAfter: plan.totalAfter,
        productsMergedIntoParents: plan.productsMergedAway,
        seriesConsolidated: plan.seriesConsolidated,
        panelTitleFixes: plan.panelFixesOnly.length,
        duplicateStoreConflictsResolved: plan.totalDuplicateStoreConflicts,
        skippedSizelessListings: plan.skippedSizeless.length,
        skippedNoSeriesListings: plan.skippedNoSeries.length,
        skippedAccessories: plan.skippedAccessories.length,
      },
      null,
      2
    )
  );

  // Explicit detailed dry-run verification for Haier S80E, S800, S80G, S800 PRO & K85
  printSeriesDetail(
    plan.actionableBuckets.find((b) => b.parentGroupKey === 'haier||s80e'),
    tvProducts.filter((p) => p.tvId.parentGroupKey === 'haier||s80e'),
    'Haier S80E'
  );
  printSeriesDetail(
    plan.actionableBuckets.find((b) => b.parentGroupKey === 'haier||s800'),
    tvProducts.filter((p) => p.tvId.parentGroupKey === 'haier||s800'),
    'Haier S800 (S800UX)'
  );
  printSeriesDetail(
    plan.actionableBuckets.find((b) => b.parentGroupKey === 'haier||s800-pro'),
    tvProducts.filter((p) => p.tvId.parentGroupKey === 'haier||s800-pro'),
    'Haier S800 PRO (isolated)'
  );
  printSeriesDetail(
    plan.actionableBuckets.find((b) => b.parentGroupKey === 'haier||s80g'),
    tvProducts.filter((p) => p.tvId.parentGroupKey === 'haier||s80g'),
    'Haier S80G (isolated)'
  );
  printSeriesDetail(
    plan.actionableBuckets.find((b) => b.parentGroupKey === 'haier||k85'),
    tvProducts.filter((p) => p.tvId.parentGroupKey === 'haier||k85'),
    'Haier K85'
  );

  if (plan.panelFixesOnly.length > 0) {
    console.log('\n--- Majority-Vote Panel-Type Title Fixes ---');
    for (const f of plan.panelFixesOnly) {
      console.log(`  "${f.oldTitle}" -> "${f.newTitle}"`);
    }
  }

  console.log('\n--- Top 10 Actionable Consolidated TV Series ---');
  for (const b of plan.actionableBuckets.slice(0, 10)) {
    const sizes = Array.from(b.bySize.keys())
      .sort((a, b) => a - b)
      .map((s) => `${s}"`)
      .join(' | ');
    console.log(`  ${b.parentTitle} (${b.sourceProducts.length} products -> 1 parent) : [${sizes}]`);
  }

  if (apply) {
    await applyConsolidationPlan(supabase, plan.actionableBuckets, plan.panelFixesOnly);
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
