/**
 * Increment 11B — One-Time Safe Parent-Model & Appliance Color-Code Unification Script
 *
 * Idempotent, supports --dry-run (default) and --apply:
 *   1. Cleans spammy `products.name` (and `normalized_name`) across active products via `cleanCanonicalTitle()`.
 *   2. Groups split RAM/storage mobiles/tablets/laptops and Pakistani appliance color-code
 *      duplicates (e.g., Haier HRF-316EPB/EPC/EPG/EPR, HRF-316EPBA, HRF-316EPRA) under ONE
 *      canonical parent `products` row while keeping every distinct variant separate!
 *   3. Moves child `product_variants`, `prices`, `price_history`, `store_product_identifiers`,
 *      `favorites`, and `price_alerts` cleanly with ZERO duplicate `(variant_id, store_id)` rows.
 *   4. Records `old_slug -> canonical_slug` in `product_slug_redirects` (flattening chains)
 *      — gracefully writes backup JSON if migration 016 hasn't been applied in Supabase yet.
 *   5. Refreshes `product_search_summary()` materialized view at completion.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/unify-parent-models.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/unify-parent-models.ts --apply
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import {
  cleanCanonicalTitle,
  extractBaseModelKey,
  normalizeProductName,
  canOffersMatch,
  buildCanonicalVariantKey,
} from '@pakprice/shared';
import { createBulkSupabaseClient, finalizeBulkRun } from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const TARGET_CATEGORY_SLUGS = [
  'mobiles',
  'tablets',
  'laptops',
  'gaming-laptops',
  'refrigerators',
  'air-conditioners',
  'tvs',
  'washing-machines',
  'water-dispensers',
  'headphones-audio',
  'smart-watches',
  'home-appliances',
];

interface LoadedPrice {
  id: string;
  variant_id: string;
  store_id: string;
  price: number;
  in_stock: boolean;
  last_scraped_at: string | null;
}

interface LoadedVariant {
  id: string;
  product_id: string;
  name: string;
  ram_gb: number | null;
  storage_gb: number | null;
  color: string | null;
  model_number: string | null;
  prices: LoadedPrice[];
}

interface LoadedProduct {
  id: string;
  name: string;
  slug: string;
  image_url: string | null;
  brand_id: string | null;
  brand_name: string | null;
  category_id: string | null;
  category_slug: string | null;
  variants: LoadedVariant[];
}

async function fetchAllTargetProducts(supabase: any): Promise<LoadedProduct[]> {
  const { data: catRows } = await supabase
    .from('categories')
    .select('id, slug')
    .in('slug', TARGET_CATEGORY_SLUGS);
  const catIds = (catRows || []).map((c: any) => c.id);
  const catSlugById = new Map<string, string>((catRows || []).map((c: any) => [c.id, c.slug]));

  const { data: brandRows } = await supabase.from('brands').select('id, name');
  const brandNameById = new Map<string, string>((brandRows || []).map((b: any) => [b.id, b.name]));

  const PAGE = 1000;
  const products: LoadedProduct[] = [];
  let lastId: string | null = null;

  while (true) {
    let q = supabase
      .from('products')
      .select(
        'id, name, slug, image_url, brand_id, category_id, variants:product_variants(id, product_id, name, ram_gb, storage_gb, color, model_number, is_active, prices(id, variant_id, store_id, price, in_stock, last_scraped_at))'
      )
      .eq('is_active', true)
      .in('category_id', catIds)
      .order('id', { ascending: true })
      .limit(PAGE);
    if (lastId) q = q.gt('id', lastId);

    const { data, error } = await q;
    if (error) throw new Error(`fetchAllTargetProducts failed: ${error.message}`);
    const batch = (data as any[]) || [];
    for (const p of batch) {
      const activeVars: LoadedVariant[] = (p.variants || [])
        .filter((v: any) => v.is_active !== false)
        .map((v: any) => ({
          id: v.id,
          product_id: v.product_id,
          name: v.name || 'Default',
          ram_gb: v.ram_gb ?? null,
          storage_gb: v.storage_gb ?? null,
          color: v.color ?? null,
          model_number: v.model_number ?? null,
          prices: (v.prices || []).map((pr: any) => ({
            id: pr.id,
            variant_id: pr.variant_id,
            store_id: pr.store_id,
            price: Number(pr.price),
            in_stock: Boolean(pr.in_stock),
            last_scraped_at: pr.last_scraped_at ?? null,
          })),
        }));

      products.push({
        id: p.id,
        name: p.name || '',
        slug: p.slug || '',
        image_url: p.image_url ?? null,
        brand_id: p.brand_id ?? null,
        brand_name: p.brand_id ? brandNameById.get(p.brand_id) || null : null,
        category_id: p.category_id ?? null,
        category_slug: p.category_id ? catSlugById.get(p.category_id) || null : null,
        variants: activeVars,
      });
    }
    if (batch.length < PAGE) break;
    lastId = batch[batch.length - 1].id;
  }

  return products;
}

function scoreCanonicalParent(p: LoadedProduct): number {
  const offerCount = p.variants.reduce((acc, v) => acc + v.prices.length, 0);
  const hasGoodImg =
    Boolean(p.image_url && /^https?:\/\//i.test(p.image_url) && !/\/wp-content\/uploads\//i.test(p.image_url)) ? 1 : 0;
  const cleanLen = cleanCanonicalTitle(p.name, p.category_slug).length;
  return offerCount * 1000 + hasGoodImg * 100 - cleanLen;
}

function buildVariantIdentityKey(
  ramGb: number | null,
  storageGb: number | null,
  label: string | null,
  ptaStatus: 'pta' | 'non-pta' | 'jv' | null,
  categorySlug?: string | null
): string {
  return buildCanonicalVariantKey(
    { name: label, ram_gb: ramGb, storage_gb: storageGb, pta_status: ptaStatus },
    categorySlug
  ).key;
}

function isPriceBetter(candidate: LoadedPrice, existing: LoadedPrice): boolean {
  if (candidate.in_stock !== existing.in_stock) return candidate.in_stock;
  const tC = candidate.last_scraped_at ? new Date(candidate.last_scraped_at).getTime() : 0;
  const tE = existing.last_scraped_at ? new Date(existing.last_scraped_at).getTime() : 0;
  return tC > tE;
}

async function findCollidingVariantOnProduct(
  supabase: any,
  productId: string,
  ramGb: number | null,
  storageGb: number | null,
  color: string | null,
  modelNumber: string | null
): Promise<LoadedVariant | null> {
  let q = supabase
    .from('product_variants')
    .select('id, product_id, name, ram_gb, storage_gb, color, model_number, prices(id, variant_id, store_id, price, in_stock, last_scraped_at)')
    .eq('product_id', productId);

  q = ramGb === null ? q.is('ram_gb', null) : q.eq('ram_gb', ramGb);
  q = storageGb === null ? q.is('storage_gb', null) : q.eq('storage_gb', storageGb);
  q = color === null ? q.is('color', null) : q.eq('color', color);
  q = modelNumber === null ? q.is('model_number', null) : q.eq('model_number', modelNumber);

  const { data } = await q.limit(1).maybeSingle();
  if (!data) return null;
  return {
    id: data.id,
    product_id: data.product_id,
    name: data.name || 'Default',
    ram_gb: data.ram_gb ?? null,
    storage_gb: data.storage_gb ?? null,
    color: data.color ?? null,
    model_number: data.model_number ?? null,
    prices: (data.prices || []).map((pr: any) => ({
      id: pr.id,
      variant_id: pr.variant_id,
      store_id: pr.store_id,
      price: Number(pr.price),
      in_stock: Boolean(pr.in_stock),
      last_scraped_at: pr.last_scraped_at ?? null,
    })),
  };
}

async function mergeVariantIntoTarget(
  supabase: any,
  dupVariant: LoadedVariant,
  existingTarget: LoadedVariant
): Promise<void> {
  // Merge prices/history/identifiers into existingTarget with 0 duplicate (variant_id, store_id)
  const targetByStore = new Map<string, LoadedPrice>(existingTarget.prices.map((p) => [p.store_id, p]));
  for (const pr of dupVariant.prices) {
    const collide = targetByStore.get(pr.store_id);
    if (!collide) {
      await supabase.from('prices').update({ variant_id: existingTarget.id }).eq('id', pr.id);
      targetByStore.set(pr.store_id, { ...pr, variant_id: existingTarget.id });
      existingTarget.prices.push({ ...pr, variant_id: existingTarget.id });
    } else if (isPriceBetter(pr, collide)) {
      await supabase.from('prices').delete().eq('id', collide.id);
      await supabase.from('prices').update({ variant_id: existingTarget.id }).eq('id', pr.id);
      targetByStore.set(pr.store_id, { ...pr, variant_id: existingTarget.id });
      const idx = existingTarget.prices.findIndex((p) => p.id === collide.id);
      if (idx >= 0) existingTarget.prices[idx] = { ...pr, variant_id: existingTarget.id };
      else existingTarget.prices.push({ ...pr, variant_id: existingTarget.id });
    } else {
      await supabase.from('prices').delete().eq('id', pr.id);
    }

    // Move price_history cleanly
    await supabase
      .from('price_history')
      .update({ variant_id: existingTarget.id })
      .eq('variant_id', dupVariant.id)
      .eq('store_id', pr.store_id);
  }

  // Move non-colliding store_product_identifiers; drop duplicates
  const { data: dupIds } = await supabase
    .from('store_product_identifiers')
    .select('id, store_id, identifier_type, identifier')
    .eq('variant_id', dupVariant.id);
  for (const ident of dupIds || []) {
    const { data: exists } = await supabase
      .from('store_product_identifiers')
      .select('id')
      .eq('variant_id', existingTarget.id)
      .eq('store_id', ident.store_id)
      .eq('identifier_type', ident.identifier_type)
      .maybeSingle();
    if (exists) {
      await supabase.from('store_product_identifiers').delete().eq('id', ident.id);
    } else {
      await supabase
        .from('store_product_identifiers')
        .update({ variant_id: existingTarget.id })
        .eq('id', ident.id);
    }
  }

  // Reassign any user favorites / price_alerts cleanly
  await supabase.from('favorites').update({ variant_id: existingTarget.id }).eq('variant_id', dupVariant.id);
  await supabase.from('price_alerts').update({ variant_id: existingTarget.id }).eq('variant_id', dupVariant.id);

  // Verify 0 prices remain before deleting duplicate variant
  const { count: remPrices } = await supabase
    .from('prices')
    .select('id', { count: 'exact', head: true })
    .eq('variant_id', dupVariant.id);
  if ((remPrices ?? 0) === 0) {
    await supabase.from('price_history').delete().eq('variant_id', dupVariant.id);
    await supabase.from('store_product_identifiers').delete().eq('variant_id', dupVariant.id);
    await supabase.from('favorites').delete().eq('variant_id', dupVariant.id);
    await supabase.from('price_alerts').delete().eq('variant_id', dupVariant.id);
    await supabase.from('product_variants').delete().eq('id', dupVariant.id);
  }
}

async function moveOrMergeVariant(
  supabase: any,
  dupVariant: LoadedVariant,
  targetProduct: LoadedProduct,
  targetVarByKey: Map<string, LoadedVariant>,
  desiredLabel: string | null,
  desiredRam: number | null,
  desiredStorage: number | null,
  desiredColor: string | null,
  desiredModelNumber: string | null,
  desiredPta: 'pta' | 'non-pta' | 'jv' | null
): Promise<'moved' | 'merged'> {
  const ram = dupVariant.ram_gb ?? desiredRam;
  const storage = dupVariant.storage_gb ?? desiredStorage;
  const color = dupVariant.color ?? desiredColor;
  const modelNumber = dupVariant.model_number ?? desiredModelNumber;
  const cleanLabel =
    desiredLabel ||
    (ram !== null || storage !== null
      ? [ram !== null ? `${ram}GB` : null, storage !== null ? (storage >= 1024 ? `${storage / 1024}TB` : `${storage}GB`) : null]
          .filter(Boolean)
          .join(' / ')
      : dupVariant.name !== 'Default'
        ? dupVariant.name
        : null);

  const key = buildVariantIdentityKey(ram, storage, cleanLabel, desiredPta, targetProduct.category_slug);
  const existingTarget = targetVarByKey.get(key);

  if (!existingTarget) {
    // Move entire variant row cleanly under canonical parent product
    const patch: Record<string, any> = { product_id: targetProduct.id };
    if (dupVariant.name === 'Default' && cleanLabel) patch.name = cleanLabel;
    if (dupVariant.ram_gb === null && ram !== null) patch.ram_gb = ram;
    if (dupVariant.storage_gb === null && storage !== null) patch.storage_gb = storage;
    if (!dupVariant.color && color) patch.color = color;
    if (!dupVariant.model_number && modelNumber) patch.model_number = modelNumber;

    let { error } = await supabase.from('product_variants').update(patch).eq('id', dupVariant.id);
    if (error && (error.code === '23505' || /unique constraint/i.test(error.message))) {
      // Unique constraint collision on (product_id, ram_gb, storage_gb, color, model_number).
      // First check if keeping dupVariant's existing spec tuple avoids merging distinct labels (e.g. different appliance sub-codes).
      const collidingByPatched = await findCollidingVariantOnProduct(
        supabase,
        targetProduct.id,
        ram,
        storage,
        color,
        modelNumber
      );
      if (collidingByPatched) {
        await mergeVariantIntoTarget(supabase, dupVariant, collidingByPatched);
        targetVarByKey.set(key, collidingByPatched);
        return 'merged';
      }

      // Fallback: move keeping modelNumber set to cleanLabel if it's distinct, else retry without optional color/ram/storage mutation
      const retryPatch: Record<string, any> = { product_id: targetProduct.id };
      if (dupVariant.name === 'Default' && cleanLabel) retryPatch.name = cleanLabel;
      if (cleanLabel && !dupVariant.model_number) retryPatch.model_number = cleanLabel.slice(0, 80);
      const retry = await supabase.from('product_variants').update(retryPatch).eq('id', dupVariant.id);
      if (retry.error) {
        const collidingRaw = await findCollidingVariantOnProduct(
          supabase,
          targetProduct.id,
          dupVariant.ram_gb,
          dupVariant.storage_gb,
          dupVariant.color,
          dupVariant.model_number
        );
        if (collidingRaw) {
          await mergeVariantIntoTarget(supabase, dupVariant, collidingRaw);
          targetVarByKey.set(key, collidingRaw);
          return 'merged';
        }
        throw new Error(`moveVariant(${dupVariant.id}) failed: ${retry.error.message}`);
      }
      error = null;
    } else if (error) {
      throw new Error(`moveVariant(${dupVariant.id}) failed: ${error.message}`);
    }

    const moved: LoadedVariant = {
      ...dupVariant,
      product_id: targetProduct.id,
      name: patch.name || dupVariant.name,
      ram_gb: ram,
      storage_gb: storage,
      color,
      model_number: modelNumber,
    };
    targetVarByKey.set(key, moved);
    return 'moved';
  }

  await mergeVariantIntoTarget(supabase, dupVariant, existingTarget);
  return 'merged';
}

async function main() {
  const apply = process.argv.includes('--apply');
  const supabase = createBulkSupabaseClient();

  console.log(`=== Increment 11B Parent-Model Unification | mode=${apply ? 'APPLY' : 'DRY-RUN'} ===\n`);

  const allProducts = await fetchAllTargetProducts(supabase);
  console.log(`Loaded ${allProducts.length.toLocaleString()} active target-category products.`);

  // 1. Group by strict baseKey
  const clusters = new Map<string, Array<{ product: LoadedProduct; info: ReturnType<typeof extractBaseModelKey> }>>();
  let titlesToClean = 0;
  const titleCleanQueue: Array<{ id: string; name: string; normalized_name: string }> = [];

  for (const prod of allProducts) {
    const cleanedName = cleanCanonicalTitle(prod.name, prod.category_slug);
    if (cleanedName && cleanedName !== prod.name) {
      titlesToClean++;
      titleCleanQueue.push({
        id: prod.id,
        name: cleanedName,
        normalized_name: normalizeProductName(cleanedName),
      });
    }

    const info = extractBaseModelKey(prod.name, prod.brand_name, prod.category_slug);
    if (!info.baseKey) continue;
    const list = clusters.get(info.baseKey);
    const entry = { product: prod, info };
    if (list) list.push(entry);
    else clusters.set(info.baseKey, [entry]);
  }

  const mergeClusters = Array.from(clusters.entries()).filter(([, items]) => items.length >= 2);
  console.log(`Titles needing spam cleanup: ${titlesToClean}`);
  console.log(`Merge clusters found (>= 2 split products): ${mergeClusters.length}`);

  // Log explicit priority clusters (Redmi 17 & Haier HRF-316EP)
  for (const [key, items] of mergeClusters) {
    if (/redmi 17|hrf-316/i.test(key)) {
      console.log(`  [Cluster] ${key} (${items.length} products):`);
      for (const it of items) {
        console.log(
          `    - ${it.product.name} | offers=${it.product.variants.reduce((a, v) => a + v.prices.length, 0)} | variantLabel=${it.info.variantLabel}`
        );
      }
    }
  }

  if (!apply) {
    const totalDupProds = mergeClusters.reduce((acc, [, items]) => acc + items.length - 1, 0);
    console.log('\n[DRY-RUN Summary]', {
      titlesToClean,
      mergeClusterCount: mergeClusters.length,
      duplicateProductsToMerge: totalDupProds,
      sampleClusters: mergeClusters.slice(0, 12).map(([k, items]) => ({
        key: k,
        parent: items.sort((a, b) => scoreCanonicalParent(b.product) - scoreCanonicalParent(a.product))[0].info.parentDisplayName,
        count: items.length,
      })),
    });
    return;
  }

  // Check whether product_slug_redirects table is deployed (migration 016)
  let redirectsTableAvailable = true;
  const { error: redirProbeErr } = await supabase
    .from('product_slug_redirects')
    .select('old_slug')
    .limit(1);
  if (redirProbeErr) {
    redirectsTableAvailable = false;
    console.warn(
      `[Unify] product_slug_redirects table not yet deployed (${redirProbeErr.message}); backing up redirects to apps/scraper/.crawl-state/slug-redirects-11b.json.`
    );
  }

  const redirectsToRecord: Array<{ old_slug: string; canonical_slug: string }> = [];
  let productsMerged = 0;
  let variantsMoved = 0;
  let variantsMerged = 0;
  let mergedProductIds = new Set<string>();

  for (const [baseKey, items] of mergeClusters) {
    items.sort((a, b) => scoreCanonicalParent(b.product) - scoreCanonicalParent(a.product));
    const canonicalEntry = items[0];
    const canonical = canonicalEntry.product;
    const duplicates = items.slice(1);

    // Build map of existing canonical variants
    const targetVarByKey = new Map<string, LoadedVariant>();
    for (const v of canonical.variants) {
      const vLabel =
        v.name !== 'Default'
          ? v.name
          : canonicalEntry.info.variantLabel || canonicalEntry.info.applianceSubCode || null;
      const k = buildVariantIdentityKey(
        v.ram_gb ?? canonicalEntry.info.extractedRamGb,
        v.storage_gb ?? canonicalEntry.info.extractedStorageGb,
        vLabel,
        canonicalEntry.info.extractedPtaStatus,
        canonical.category_slug
      );
      if (!targetVarByKey.has(k)) targetVarByKey.set(k, v);

      // Enrich canonical default variant label/specs if missing
      const patch: Record<string, any> = {};
      const ramEff = v.ram_gb ?? canonicalEntry.info.extractedRamGb;
      const stoEff = v.storage_gb ?? canonicalEntry.info.extractedStorageGb;
      const colEff = v.color ?? canonicalEntry.info.extractedColor;
      const fallbackLabel =
        canonicalEntry.info.variantLabel ||
        (ramEff !== null || stoEff !== null
          ? [ramEff !== null ? `${ramEff}GB` : null, stoEff !== null ? (stoEff >= 1024 ? `${stoEff / 1024}TB` : `${stoEff}GB`) : null]
              .filter(Boolean)
              .join(' / ')
          : canonicalEntry.info.applianceSubCode || colEff || null);
      if (v.name === 'Default' && fallbackLabel) patch.name = fallbackLabel;
      if (v.ram_gb === null && ramEff !== null) patch.ram_gb = ramEff;
      if (v.storage_gb === null && stoEff !== null) patch.storage_gb = stoEff;
      if (!v.color && colEff) patch.color = colEff;
      if (Object.keys(patch).length > 0) {
        const { error: canonPatchErr } = await supabase.from('product_variants').update(patch).eq('id', v.id);
        if (canonPatchErr && patch.name) {
          // If spec columns collided with another variant on the same product, still apply label safely
          await supabase.from('product_variants').update({ name: patch.name }).eq('id', v.id);
        } else if (!canonPatchErr) {
          if (patch.name) v.name = patch.name;
          if (patch.ram_gb !== undefined) v.ram_gb = patch.ram_gb;
          if (patch.storage_gb !== undefined) v.storage_gb = patch.storage_gb;
          if (patch.color !== undefined) v.color = patch.color;
        }
      }
    }

    // Rename canonical parent to clean parentDisplayName when safe
    const desiredParentName = canonicalEntry.info.parentDisplayName;
    if (desiredParentName && desiredParentName !== canonical.name) {
      await supabase
        .from('products')
        .update({
          name: desiredParentName,
          normalized_name: normalizeProductName(desiredParentName),
          updated_at: new Date().toISOString(),
        })
        .eq('id', canonical.id);
      canonical.name = desiredParentName;
    }

    for (const dupEntry of duplicates) {
      const dup = dupEntry.product;
      // Layer 1 Hard-Veto Identity Gate: never merge duplicates that violate immutable model/spec/tier identity
      const gate = canOffersMatch(
        { title: canonical.name, categorySlug: canonical.category_slug },
        { title: dup.name, categorySlug: dup.category_slug },
        { skipPriceOutlier: true }
      );
      if (!gate.allowed) {
        console.warn(`  [Gate Veto] Skipping merge of "${dup.name}" into "${canonical.name}" (${gate.vetoReason}: ${gate.details})`);
        continue;
      }
      for (const dv of dup.variants) {
        const res = await moveOrMergeVariant(
          supabase,
          dv,
          canonical,
          targetVarByKey,
          dupEntry.info.variantLabel,
          dupEntry.info.extractedRamGb,
          dupEntry.info.extractedStorageGb,
          dupEntry.info.extractedColor,
          dupEntry.info.applianceSubCode || null,
          dupEntry.info.extractedPtaStatus
        );
        if (res === 'moved') variantsMoved++;
        else variantsMerged++;
      }

      // Record slug redirect (old_slug -> canonical.slug)
      if (dup.slug && canonical.slug && dup.slug !== canonical.slug) {
        redirectsToRecord.push({ old_slug: dup.slug, canonical_slug: canonical.slug });
      }

      // Fill missing canonical image if duplicate had a better non-wp image
      if (
        (!canonical.image_url || /\/wp-content\/uploads\//i.test(canonical.image_url)) &&
        dup.image_url &&
        /^https?:\/\//i.test(dup.image_url) &&
        !/\/wp-content\/uploads\//i.test(dup.image_url)
      ) {
        await supabase
          .from('products')
          .update({ image_url: dup.image_url, updated_at: new Date().toISOString() })
          .eq('id', canonical.id);
        canonical.image_url = dup.image_url;
      }

      // Verify 0 remaining variants on duplicate product before deleting
      const { count: remVars } = await supabase
        .from('product_variants')
        .select('id', { count: 'exact', head: true })
        .eq('product_id', dup.id);
      if ((remVars ?? 0) === 0) {
        await supabase.from('products').delete().eq('id', dup.id);
        mergedProductIds.add(dup.id);
        productsMerged++;
      } else {
        await supabase.from('products').update({ is_active: false }).eq('id', dup.id);
        mergedProductIds.add(dup.id);
      }
    }

    if (productsMerged % 50 === 0 && productsMerged > 0) {
      console.log(`  [Progress] baseKey=${baseKey} | productsMerged=${productsMerged}, varsMoved=${variantsMoved}, varsMerged=${variantsMerged}`);
    }
  }

  // Clean remaining spammy titles across non-merged active products
  let titlesCleaned = 0;
  const remainingTitleUpdates = titleCleanQueue.filter((t) => !mergedProductIds.has(t.id));
  const CONC = 15;
  for (let i = 0; i < remainingTitleUpdates.length; i += CONC) {
    const wave = remainingTitleUpdates.slice(i, i + CONC);
    const results = await Promise.all(
      wave.map((t) =>
        supabase
          .from('products')
          .update({ name: t.name, normalized_name: t.normalized_name, updated_at: new Date().toISOString() })
          .eq('id', t.id)
      )
    );
    for (const r of results) {
      if (!r.error) titlesCleaned++;
    }
  }

  // Persist slug redirects (flatten chains)
  let redirectsInserted = 0;
  if (redirectsToRecord.length > 0) {
    const crawlDir = path.resolve(process.cwd(), 'apps/scraper/.crawl-state');
    fs.mkdirSync(crawlDir, { recursive: true });
    fs.writeFileSync(
      path.join(crawlDir, 'slug-redirects-11b.json'),
      JSON.stringify(redirectsToRecord, null, 2),
      'utf8'
    );

    if (redirectsTableAvailable) {
      for (let i = 0; i < redirectsToRecord.length; i += 200) {
        const chunk = redirectsToRecord.slice(i, i + 200);
        const { error } = await supabase
          .from('product_slug_redirects')
          .upsert(chunk, { onConflict: 'old_slug' });
        if (!error) redirectsInserted += chunk.length;
      }
      // Flatten any 2-hop chains
      for (const r of redirectsToRecord) {
        await supabase
          .from('product_slug_redirects')
          .update({ canonical_slug: r.canonical_slug })
          .eq('canonical_slug', r.old_slug)
          .neq('old_slug', r.canonical_slug);
      }
    }
  }

  const dbStats = await finalizeBulkRun(supabase, 'Unify Parent Models 11B');

  console.log('\n=== Increment 11B Unification Apply Summary ===');
  console.log(
    JSON.stringify(
      {
        mergeClustersProcessed: mergeClusters.length,
        productsMerged,
        variantsMoved,
        variantsMerged,
        titlesCleaned,
        redirectsTableAvailable,
        redirectsRecordedInDb: redirectsInserted,
        redirectsBackedUpToJson: redirectsToRecord.length,
        databaseMb: dbStats?.databaseMb ?? null,
      },
      null,
      2
    )
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Unify Parent Models Failed]', err);
    process.exit(1);
  });
