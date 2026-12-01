/**
 * Increment 8D — Phase 3: Brand/Category Enrichment, 5-Store Cross-Matching & MatView Refresh
 *
 * Strategy:
 *   1. Ensures EXTENDED_RETAIL_CATEGORIES exist & loads catalog metadata (brands + categories).
 *   2. Reconciles is_active across product_variants and products (0 active 0-offer rows), fills
 *      missing brand_id values from auto-seeded retail brands, and refines fallback categories.
 *   3. Runs strict cross-store matching (`allowCreate = false`, identical ProductMatcher thresholds
 *      >= 0.75 / >= 0.85 / >= 0.90 + pack-size/volume/weight & RAM/storage/mm isolation):
 *        - Pass A: Cross-store catalog matching across all 5 stores via real ProductMatcher (backing
 *          repo restricts candidates to OTHER products sharing the exact same non-null brand_id
 *          with zero store collision, safely consolidating duplicate single-store offers onto the
 *          canonical product/variant with 0 duplicate (variant_id, store_id) rows).
 *        - Pass B: Bounded live search (`CROSSMATCH_LIMIT = 100`) on Naheed Typesense & Al-Fatah
 *          WooCommerce for unlinked flagship branded items (`allowCreate: false`).
 *   4. Re-reconciles is_active, calls `refresh_product_search_summary()`, and measures final
 *      Supabase Free Tier storage via get_db_storage_stats().
 */

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import {
  Product,
  ProductVariant,
  extractRamFromTitle,
  extractStorageFromTitle,
  hasPackSizeConflict,
  normalizeModelNumber,
  normalizeProductName,
  specsCompatible,
} from '@pakprice/shared';
import { ProductMatcher } from '../apps/scraper/src/services/ProductMatcher';
import { ProductRepository } from '../apps/scraper/src/repositories/ProductRepository';
import { NaheedScraper } from '../apps/scraper/src/scrapers/stores/NaheedScraper';
import { AlFatahScraper } from '../apps/scraper/src/scrapers/stores/AlFatahScraper';
import { ScrapedProductSchemaType } from '../apps/scraper/src/types/scraperTypes';
import { createIndexedIngestionService } from './lib/indexed-ingestion';
import { enforceDbStorageGuardrail } from '../apps/scraper/src/scripts/crawl-checkpoint';
import {
  ensureExtendedCategories,
  loadCatalogMeta,
  resolveBrandName,
  sleep,
} from './lib/ingest-helpers';
import { resolveCanonicalCategorySlug } from './lib/batch-runner';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const DB_HARD_LIMIT_MB = 440;

async function fetchAll(supabase: any, table: string, select: string, orderCol: string | null = 'id'): Promise<any[]> {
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

async function run(): Promise<void> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');

  const supabase = createClient(supabaseUrl, supabaseKey);

  console.log('\n=================================================================');
  console.log('INCREMENT 8D — PHASE 3: ENRICHMENT, 5-STORE CROSS-MATCH & MATVIEW');
  console.log('=================================================================\n');

  const preStats = await enforceDbStorageGuardrail(supabase, 'Pre-Phase 3 Cross-Match 8D', DB_HARD_LIMIT_MB);
  if (process.argv.includes('--finalize-matview')) {
    await finalizeCrossmatchReport(supabase, preStats, {
      mode: 'finalize-matview',
      brandsFilled: null,
      categoriesFixed: null,
      productsActivated: null,
      productsDeactivated: null,
      passAAttempted: null,
      passAMerges: null,
      passBLiveMatches: null,
    });
    return;
  }

  await ensureExtendedCategories(supabase);

  const meta = await loadCatalogMeta(supabase);
  const { data: stores } = await supabase.from('stores').select('id, slug, name').eq('is_active', true);
  const storeBySlug = new Map((stores || []).map((s: any) => [s.slug, s]));
  const electronicsCat = meta.categoriesBySlug.get('electronics');

  // Step 1: Load catalog & reconcile is_active + brand_id + category_id
  const [prices, variants, products] = await Promise.all([
    fetchAll(supabase, 'prices', 'id, variant_id, store_id, price, original_price, shipping_fee, in_stock, product_url'),
    fetchAll(supabase, 'product_variants', 'id, product_id, model_number, gtin, ram_gb, storage_gb, color, is_active'),
    fetchAll(supabase, 'products', 'id, name, normalized_name, slug, brand_id, category_id, image_url, is_active'),
  ]);

  const variantIdsWithPrice = new Set<string>(prices.map((p: any) => p.variant_id));
  const variantById = new Map<string, any>(variants.map((v: any) => [v.id, v]));
  const variantsByProductId = new Map<string, any[]>();
  const productIdsWithPrice = new Set<string>();
  const firstOfferUrlByProductId = new Map<string, string>();
  const pricesByVariantId = new Map<string, any[]>();

  for (const v of variants) {
    if (!variantsByProductId.has(v.product_id)) variantsByProductId.set(v.product_id, []);
    variantsByProductId.get(v.product_id)!.push(v);
    if (variantIdsWithPrice.has(v.id)) {
      productIdsWithPrice.add(v.product_id);
    }
  }

  for (const pr of prices) {
    if (!pricesByVariantId.has(pr.variant_id)) pricesByVariantId.set(pr.variant_id, []);
    pricesByVariantId.get(pr.variant_id)!.push(pr);
    const v = variantById.get(pr.variant_id);
    if (v && !firstOfferUrlByProductId.has(v.product_id)) {
      firstOfferUrlByProductId.set(v.product_id, pr.product_url);
    }
  }

  const toActivateVariants = variants.filter((v) => variantIdsWithPrice.has(v.id) && !v.is_active).map((v) => v.id);
  const toDeactivateVariants = variants.filter((v) => !variantIdsWithPrice.has(v.id) && v.is_active).map((v) => v.id);
  for (let i = 0; i < toActivateVariants.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: true }).in('id', toActivateVariants.slice(i, i + 200));
  }
  for (let i = 0; i < toDeactivateVariants.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: false }).in('id', toDeactivateVariants.slice(i, i + 200));
  }
  console.log(`[RECONCILE] Variants activated=${toActivateVariants.length}, deactivated=${toDeactivateVariants.length}`);

  let brandsFilled = 0;
  let categoriesFixed = 0;
  let productsActivated = 0;
  let productsDeactivated = 0;

  const updateTasks: Array<{ id: string; updates: Record<string, any> }> = [];
  for (const p of products) {
    const hasPrice = productIdsWithPrice.has(p.id);
    const updates: Record<string, any> = {};

    if (hasPrice && !p.is_active) {
      updates.is_active = true;
      p.is_active = true;
      productsActivated++;
    } else if (!hasPrice && p.is_active) {
      updates.is_active = false;
      p.is_active = false;
      productsDeactivated++;
    }

    if (hasPrice) {
      if (!p.brand_id) {
        const brandName = resolveBrandName(p.name, null, meta);
        if (brandName) {
          const bObj = meta.brandsByLowerName.get(brandName.toLowerCase());
          if (bObj) {
            updates.brand_id = bObj.id;
            p.brand_id = bObj.id;
            brandsFilled++;
          }
        }
      }

      if (!p.category_id || (electronicsCat && p.category_id === electronicsCat.id)) {
        const offerUrl = firstOfferUrlByProductId.get(p.id) || null;
        const inferredSlug = resolveCanonicalCategorySlug(p.name, null, offerUrl, meta);
        const cObj = meta.categoriesBySlug.get(inferredSlug);
        if (cObj && cObj.id !== p.category_id) {
          updates.category_id = cObj.id;
          p.category_id = cObj.id;
          categoriesFixed++;
        }
      }

      const norm = normalizeProductName(p.name);
      if (norm && p.normalized_name !== norm) {
        updates.normalized_name = norm;
        p.normalized_name = norm;
      }
    }

    if (Object.keys(updates).length > 0) {
      updateTasks.push({ id: p.id, updates });
    }
  }

  let updCursor = 0;
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      while (true) {
        const i = updCursor++;
        if (i >= updateTasks.length) break;
        await supabase.from('products').update(updateTasks[i].updates).eq('id', updateTasks[i].id);
      }
    })
  );

  console.log(
    `[ENRICH] Products activated=${productsActivated}, deactivated=${productsDeactivated}, ` +
      `brands_filled=${brandsFilled}, categories_refined=${categoriesFixed}`
  );

  // Step 2: Build strict in-memory indexes for Pass A cross-store consolidation (`allowCreate = false`)
  const productById = new Map<string, any>();
  const productStoreSets = new Map<string, Set<string>>();
  const productRepPrice = new Map<string, number>();
  const existingPairSet = new Set<string>();

  for (const p of products) {
    if (p.is_active) productById.set(p.id, p);
  }
  for (const pr of prices) {
    existingPairSet.add(`${pr.variant_id}:${pr.store_id}`);
    const v = variantById.get(pr.variant_id);
    if (!v) continue;
    if (!productStoreSets.has(v.product_id)) productStoreSets.set(v.product_id, new Set());
    productStoreSets.get(v.product_id)!.add(pr.store_id);
    if (!productRepPrice.has(v.product_id)) {
      productRepPrice.set(v.product_id, Number(pr.price));
    }
  }

  const brandNameById = new Map<string, string>();
  const brandByNormName = new Map<string, any>();
  for (const b of meta.brandListDesc) {
    brandNameById.set(b.id, b.name);
    brandByNormName.set(normalizeProductName(b.name), b);
    brandByNormName.set(b.name.toLowerCase().trim(), b);
  }

  // Index ONLY branded active products into inverted token buckets scoped by brand_id
  const brandNormMap = new Map<string, Product[]>();
  const brandTokenMap = new Map<string, Map<string, Set<string>>>();
  const variantsByNormModel = new Map<string, Array<{ product: Product; variant: ProductVariant }>>();

  for (const p of products) {
    if (!p.is_active || !p.brand_id) continue;
    const norm = (p.normalized_name || normalizeProductName(p.name)).toLowerCase().trim();
    if (!norm) continue;

    const normKey = `${p.brand_id}:${norm}`;
    if (!brandNormMap.has(normKey)) brandNormMap.set(normKey, []);
    brandNormMap.get(normKey)!.push(p);

    if (!brandTokenMap.has(p.brand_id)) brandTokenMap.set(p.brand_id, new Map());
    const tMap = brandTokenMap.get(p.brand_id)!;
    for (const tok of norm.split(/\s+/)) {
      if (tok.length < 2) continue;
      if (!tMap.has(tok)) tMap.set(tok, new Set());
      tMap.get(tok)!.add(p.id);
    }

    for (const v of variantsByProductId.get(p.id) || []) {
      if (v.is_active && v.model_number) {
        const mk = normalizeModelNumber(v.model_number).toLowerCase().trim();
        if (mk) {
          if (!variantsByNormModel.has(mk)) variantsByNormModel.set(mk, []);
          variantsByNormModel.get(mk)!.push({ product: p, variant: v });
        }
      }
    }
  }

  // Evaluate single-store branded products against OTHER stores' products sharing exact same brand_id
  // Process smaller catalogs (Al-Fatah, Shophive, Naheed) first so they link cleanly into canonical multi-store/PriceOye/Telemart targets
  const storeOrderMap = new Map<string, number>([
    [storeBySlug.get('al-fatah')?.id || '', 1],
    [storeBySlug.get('shophive')?.id || '', 2],
    [storeBySlug.get('telemart')?.id || '', 3],
    [storeBySlug.get('naheed')?.id || '', 4],
    [storeBySlug.get('priceoye')?.id || '', 5],
  ]);

  const singleStoreCandidates = products
    .filter((p) => {
      if (!p.is_active || !p.brand_id) return false;
      const stSet = productStoreSets.get(p.id);
      if (!stSet || stSet.size !== 1) return false;
      const vars = (variantsByProductId.get(p.id) || []).filter((v) => v.is_active);
      return vars.length === 1 && (pricesByVariantId.get(vars[0].id) || []).length === 1;
    })
    .sort((a, b) => {
      const sa = Array.from(productStoreSets.get(a.id) || [])[0] || '';
      const sb = Array.from(productStoreSets.get(b.id) || [])[0] || '';
      return (storeOrderMap.get(sa) || 9) - (storeOrderMap.get(sb) || 9);
    });

  console.log(
    `\n[Pass A Cross-Match] Evaluating ${singleStoreCandidates.length} single-store branded products across all 5 stores using strict ProductMatcher...`
  );

  let passAMerges = 0;
  let passAAttempted = 0;
  const deactivatedIds = new Set<string>();

  for (const srcProd of singleStoreCandidates) {
    if (deactivatedIds.has(srcProd.id) || !productById.has(srcProd.id)) continue;
    const srcVar = (variantsByProductId.get(srcProd.id) || []).find((v) => v.is_active);
    if (!srcVar) continue;
    const srcPrice = (pricesByVariantId.get(srcVar.id) || [])[0];
    if (!srcPrice) continue;
    const srcStoreId = srcPrice.store_id;

    // Build genuine ScrapedProductSchemaType representation from real DB offer row
    const scrapedObj: ScrapedProductSchemaType = {
      storeSlug: 'naheed', // placeholder slug only for schema compliance
      sourceUrl: srcPrice.product_url,
      sourceIdentifier: srcVar.id,
      sourceIdentifierType: 'product_id',
      name: srcProd.name,
      brand: brandNameById.get(srcProd.brand_id) || null,
      modelNumber: srcVar.model_number || null,
      sku: null,
      gtin: null, // GTIN already matched in Tier 1
      description: null,
      imageUrl: srcProd.image_url || null,
      price: Number(srcPrice.price),
      originalPrice: srcPrice.original_price ? Number(srcPrice.original_price) : null,
      discountPercent: null,
      shippingFee: Number(srcPrice.shipping_fee || 0),
      inStock: Boolean(srcPrice.in_stock),
      stockCount: null,
      ramGb: srcVar.ram_gb ?? extractRamFromTitle(srcProd.name),
      storageGb: srcVar.storage_gb ?? extractStorageFromTitle(srcProd.name),
      color: srcVar.color || null,
    };

    const isEligibleTarget = (p: Product) => {
      if (p.id === srcProd.id || deactivatedIds.has(p.id) || !p.is_active) return false;
      if (p.brand_id !== srcProd.brand_id) return false;
      const tgtStores = productStoreSets.get(p.id);
      if (!tgtStores || tgtStores.has(srcStoreId)) return false;
      if (hasPackSizeConflict(srcProd.name, p.name)) return false;
      const pTarget = productRepPrice.get(p.id) || 0;
      const pSrc = Number(srcPrice.price);
      if (pTarget > 0 && pSrc > 0) {
        const ratio = Math.max(pTarget, pSrc) / Math.min(pTarget, pSrc);
        if (ratio > 3.5) return false;
      }
      return true;
    };

    // Instantiate ProductMatcher backed by scoped in-memory repository excluding self-product and same-store targets
    const matcher = new ProductMatcher();
    const scopedRepo: Partial<ProductRepository> & Record<string, any> = {
      getVariantByGtin: async () => null,
      getVariantByIdentifier: async () => null,
      getVariantByStoreUrl: async () => null,
      getVariantsByModelNumber: async (normModel: string) => {
        const list = variantsByNormModel.get(normModel.toLowerCase().trim()) || [];
        return list.filter((entry) => isEligibleTarget(entry.product));
      },
      getBrandByName: async (name: string) => {
        const b = meta.brandsByLowerName.get(name.trim().toLowerCase());
        return b ? { ...b, normalized_name: b.name.toLowerCase(), logo_url: null, created_at: '' } : null;
      },
      getBrandByNormalizedName: async (name: string) => {
        const key = name.trim().toLowerCase();
        const b = brandByNormName.get(key) || meta.brandsByLowerName.get(key);
        return b ? { ...b, normalized_name: normalizeProductName(b.name), logo_url: null, created_at: '' } : null;
      },
      fuzzySearchProduct: async (normName: string, brandId: string | null) => {
        if (!brandId) return null;
        const list = brandNormMap.get(`${brandId}:${normName.toLowerCase().trim()}`) || [];
        return list.find((p) => isEligibleTarget(p)) || null;
      },
      searchProductsByNameSimilarity: async (normName: string, brandId: string | null, limit = 20) => {
        if (!brandId) return [];
        const tMap = brandTokenMap.get(brandId);
        if (!tMap) return [];
        const tokens = normName
          .toLowerCase()
          .split(/\s+/)
          .filter((t) => t.length >= 2);
        const scores = new Map<string, number>();
        for (const tok of tokens) {
          const ids = tMap.get(tok);
          if (!ids) continue;
          const weight = /\d/.test(tok) ? 3 : 1;
          for (const pid of ids) {
            scores.set(pid, (scores.get(pid) || 0) + weight);
          }
        }
        return Array.from(scores.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([pid]) => productById.get(pid))
          .filter((p): p is Product => Boolean(p && isEligibleTarget(p)))
          .slice(0, limit);
      },
      getAllVariants: async (productId: string) =>
        (variantsByProductId.get(productId) || []).filter((v) => v.is_active),
      findVariantBySpecsNullSafe: async (
        productId: string,
        ramGb: number | null,
        storageGb: number | null,
        color: string | null,
        modelNumber: string | null
      ) => {
        const vars = (variantsByProductId.get(productId) || []).filter((v) => v.is_active);
        for (const v of vars) {
          if (
            specsCompatible(ramGb, v.ram_gb) &&
            specsCompatible(storageGb, v.storage_gb) &&
            specsCompatible(color, v.color) &&
            specsCompatible(modelNumber, v.model_number)
          ) {
            return v;
          }
        }
        for (const v of vars) {
          if (
            specsCompatible(ramGb, v.ram_gb) &&
            specsCompatible(storageGb, v.storage_gb) &&
            specsCompatible(modelNumber, v.model_number)
          ) {
            return v;
          }
        }
        for (const v of vars) {
          if (specsCompatible(ramGb, v.ram_gb) && specsCompatible(storageGb, v.storage_gb)) {
            return v;
          }
        }
        return null;
      },
      getVariantById: async (variantId: string) => variantById.get(variantId) || null,
      getProductById: async (productId: string) => productById.get(productId) || null,
    };
    (matcher as any).productRepo = scopedRepo;

    passAAttempted++;
    const matchRes = await matcher.match(scrapedObj, srcStoreId);
    if (matchRes.status !== 'matched' || !matchRes.variant || !matchRes.product) continue;

    // Require high-confidence cross-store consolidation
    const allowedMethods = new Set(['brand_model', 'exact_specs', 'strong_specs', 'fuzzy']);
    if (!matchRes.method || !allowedMethods.has(matchRes.method)) continue;
    if (matchRes.confidence < 0.85) continue;

    const targetVar = matchRes.variant;
    const targetProd = matchRes.product;
    const pairKey = `${targetVar.id}:${srcStoreId}`;
    if (existingPairSet.has(pairKey)) continue;

    // Persist cross-store move atomically enough via unique constraint guard
    const { error: moveErr } = await supabase
      .from('prices')
      .update({ variant_id: targetVar.id, updated_at: new Date().toISOString() })
      .eq('id', srcPrice.id);
    if (moveErr) continue;

    await supabase
      .from('price_history')
      .update({ variant_id: targetVar.id })
      .eq('variant_id', srcVar.id)
      .eq('store_id', srcStoreId);

    const { error: idErr } = await supabase
      .from('store_product_identifiers')
      .update({ variant_id: targetVar.id })
      .eq('variant_id', srcVar.id)
      .eq('store_id', srcStoreId);
    if (idErr) {
      await supabase
        .from('store_product_identifiers')
        .delete()
        .eq('variant_id', srcVar.id)
        .eq('store_id', srcStoreId);
    }

    await supabase.from('product_variants').update({ is_active: false }).eq('id', srcVar.id);
    await supabase.from('products').update({ is_active: false }).eq('id', srcProd.id);

    // Update in-memory state immediately so later candidates never hit stale records
    existingPairSet.delete(`${srcVar.id}:${srcStoreId}`);
    existingPairSet.add(pairKey);
    deactivatedIds.add(srcProd.id);
    srcProd.is_active = false;
    srcVar.is_active = false;
    if (!productStoreSets.has(targetProd.id)) productStoreSets.set(targetProd.id, new Set());
    productStoreSets.get(targetProd.id)!.add(srcStoreId);

    passAMerges++;
    if (passAMerges <= 30 || passAMerges % 100 === 0) {
      console.log(
        `  [Pass A Merge #${passAMerges}] "${srcProd.name.slice(0, 42)}" -> "${targetProd.name.slice(0, 42)}" ` +
          `(${matchRes.method}, conf=${matchRes.confidence.toFixed(2)})`
      );
    }
  }

  console.log(`[Pass A Complete] evaluated=${passAAttempted}, mergedCrossStore=${passAMerges}`);

  // Step 3: Pass B — Bounded Live Search across Naheed & Al-Fatah (allowCreate=false)
  const CROSSMATCH_LIMIT = parseInt(process.env.CROSSMATCH_LIMIT || '100', 10);
  const priorityBrandSlugs = new Set([
    'apple', 'samsung', 'xiaomi', 'infinix', 'tecno', 'vivo', 'oppo', 'realme', 'oneplus',
    'anker', 'soundcore', 'jbl', 'sony', 'hp', 'dell', 'lenovo', 'asus', 'acer', 'msi',
    'logitech', 'dawlance', 'haier', 'kenwood', 'philips', 'braun', 'audionic', 'ronin',
    'garnier', 'loreal', 'nivea', 'davidoff', 'calvin-klein', 'hugo-boss',
  ]);
  const brandIdToSlug = new Map<string, string>();
  for (const b of meta.brandListDesc) brandIdToSlug.set(b.id, b.slug);

  const liveTargets = products
    .filter((p) => {
      if (!p.is_active || deactivatedIds.has(p.id) || !p.brand_id) return false;
      const stCount = productStoreSets.get(p.id)?.size || 0;
      if (stCount !== 1) return false;
      const words = p.name.trim().split(/\s+/);
      return words.length >= 2 && words.length <= 7;
    })
    .sort((a, b) => {
      const aPrio = priorityBrandSlugs.has(brandIdToSlug.get(a.brand_id) || '') ? 1 : 0;
      const bPrio = priorityBrandSlugs.has(brandIdToSlug.get(b.brand_id) || '') ? 1 : 0;
      return bPrio - aPrio;
    })
    .slice(0, CROSSMATCH_LIMIT);

  const { ingestion } = await createIndexedIngestionService(supabase);
  const naheedScraper = new NaheedScraper();
  const alFatahScraper = new AlFatahScraper();
  const naheedId = storeBySlug.get('naheed')?.id;
  const alFatahId = storeBySlug.get('al-fatah')?.id;
  let passBLiveMatches = 0;

  console.log(`\n[Pass B Live Search] Searching ${liveTargets.length} targets on Naheed & Al-Fatah (allowCreate=false)...`);
  for (const prod of liveTargets) {
    const existingStoreSet = productStoreSets.get(prod.id) || new Set();
    const query = normalizeProductName(prod.name).split(' ').slice(0, 4).join(' ');
    if (query.length < 4) continue;

    if (naheedId && !existingStoreSet.has(naheedId)) {
      try {
        const items = await naheedScraper.searchProducts(query);
        for (const item of items.slice(0, 3)) {
          const res = await ingestion.ingest(item, naheedId, false, { allowCreate: false });
          if (res.action === 'updated_price' || res.action === 'validation_corrected') {
            passBLiveMatches++;
            break;
          }
        }
      } catch {}
    }

    if (alFatahId && !existingStoreSet.has(alFatahId)) {
      try {
        await sleep(300);
        const items = await alFatahScraper.searchProducts(query);
        for (const item of items.slice(0, 3)) {
          const res = await ingestion.ingest(item, alFatahId, false, { allowCreate: false });
          if (res.action === 'updated_price' || res.action === 'validation_corrected') {
            passBLiveMatches++;
            break;
          }
        }
      } catch {}
    }
  }

  console.log(`[Pass B Complete] liveCrossMatches=${passBLiveMatches}`);

  await finalizeCrossmatchReport(supabase, preStats, {
    mode: 'full',
    brandsFilled,
    categoriesFixed,
    productsActivated,
    productsDeactivated,
    passAAttempted,
    passAMerges,
    passBLiveMatches,
  });
}

async function finalizeCrossmatchReport(
  supabase: any,
  preStats: { databaseMb: number },
  passStats: Record<string, any>
): Promise<void> {
  // Step 4: Refresh product_search_summary materialized view & measure storage
  console.log('\n[MatView] Calling refresh_product_search_summary()...');
  const { error: mvErr } = await supabase.rpc('refresh_product_search_summary');
  if (mvErr) {
    throw new Error(`refresh_product_search_summary failed: ${mvErr.message}`);
  }
  console.log('[MatView] product_search_summary refreshed cleanly.');

  const postStats = await enforceDbStorageGuardrail(
    supabase,
    'Post-Phase 3 Cross-Match + MatView',
    DB_HARD_LIMIT_MB
  );

  // Final multi-store tally from live prices + variants
  const [finalVariants, finalPrices, finalActiveProds] = await Promise.all([
    fetchAll(supabase, 'product_variants', 'id, product_id, is_active'),
    fetchAll(supabase, 'prices', 'variant_id, store_id'),
    fetchAll(supabase, 'products', 'id, is_active'),
  ]);

  const fVarToProd = new Map<string, string>(finalVariants.map((v: any) => [v.id, v.product_id]));
  const fProdStores = new Map<string, Set<string>>();
  for (const pr of finalPrices) {
    const pid = fVarToProd.get(pr.variant_id);
    if (!pid) continue;
    if (!fProdStores.has(pid)) fProdStores.set(pid, new Set());
    fProdStores.get(pid)!.add(pr.store_id);
  }
  const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const p of finalActiveProds) {
    if (!p.is_active) continue;
    const cnt = fProdStores.get(p.id)?.size || 0;
    if (cnt >= 1) dist[Math.min(cnt, 5)] = (dist[Math.min(cnt, 5)] || 0) + 1;
  }

  const report = {
    generatedAt: new Date().toISOString(),
    ...passStats,
    multiStoreDistribution: dist,
    totalMultiStore2Plus: (dist[2] || 0) + (dist[3] || 0) + (dist[4] || 0) + (dist[5] || 0),
    dbBeforeMb: preStats.databaseMb,
    dbAfterMb: postStats.databaseMb,
    pctOfQuota: postStats.pctOfQuota,
  };

  const reportPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/8d-crossmatch-report.json');
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n-----------------------------------------------------------------');
  console.log('Phase 3 8D Summary:', JSON.stringify(report, null, 2));
  console.log('-----------------------------------------------------------------\n');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
