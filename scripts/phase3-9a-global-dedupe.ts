/**
 * Increment 9A — Phase 3: Universal Canonical Product Deduplication & 5-Store Merging
 *
 * Unifies duplicate listings & same-product cross-store variants using a guarded
 * 3-pass Union-Find engine across ALL active products in Supabase:
 *
 *   Pass 1 — Exact Canonical Title Duplicate Merge (brand-compatible or both null)
 *            Groups exact `normalized_name` matches and clean `buildCanonicalSignature`
 *            exact signatures with zero spec/pack/tonnage/family conflicts.
 *   Pass 2 — Deterministic Brand + Canonical Model-Code Merge
 *            Matches via `extractCanonicalModelCodes(title, brand)` across all 5 stores
 *            (e.g. Al-Fatah + Shophive + PriceOye Grey/White -> single Haier HSU-19HFAB product)
 *            while tolerating minor AC tonnage rounding (1.5T vs 1.6T) ONLY when model
 *            codes match identically and strictly isolating RAM/storage/screen/pack/tiers.
 *   Pass 3 — Brand + Sorted Core Token Set Merge (non-model-code items)
 *            High-precision Jaccard >= 0.88 on filler-stripped core tokens (>= 3 tokens),
 *            same explicit pack size presence, zero family/spec/price conflicts.
 *
 * Color variants from the same store (e.g. PriceOye HSU-19HFAB Grey vs White) are
 * placed cleanly as distinct color variants under the SAME canonical `product_id`,
 * while the lowest-price canonical variant unites multi-store offers side-by-side
 * with ZERO duplicate (variant_id, store_id) rows.
 */

import fs from 'fs';
import path from 'path';
import {
  buildCanonicalSignature,
  decodeHtmlEntities,
  extractAcTonnage,
  extractCanonicalModelCodes,
  extractColorSuffix,
  extractPackAndSizeSpec,
  extractRamFromTitle,
  extractScreenSizeInches,
  extractStorageFromTitle,
  hasAcTonnageConflict,
  hasPackSizeConflict,
  isConflictingProductFamily,
  normalizeProductName,
  specsCompatible,
} from '@pakprice/shared';
import { loadCatalogMeta, resolveBrandName } from './lib/ingest-helpers';
import { resolveCanonicalCategorySlug } from './lib/batch-runner';
import { createSupabaseAdmin, enforce9aStorageGuardrail } from './lib/phase2-9a-utils';

const DRY_RUN = process.argv.includes('--dry-run');

async function fetchAll(supabase: any, table: string, select: string): Promise<any[]> {
  const { count, error: cntErr } = await supabase
    .from(table)
    .select('id', { count: 'exact', head: true });
  if (cntErr) throw new Error(`Failed counting ${table}: ${cntErr.message}`);
  const total = count ?? 0;
  if (total === 0) return [];

  const PAGE = 1000;
  const numPages = Math.ceil(total / PAGE);
  const pages: any[][] = new Array(numPages);
  let cursor = 0;

  await Promise.all(
    Array.from({ length: Math.min(6, numPages) }, async () => {
      while (true) {
        const pageIdx = cursor++;
        if (pageIdx >= numPages) break;
        const from = pageIdx * PAGE;
        const to = from + PAGE - 1;
        let lastErr: any = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          const { data, error } = await supabase
            .from(table)
            .select(select)
            .order('id', { ascending: true })
            .range(from, to);
          if (!error) {
            pages[pageIdx] = data || [];
            lastErr = null;
            break;
          }
          lastErr = error;
          await new Promise((r) => setTimeout(r, 300 * attempt));
        }
        if (lastErr) throw new Error(`Failed reading ${table} [${from}..${to}]: ${lastErr.message}`);
      }
    })
  );

  // Guard against new rows inserted mid-scan beyond total
  const out: any[] = [];
  for (const chunk of pages) {
    if (chunk) out.push(...chunk);
  }
  return out;
}

interface ProdNode {
  index: number;
  product: any;
  brandId: string | null;
  brandName: string | null;
  categorySlug: string | null;
  normName: string;
  coreTokens: string[];
  coreTokenSet: Set<string>;
  signature: string;
  modelCodes: string[];
  ramGb: number | null;
  storageGb: number | null;
  acTonnage: number | null;
  screenSize: number | null;
  hasExplicitPack: boolean;
  color: string | null;
  storeIds: Set<string>;
  minPrice: number;
  maxPrice: number;
  variants: any[];
  prices: any[];
}

interface ComponentMeta {
  root: number;
  nodes: ProdNode[];
  brandId: string | null;
  brandName: string | null;
  ramValues: Set<number>;
  storageValues: Set<number>;
  modelCodes: Set<string>;
  storeIds: Set<string>;
  minPrice: number;
  maxPrice: number;
  hasExplicitPack: boolean;
  screenSizes: Set<number>;
}

const GENERIC_CATEGORY_SLUGS = new Set([
  'electronics',
  'general',
  'other',
  'uncategorized',
  'accessories',
]);

function jaccardSet(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) {
    if (b.has(x)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function buildVariantDisplayName(
  ramGb: number | null,
  storageGb: number | null,
  color: string | null
): string {
  const parts: string[] = [];
  if (ramGb != null) parts.push(`${ramGb}GB`);
  if (storageGb != null) {
    parts.push(storageGb >= 1024 ? `${Math.round((storageGb / 1024) * 10) / 10}TB` : `${storageGb}GB`);
  }
  if (color) parts.push(color);
  return parts.length > 0 ? parts.join(' / ') : 'Default';
}

function isBetterOffer(candidate: any, current: any): boolean {
  if (Boolean(candidate.in_stock) !== Boolean(current.in_stock)) {
    return Boolean(candidate.in_stock);
  }
  const candTime = new Date(candidate.updated_at || candidate.last_scraped_at || candidate.created_at || 0).getTime();
  const currTime = new Date(current.updated_at || current.last_scraped_at || current.created_at || 0).getTime();
  if (candTime !== currTime) return candTime > currTime;
  const candPrice = Number(candidate.price) || 0;
  const currPrice = Number(current.price) || 0;
  if (candPrice > 0 && currPrice > 0 && candPrice !== currPrice) {
    return candPrice < currPrice;
  }
  return false;
}

function hasRevisionNoiseTitle(name: string): boolean {
  return /\/[A-Za-z0-9()]{4,}/.test(name) || /\(\s*(?:W|Grey|Gray|White|Black|Silver|Blue|Red|Green|Gold)\s*\)(?:-|\s|$)/i.test(name);
}

function scoreSurvivorProduct(node: ProdNode): number {
  let score = 0;
  score += node.storeIds.size * 1000;
  score += node.variants.length * 40;
  if (!hasRevisionNoiseTitle(node.product.name)) score += 300;
  if (node.product.image_url && /^https?:\/\/.+\..+/.test(node.product.image_url)) score += 120;
  if (node.brandId) score += 80;
  if (node.categorySlug && !GENERIC_CATEGORY_SLUGS.has(node.categorySlug)) score += 60;
  // Prefer moderately descriptive canonical titles, penalize empty/noise
  score += Math.min(node.product.name.length, 90) * 0.5;
  return score;
}

async function safeUpdateVariantRef(
  supabase: any,
  table: string,
  oldVariantId: string,
  newVariantId: string,
  storeId?: string
): Promise<void> {
  let q = supabase.from(table).update({ variant_id: newVariantId }).eq('variant_id', oldVariantId);
  if (storeId) q = q.eq('store_id', storeId);
  const { error } = await q;
  if (error) {
    // Unique constraint conflict on target variant — clean up redundant source rows
    let dq = supabase.from(table).delete().eq('variant_id', oldVariantId);
    if (storeId) dq = dq.eq('store_id', storeId);
    await dq;
  }
}

async function main() {
  const startedAt = Date.now();
  const supabase = createSupabaseAdmin();
  console.log('=================================================================');
  console.log(`  PAKPRICE INCREMENT 9A — UNIVERSAL GLOBAL DEDUPE (${DRY_RUN ? 'DRY RUN' : 'LIVE'})`);
  console.log('=================================================================\n');

  const preStats = await enforce9aStorageGuardrail(supabase, 'Pre-Global-Dedupe 9A');
  console.log(`[Storage Pre-Check] ${preStats.databaseMb} MB / ${preStats.quotaMb} MB (${preStats.pctOfQuota}%)`);

  const meta = await loadCatalogMeta(supabase);
  const [stores, brands, categories, products, variants, prices] = await Promise.all([
    fetchAll(supabase, 'stores', 'id, name, slug, is_active, sort_order'),
    fetchAll(supabase, 'brands', 'id, name, slug'),
    fetchAll(supabase, 'categories', 'id, name, slug'),
    fetchAll(supabase, 'products', 'id, name, normalized_name, slug, brand_id, category_id, image_url, is_active, created_at, updated_at'),
    fetchAll(supabase, 'product_variants', 'id, product_id, name, normalized_name, ram_gb, storage_gb, color, model_number, is_active'),
    fetchAll(supabase, 'prices', 'id, variant_id, store_id, price, original_price, discount_percent, in_stock, product_url, updated_at, last_scraped_at, created_at'),
  ]);

  const activeStoreIds = new Set(stores.filter((s) => s.is_active).map((s) => s.id));
  const storeSlugById = new Map<string, string>(stores.map((s) => [s.id, s.slug]));
  const brandById = new Map<string, any>(brands.map((b) => [b.id, b]));
  const catById = new Map<string, any>(categories.map((c) => [c.id, c]));

  const variantsByProdId = new Map<string, any[]>();
  const variantById = new Map<string, any>();
  for (const v of variants) {
    variantById.set(v.id, v);
    if (!variantsByProdId.has(v.product_id)) variantsByProdId.set(v.product_id, []);
    variantsByProdId.get(v.product_id)!.push(v);
  }

  const pricesByVariantId = new Map<string, any[]>();
  for (const pr of prices) {
    if (!activeStoreIds.has(pr.store_id)) continue;
    if (!pricesByVariantId.has(pr.variant_id)) pricesByVariantId.set(pr.variant_id, []);
    pricesByVariantId.get(pr.variant_id)!.push(pr);
  }

  // Filter active priced products cleanly (track empty active products for Step 2 deactivation)
  const nodes: ProdNode[] = [];
  const emptyActiveProductIds: string[] = [];
  const emptyActiveVariantIds: string[] = [];
  let inferredBrandsPre = 0;

  for (const p of products) {
    const pVars = variantsByProdId.get(p.id) || [];
    const activeVarsWithOffers: any[] = [];
    const prodPrices: any[] = [];
    const storeIds = new Set<string>();
    const ramVals = new Set<number>();
    const stoVals = new Set<number>();

    for (const v of pVars) {
      const vp = pricesByVariantId.get(v.id) || [];
      if (vp.length > 0) {
        activeVarsWithOffers.push(v);
        for (const pr of vp) {
          prodPrices.push(pr);
          storeIds.add(pr.store_id);
        }
        if (v.ram_gb != null) ramVals.add(Number(v.ram_gb));
        if (v.storage_gb != null) stoVals.add(Number(v.storage_gb));
      } else if (v.is_active) {
        emptyActiveVariantIds.push(v.id);
      }
    }

    if (prodPrices.length === 0) {
      if (p.is_active) emptyActiveProductIds.push(p.id);
      continue;
    }

    // Resolve missing brand_id cleanly from title before indexing
    let resolvedBrandId: string | null = p.brand_id || null;
    let resolvedBrandName: string | null = resolvedBrandId ? brandById.get(resolvedBrandId)?.name || null : null;
    if (!resolvedBrandId) {
      const bName = resolveBrandName(p.name, null, meta);
      const bObj = bName ? meta.brandsByLowerName.get(bName.toLowerCase()) : null;
      if (bObj) {
        resolvedBrandId = bObj.id;
        resolvedBrandName = bObj.name;
        inferredBrandsPre++;
      }
    }

    const catSlug = p.category_id ? catById.get(p.category_id)?.slug || null : null;
    const normName = normalizeProductName(decodeHtmlEntities(p.name)) || p.normalized_name || '';
    const sig = buildCanonicalSignature(p.name, resolvedBrandName, catSlug);
    const modelCodes = extractCanonicalModelCodes(p.name, resolvedBrandName);
    const acTonnage = extractAcTonnage(p.name);
    const exRam = ramVals.size === 1 ? Array.from(ramVals)[0] : ramVals.size === 0 ? extractRamFromTitle(p.name) : null;
    const exSto = stoVals.size === 1 ? Array.from(stoVals)[0] : stoVals.size === 0 ? extractStorageFromTitle(p.name) : null;
    const pack = extractPackAndSizeSpec(p.name);
    const hasExplicitPack =
      pack.volumeMl !== null ||
      pack.weightG !== null ||
      pack.oz !== null ||
      pack.packCount !== null;
    const priceNums = prodPrices.map((x) => Number(x.price)).filter((n) => n > 0);
    const minPrice = priceNums.length > 0 ? Math.min(...priceNums) : 0;
    const maxPrice = priceNums.length > 0 ? Math.max(...priceNums) : 0;

    nodes.push({
      index: nodes.length,
      product: p,
      brandId: resolvedBrandId,
      brandName: resolvedBrandName,
      categorySlug: catSlug,
      normName,
      coreTokens: sig.coreTokens,
      coreTokenSet: new Set(sig.coreTokens),
      signature: sig.signature,
      modelCodes,
      ramGb: exRam,
      storageGb: exSto,
      acTonnage,
      screenSize: extractScreenSizeInches(p.name),
      hasExplicitPack,
      color: extractColorSuffix(p.name) || activeVarsWithOffers[0]?.color || null,
      storeIds,
      minPrice,
      maxPrice,
      variants: activeVarsWithOffers,
      prices: prodPrices,
    });
  }

  // Baseline duplicate diagnostics
  const preDupByBrandNorm = new Map<string, number>();
  const distBefore: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let preMultiStoreCount = 0;
  for (const n of nodes) {
    const sc = Math.min(n.storeIds.size, 5);
    if (sc >= 1) distBefore[sc] = (distBefore[sc] || 0) + 1;
    if (n.storeIds.size >= 2) preMultiStoreCount++;
    if (n.normName) {
      const k1 = `${n.brandId || 'null'}::${n.normName}`;
      preDupByBrandNorm.set(k1, (preDupByBrandNorm.get(k1) || 0) + 1);
    }
  }
  const preExactBrandNormGroups = Array.from(preDupByBrandNorm.values()).filter((c) => c > 1).length;
  const preExactBrandNormExcess = Array.from(preDupByBrandNorm.values()).reduce((s, c) => s + Math.max(0, c - 1), 0);

  console.log(
    `[Catalog Loaded] activePricedProducts=${nodes.length}, emptyActiveProducts=${emptyActiveProductIds.length}, ` +
      `inferredBrandsPre=${inferredBrandsPre}, preMultiStore=${preMultiStoreCount} ` +
      `(2s=${distBefore[2]}, 3s=${distBefore[3]}, 4s=${distBefore[4]}, 5s=${distBefore[5]}), ` +
      `exactBrandNormDupGroups=${preExactBrandNormGroups} (excess=${preExactBrandNormExcess})`
  );

  // Disjoint-Set (Union-Find) with component metadata
  const parent = new Int32Array(nodes.length);
  const compByRoot = new Map<number, ComponentMeta>();

  for (let i = 0; i < nodes.length; i++) {
    parent[i] = i;
    const n = nodes[i];
    const ramValues = new Set<number>();
    const storageValues = new Set<number>();
    if (n.ramGb != null) ramValues.add(n.ramGb);
    if (n.storageGb != null) storageValues.add(n.storageGb);
    for (const v of n.variants) {
      if (v.ram_gb != null) ramValues.add(Number(v.ram_gb));
      if (v.storage_gb != null) storageValues.add(Number(v.storage_gb));
    }
    const screenSizes = new Set<number>();
    if (n.screenSize != null) screenSizes.add(n.screenSize);

    compByRoot.set(i, {
      root: i,
      nodes: [n],
      brandId: n.brandId,
      brandName: n.brandName,
      ramValues,
      storageValues,
      modelCodes: new Set(n.modelCodes),
      storeIds: new Set(n.storeIds),
      minPrice: n.minPrice,
      maxPrice: n.maxPrice,
      hasExplicitPack: n.hasExplicitPack,
      screenSizes,
    });
  }

  function find(x: number): number {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }

  type MergePassMode = 'exact_title' | 'model_code' | 'sorted_tokens';

  function setsCompatible(a: Set<number>, b: Set<number>): boolean {
    if (a.size === 0 || b.size === 0) return true;
    // Strict spec isolation: cannot mix distinct explicit RAM/Storage tiers across merged products
    if (a.size !== 1 || b.size !== 1) return false;
    const va = Array.from(a)[0];
    const vb = Array.from(b)[0];
    return va === vb;
  }

  function canMergeComponents(rA: number, rB: number, mode: MergePassMode): boolean {
    if (rA === rB) return false;
    const cA = compByRoot.get(rA)!;
    const cB = compByRoot.get(rB)!;

    // 1. Brand isolation
    if (mode === 'exact_title') {
      if (cA.brandId && cB.brandId && cA.brandId !== cB.brandId) return false;
    } else {
      if (!cA.brandId || !cB.brandId || cA.brandId !== cB.brandId) return false;
    }

    // 2. Strict RAM & Storage isolation (Pass 2/3 require matching explicit tier count too so Galaxy S25 Ultra doesn't swallow 1TB tier)
    if (!setsCompatible(cA.ramValues, cB.ramValues)) return false;
    if (!setsCompatible(cA.storageValues, cB.storageValues)) return false;
    if (mode !== 'exact_title' && (cA.ramValues.size !== cB.ramValues.size || cA.storageValues.size !== cB.storageValues.size)) {
      return false;
    }

    // Prevent mixing multi-spec un-annotated listings in Pass 2/3 when explicit pack differs
    if (mode === 'sorted_tokens' && cA.hasExplicitPack !== cB.hasExplicitPack) return false;

    // 3. Screen size set isolation
    if (cA.screenSizes.size > 0 && cB.screenSizes.size > 0) {
      for (const sA of cA.screenSizes) {
        for (const sB of cB.screenSizes) {
          if (Math.abs(sA - sB) >= 1) return false;
        }
      }
    }

    // 4. Price outlier protection
    const minP = Math.min(cA.minPrice || Infinity, cB.minPrice || Infinity);
    const maxP = Math.max(cA.maxPrice || 0, cB.maxPrice || 0);
    if (minP < Infinity && maxP > 0 && minP > 0) {
      const ratio = maxP / minP;
      const limit = mode === 'sorted_tokens' ? 2.2 : 3.5;
      if (ratio > limit) return false;
    }

    // 5. Pairwise product-family, pack-size, tonnage, and accessory checks (zero transitivity poisoning)
    for (const nA of cA.nodes) {
      for (const nB of cB.nodes) {
        if (hasPackSizeConflict(nA.product.name, nB.product.name)) return false;
        if (isConflictingProductFamily(nA.product.name, nB.product.name)) return false;
        if (hasAcTonnageConflict(nA.product.name, nB.product.name, cA.brandName || cB.brandName)) return false;

        // If a cluster already involves > 1 distinct specs in variants, verify specsCompatible
        if (!specsCompatible(nA.ramGb, nB.ramGb)) return false;
        if (!specsCompatible(nA.storageGb, nB.storageGb)) return false;
      }
    }

    return true;
  }

  const mergeStats = { exactTitle: 0, exactSig: 0, modelCode: 0, sortedTokens: 0 };
  const sampleLogs: Record<string, string[]> = {
    exactTitle: [],
    exactSig: [],
    modelCode: [],
    sortedTokens: [],
  };

  function tryUnion(i: number, j: number, mode: MergePassMode, bucket: keyof typeof mergeStats): boolean {
    const rA = find(i);
    const rB = find(j);
    if (rA === rB) return false;
    if (!canMergeComponents(rA, rB, mode)) return false;

    const cA = compByRoot.get(rA)!;
    const cB = compByRoot.get(rB)!;
    const [keepRoot, dropRoot, keepComp, dropComp] =
      cA.nodes.length >= cB.nodes.length ? [rA, rB, cA, cB] : [rB, rA, cB, cA];

    parent[dropRoot] = keepRoot;
    keepComp.nodes.push(...dropComp.nodes);
    if (!keepComp.brandId && dropComp.brandId) {
      keepComp.brandId = dropComp.brandId;
      keepComp.brandName = dropComp.brandName;
    }
    for (const v of dropComp.ramValues) keepComp.ramValues.add(v);
    for (const v of dropComp.storageValues) keepComp.storageValues.add(v);
    for (const m of dropComp.modelCodes) keepComp.modelCodes.add(m);
    for (const s of dropComp.storeIds) keepComp.storeIds.add(s);
    for (const sc of dropComp.screenSizes) keepComp.screenSizes.add(sc);
    if (dropComp.minPrice > 0) {
      keepComp.minPrice = keepComp.minPrice > 0 ? Math.min(keepComp.minPrice, dropComp.minPrice) : dropComp.minPrice;
    }
    if (dropComp.maxPrice > keepComp.maxPrice) keepComp.maxPrice = dropComp.maxPrice;
    keepComp.hasExplicitPack = keepComp.hasExplicitPack || dropComp.hasExplicitPack;
    compByRoot.delete(dropRoot);

    mergeStats[bucket]++;
    if (sampleLogs[bucket].length < 20) {
      sampleLogs[bucket].push(
        `"${nodes[i].product.name.slice(0, 52)}" <-> "${nodes[j].product.name.slice(0, 52)}"`
      );
    }
    return true;
  }

  // ── PASS 1A: Exact normalized_name duplicates (handles null-brand & exact same title) ──
  const byNormName = new Map<string, number[]>();
  for (const n of nodes) {
    if (!n.normName || n.normName.length < 3) continue;
    if (!byNormName.has(n.normName)) byNormName.set(n.normName, []);
    byNormName.get(n.normName)!.push(n.index);
  }
  for (const idxs of byNormName.values()) {
    if (idxs.length < 2) continue;
    for (let k = 1; k < idxs.length; k++) {
      // Compare against every earlier member in bucket so differing brands split cleanly into separate components
      for (let prev = 0; prev < k; prev++) {
        if (tryUnion(idxs[prev], idxs[k], 'exact_title', 'exactTitle')) break;
      }
    }
  }

  // ── PASS 1B: Brand + Exact Canonical Signature (same core sorted tokens, zero filler diffs) ──
  const byBrandSig = new Map<string, number[]>();
  for (const n of nodes) {
    if (!n.brandId || n.coreTokens.length < 2 || !n.signature) continue;
    const key = `${n.brandId}::${n.signature}`;
    if (!byBrandSig.has(key)) byBrandSig.set(key, []);
    byBrandSig.get(key)!.push(n.index);
  }
  for (const idxs of byBrandSig.values()) {
    if (idxs.length < 2) continue;
    for (let k = 1; k < idxs.length; k++) {
      for (let prev = 0; prev < k; prev++) {
        if (tryUnion(idxs[prev], idxs[k], 'exact_title', 'exactSig')) break;
      }
    }
  }

  // ── PASS 2: Brand + Deterministic Canonical Model Code Merge ──
  // Build `(brandId::modelCode)` buckets; also guard against merging when multiple distinct
  // RAM/storage configs exist on the same model code and one item lacks explicit RAM/storage.
  const byBrandModel = new Map<string, number[]>();
  for (const n of nodes) {
    if (!n.brandId || n.modelCodes.length === 0) continue;
    for (const mc of n.modelCodes) {
      const key = `${n.brandId}::${mc}`;
      if (!byBrandModel.has(key)) byBrandModel.set(key, []);
      byBrandModel.get(key)!.push(n.index);
    }
  }

  for (const [key, rawIdxs] of byBrandModel.entries()) {
    const uniqueIdxs = Array.from(new Set(rawIdxs));
    if (uniqueIdxs.length < 2) continue;

    // Detect if this model-code family has >1 distinct known (ram, storage) configurations
    const distinctSpecs = new Set<string>();
    for (const idx of uniqueIdxs) {
      const n = nodes[idx];
      if (n.ramGb != null || n.storageGb != null) {
        distinctSpecs.add(`${n.ramGb ?? '*'}:${n.storageGb ?? '*'}`);
      }
    }
    const ambiguousSpecFamily = distinctSpecs.size > 1;
    const mc = key.split('::')[1] || '';

    for (let a = 0; a < uniqueIdxs.length; a++) {
      for (let b = a + 1; b < uniqueIdxs.length; b++) {
        const i = uniqueIdxs[a];
        const j = uniqueIdxs[b];
        if (find(i) === find(j)) continue;
        const nA = nodes[i];
        const nB = nodes[j];

        // Avoid merging multi-SKU variety/assortment titles (listing 4+ distinct SKUs) into a single-SKU item
        if ((nA.modelCodes.length >= 4) !== (nB.modelCodes.length >= 4)) continue;

        // If model code has multiple storage/RAM tiers, never auto-merge an un-specced item into an explicit tier
        if (ambiguousSpecFamily) {
          const specKnownA = nA.ramGb != null || nA.storageGb != null;
          const specKnownB = nB.ramGb != null || nB.storageGb != null;
          if (specKnownA !== specKnownB) continue;
        }

        // For shorter model codes (< 6 chars), require at least one shared non-model core token OR high overlap
        if (mc.length < 6) {
          const extraA = new Set(nA.coreTokens.filter((t) => !nA.modelCodes.includes(t)));
          const extraB = new Set(nB.coreTokens.filter((t) => !nB.modelCodes.includes(t)));
          let sharedExtra = false;
          for (const t of extraA) {
            if (extraB.has(t)) {
              sharedExtra = true;
              break;
            }
          }
          if (!sharedExtra && jaccardSet(nA.coreTokenSet, nB.coreTokenSet) < 0.35) continue;
        }

        tryUnion(i, j, 'model_code', 'modelCode');
      }
    }
  }

  // ── PASS 3: Brand + Sorted Core Token Set Merge (non-model-code products only) ──
  const brandTokenIndex = new Map<string, Map<string, number[]>>();
  for (const n of nodes) {
    if (!n.brandId || n.modelCodes.length > 0 || n.coreTokens.length < 3) continue;
    if (!brandTokenIndex.has(n.brandId)) brandTokenIndex.set(n.brandId, new Map());
    const tMap = brandTokenIndex.get(n.brandId)!;
    for (const tok of n.coreTokenSet) {
      if (tok.length < 3) continue;
      if (!tMap.has(tok)) tMap.set(tok, []);
      tMap.get(tok)!.push(n.index);
    }
  }

  for (const nA of nodes) {
    if (!nA.brandId || nA.modelCodes.length > 0 || nA.coreTokens.length < 3) continue;
    const tMap = brandTokenIndex.get(nA.brandId);
    if (!tMap) continue;

    // Intersect posting counts >= 3 tokens
    const counts = new Map<number, number>();
    for (const tok of nA.coreTokenSet) {
      if (tok.length < 3) continue;
      const list = tMap.get(tok);
      if (!list || list.length > 120) continue; // skip ultra-high-frequency words
      for (const j of list) {
        if (j <= nA.index) continue;
        counts.set(j, (counts.get(j) || 0) + 1);
      }
    }

    for (const [j, shared] of counts.entries()) {
      if (shared < 3) continue;
      const nB = nodes[j];
      const jac = jaccardSet(nA.coreTokenSet, nB.coreTokenSet);
      // Require strict 100% sorted core-token equality (no extra flanker/flavor tokens like Intense/Escape/Skincare)
      if (jac < 0.999) continue;
      tryUnion(nA.index, j, 'sorted_tokens', 'sortedTokens');
    }
  }

  // Collect final multi-product clusters
  const multiClusters = Array.from(compByRoot.values()).filter((c) => c.nodes.length >= 2);
  let totalExcessProducts = 0;
  const distAfter: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const comp of compByRoot.values()) {
    totalExcessProducts += comp.nodes.length - 1;
    const sc = Math.min(comp.storeIds.size, 5);
    if (sc >= 1) distAfter[sc] = (distAfter[sc] || 0) + 1;
  }
  const postMultiStoreCount = (distAfter[2] || 0) + (distAfter[3] || 0) + (distAfter[4] || 0) + (distAfter[5] || 0);

  console.log('\n[Union-Find Plan Summary]');
  console.log(`  Pass 1A (Exact Normalized Title) : ${mergeStats.exactTitle} unions`);
  console.log(`  Pass 1B (Exact Brand Signature)  : ${mergeStats.exactSig} unions`);
  console.log(`  Pass 2  (Brand + Model Code)     : ${mergeStats.modelCode} unions`);
  console.log(`  Pass 3  (Brand + Sorted Tokens)  : ${mergeStats.sortedTokens} unions`);
  console.log(`  Multi-Product Clusters to Merge  : ${multiClusters.length} clusters (-${totalExcessProducts} duplicate products)`);
  console.log(`  Projected Active Products        : ${nodes.length} -> ${compByRoot.size}`);
  console.log(
    `  Projected Multi-Store (2+)       : ${preMultiStoreCount} -> ${postMultiStoreCount} ` +
      `(2s=${distAfter[2]}, 3s=${distAfter[3]}, 4s=${distAfter[4]}, 5s=${distAfter[5]})`
  );

  for (const [k, list] of Object.entries(sampleLogs)) {
    if (list.length === 0) continue;
    console.log(`\n  Sample [${k}] (up to 15):`);
    for (const line of list.slice(0, 15)) console.log(`    - ${line}`);
  }

  // Verify User Live Examples in Union-Find Result
  console.log('\n[User Live Examples Cluster Preview]');
  for (const [label, re] of [
    ['19hfab', /19hfab/i],
    ['43s51k', /43s51k/i],
    ['43s80', /43s80|h43s80/i],
    ['Tab S11 Ultra', /s11\s*ultra/i],
  ] as Array<[string, RegExp]>) {
    const matchedComps = Array.from(compByRoot.values()).filter((c) => c.nodes.some((n) => re.test(n.product.name)));
    console.log(`  ${label}: ${matchedComps.length} cluster(s)`);
    for (const c of matchedComps) {
      const slugs = Array.from(c.storeIds).map((id) => storeSlugById.get(id)).join(', ');
      const titles = c.nodes.map((n) => `"${n.product.name}"`).join(' + ');
      console.log(`    -> stores=[${slugs}] (${c.nodes.length} rows): ${titles}`);
    }
  }

  if (DRY_RUN) {
    console.log('\n[DRY RUN] Exiting before writing to Supabase.');
    return;
  }

  // ── Apply Merges to Supabase ──
  // ── Apply Merges to Supabase (parallel disjoint components + bulk deactivation) ──
  console.log('\nApplying cluster merges to Supabase...');
  const [{ count: alertCount }, { count: favCount }] = await Promise.all([
    supabase.from('price_alerts').select('id', { count: 'exact', head: true }),
    supabase.from('favorites').select('id', { count: 'exact', head: true }),
  ]);
  const hasAlerts = (alertCount ?? 0) > 0;
  const hasFavs = (favCount ?? 0) > 0;
  console.log(`[Table Check] price_alerts=${alertCount ?? 0}, favorites=${favCount ?? 0}`);

  let clustersApplied = 0;
  let pricesMoved = 0;
  let duplicateOffersRemoved = 0;
  let reparentedColorVariants = 0;
  let titlesCleaned = 0;
  let productsDeactivated = 0;
  const pendingDeactivateVarIds: string[] = [];
  const pendingDeactivateProdIds: string[] = [];

  const moveAuxRefs = async (oldVarId: string, newVarId: string, storeId: string) => {
    const ops: Promise<void>[] = [
      safeUpdateVariantRef(supabase, 'price_history', oldVarId, newVarId, storeId),
      safeUpdateVariantRef(supabase, 'store_product_identifiers', oldVarId, newVarId, storeId),
    ];
    if (hasAlerts) ops.push(safeUpdateVariantRef(supabase, 'price_alerts', oldVarId, newVarId));
    if (hasFavs) ops.push(safeUpdateVariantRef(supabase, 'favorites', oldVarId, newVarId));
    await Promise.all(ops);
  };

  let clusterCursor = 0;
  const CONCURRENCY = 10;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (true) {
        const idx = clusterCursor++;
        if (idx >= multiClusters.length) break;
        const comp = multiClusters[idx];

        // Choose surviving canonical product
        const sortedNodes = [...comp.nodes].sort((a, b) => scoreSurvivorProduct(b) - scoreSurvivorProduct(a));
        const targetNode = sortedNodes[0];
        const targetProd = targetNode.product;

        // Pick best primary existing variant of targetProd (prefer most offers, Default/null color, existing cheapest)
        const targetVarsSorted = [...targetNode.variants].sort((a, b) => {
          const cntDiff = (pricesByVariantId.get(b.id)?.length || 0) - (pricesByVariantId.get(a.id)?.length || 0);
          if (cntDiff !== 0) return cntDiff;
          return (a.color ? 1 : 0) - (b.color ? 1 : 0);
        });
        const targetMainVar = targetVarsSorted[0];
        if (!targetMainVar) continue;

        // Track current offers & colors on targetMainVar and secondary variants under targetProd
        const variantOffersByStore = new Map<string, Map<string, { priceRow: any; originColor: string | null }>>();
        const allTargetVars = new Map<string, any>();

        for (const v of targetNode.variants) {
          allTargetVars.set(v.id, v);
          const sMap = new Map<string, { priceRow: any; originColor: string | null }>();
          for (const pr of pricesByVariantId.get(v.id) || []) {
            const originCol = extractColorSuffix(targetProd.name) || v.color || null;
            sMap.set(pr.store_id, { priceRow: pr, originColor: originCol });
          }
          variantOffersByStore.set(v.id, sMap);
        }

        // Track distinct colors merged in this component so revision-noise title can be cleaned safely
        const colorsSeen = new Set<string>();
        if (targetNode.color) colorsSeen.add(targetNode.color.toLowerCase());
        for (const n of sortedNodes.slice(1)) {
          if (n.color) colorsSeen.add(n.color.toLowerCase());
        }

        // Process every other node in component into targetProd
        for (const srcNode of sortedNodes.slice(1)) {
          const srcProd = srcNode.product;
          const srcColor = srcNode.color;

          for (const srcVar of srcNode.variants) {
            const srcPrices = pricesByVariantId.get(srcVar.id) || [];
            let reParentedWholeVar = false;

            for (const srcPrice of srcPrices) {
              const storeId = srcPrice.store_id;
              const mainMap = variantOffersByStore.get(targetMainVar.id)!;
              const existingOnMain = mainMap.get(storeId);

              if (!existingOnMain) {
                const { error: moveErr } = await supabase
                  .from('prices')
                  .update({ variant_id: targetMainVar.id, updated_at: new Date().toISOString() })
                  .eq('id', srcPrice.id);
                if (!moveErr) {
                  mainMap.set(storeId, { priceRow: { ...srcPrice, variant_id: targetMainVar.id }, originColor: srcColor });
                  await moveAuxRefs(srcVar.id, targetMainVar.id, storeId);
                  pricesMoved++;
                } else {
                  console.warn(`  [WARN move] price ${srcPrice.id} -> ${targetMainVar.id}: ${moveErr.message}`);
                }
              } else {
                const inColor = srcColor || srcVar.color || null;
                const exColor = existingOnMain.originColor || targetMainVar.color || null;
                const isDistinctColor =
                  Boolean(inColor) &&
                  (!exColor || inColor!.toLowerCase() !== exColor.toLowerCase());

                if (isDistinctColor) {
                  let placedVar: any = null;
                  for (const [vid, vObj] of allTargetVars.entries()) {
                    if (vid === targetMainVar.id) continue;
                    const vMap = variantOffersByStore.get(vid)!;
                    if (!vMap.has(storeId) && (!vObj.color || vObj.color.toLowerCase() === inColor!.toLowerCase())) {
                      placedVar = vObj;
                      break;
                    }
                  }

                  if (placedVar) {
                    const { error: mvErr } = await supabase
                      .from('prices')
                      .update({ variant_id: placedVar.id, updated_at: new Date().toISOString() })
                      .eq('id', srcPrice.id);
                    if (!mvErr) {
                      variantOffersByStore.get(placedVar.id)!.set(storeId, {
                        priceRow: { ...srcPrice, variant_id: placedVar.id },
                        originColor: inColor,
                      });
                      await moveAuxRefs(srcVar.id, placedVar.id, storeId);
                      pricesMoved++;
                    }
                  } else if (srcPrices.length === 1 && !reParentedWholeVar) {
                    const vName = buildVariantDisplayName(
                      srcVar.ram_gb ?? targetMainVar.ram_gb,
                      srcVar.storage_gb ?? targetMainVar.storage_gb,
                      inColor
                    );
                    const { error: repErr } = await supabase
                      .from('product_variants')
                      .update({
                        product_id: targetProd.id,
                        color: inColor,
                        name: vName,
                        is_active: true,
                      })
                      .eq('id', srcVar.id);
                    if (!repErr) {
                      reParentedWholeVar = true;
                      allTargetVars.set(srcVar.id, { ...srcVar, product_id: targetProd.id, color: inColor, name: vName });
                      const sMap = new Map<string, { priceRow: any; originColor: string | null }>();
                      sMap.set(storeId, { priceRow: srcPrice, originColor: inColor });
                      variantOffersByStore.set(srcVar.id, sMap);
                      reparentedColorVariants++;
                    }
                  } else {
                    const vName = buildVariantDisplayName(
                      srcVar.ram_gb ?? targetMainVar.ram_gb,
                      srcVar.storage_gb ?? targetMainVar.storage_gb,
                      inColor
                    );
                    let existingColorVar: any = null;
                    for (const vObj of allTargetVars.values()) {
                      if (vObj.color && vObj.color.toLowerCase() === inColor!.toLowerCase()) {
                        existingColorVar = vObj;
                        break;
                      }
                    }
                    if (!existingColorVar) {
                      const ramVal = srcVar.ram_gb ?? targetMainVar.ram_gb;
                      const stoVal = srcVar.storage_gb ?? targetMainVar.storage_gb;
                      const { data: createdVar, error: cvErr } = await supabase
                        .from('product_variants')
                        .insert({
                          product_id: targetProd.id,
                          name: vName,
                          normalized_name: [ramVal ? `${ramVal}gb` : null, stoVal ? `${stoVal}gb` : null, inColor?.toLowerCase()]
                            .filter(Boolean)
                            .join(' '),
                          ram_gb: ramVal,
                          storage_gb: stoVal,
                          color: inColor,
                          is_active: true,
                        })
                        .select()
                        .single();
                      if (!cvErr && createdVar) {
                        existingColorVar = createdVar;
                        allTargetVars.set(createdVar.id, createdVar);
                        variantOffersByStore.set(createdVar.id, new Map());
                        reparentedColorVariants++;
                      }
                    }
                    if (existingColorVar) {
                      const targetVMap = variantOffersByStore.get(existingColorVar.id)!;
                      const dupOnColorVar = targetVMap.get(storeId);
                      if (!dupOnColorVar) {
                        const { error: mvErr } = await supabase
                          .from('prices')
                          .update({ variant_id: existingColorVar.id, updated_at: new Date().toISOString() })
                          .eq('id', srcPrice.id);
                        if (!mvErr) {
                          targetVMap.set(storeId, {
                            priceRow: { ...srcPrice, variant_id: existingColorVar.id },
                            originColor: inColor,
                          });
                          await moveAuxRefs(srcVar.id, existingColorVar.id, storeId);
                          pricesMoved++;
                        }
                      } else {
                        if (isBetterOffer(srcPrice, dupOnColorVar.priceRow)) {
                          await supabase
                            .from('prices')
                            .update({
                              price: srcPrice.price,
                              original_price: srcPrice.original_price,
                              discount_percent: srcPrice.discount_percent,
                              in_stock: srcPrice.in_stock,
                              product_url: srcPrice.product_url,
                              updated_at: new Date().toISOString(),
                              last_scraped_at: srcPrice.last_scraped_at || new Date().toISOString(),
                            })
                            .eq('id', dupOnColorVar.priceRow.id);
                          dupOnColorVar.priceRow = { ...dupOnColorVar.priceRow, ...srcPrice };
                        }
                        await moveAuxRefs(srcVar.id, existingColorVar.id, storeId);
                        await supabase.from('prices').delete().eq('id', srcPrice.id);
                        duplicateOffersRemoved++;
                      }
                    }
                  }
                } else {
                  const winnerIsIncoming = isBetterOffer(srcPrice, existingOnMain.priceRow);
                  if (winnerIsIncoming) {
                    await supabase
                      .from('prices')
                      .update({
                        price: srcPrice.price,
                        original_price: srcPrice.original_price,
                        discount_percent: srcPrice.discount_percent,
                        in_stock: srcPrice.in_stock,
                        product_url: srcPrice.product_url,
                        updated_at: new Date().toISOString(),
                        last_scraped_at: srcPrice.last_scraped_at || new Date().toISOString(),
                      })
                      .eq('id', existingOnMain.priceRow.id);
                    existingOnMain.priceRow = { ...existingOnMain.priceRow, ...srcPrice };
                  }
                  await moveAuxRefs(srcVar.id, targetMainVar.id, storeId);
                  await supabase.from('prices').delete().eq('id', srcPrice.id);
                  duplicateOffersRemoved++;
                }
              }
            }

            if (!reParentedWholeVar) {
              pendingDeactivateVarIds.push(srcVar.id);
            }
          }

          pendingDeactivateProdIds.push(srcProd.id);
          productsDeactivated++;
        }

        // Enrich survivor metadata
        const prodPatch: Record<string, any> = {};
        if (hasRevisionNoiseTitle(targetProd.name) && (colorsSeen.size >= 2 || sortedNodes.some((n) => !hasRevisionNoiseTitle(n.product.name)))) {
          const cleaner = sortedNodes.find((n) => !hasRevisionNoiseTitle(n.product.name));
          if (cleaner) {
            prodPatch.name = cleaner.product.name;
            prodPatch.normalized_name = normalizeProductName(cleaner.product.name);
            titlesCleaned++;
          }
        }
        if (!targetProd.brand_id && comp.brandId) prodPatch.brand_id = comp.brandId;
        if (!targetProd.image_url || !/^https?:\/\/.+\..+/.test(targetProd.image_url)) {
          const goodImg = sortedNodes.find((n) => n.product.image_url && /^https?:\/\/.+\..+/.test(n.product.image_url));
          if (goodImg) prodPatch.image_url = goodImg.product.image_url;
        }
        if (!targetProd.category_id || (targetNode.categorySlug && GENERIC_CATEGORY_SLUGS.has(targetNode.categorySlug))) {
          const specificNode = sortedNodes.find((n) => n.product.category_id && n.categorySlug && !GENERIC_CATEGORY_SLUGS.has(n.categorySlug));
          if (specificNode) prodPatch.category_id = specificNode.product.category_id;
        }
        if (Object.keys(prodPatch).length > 0) {
          await supabase.from('products').update(prodPatch).eq('id', targetProd.id);
        }

        clustersApplied++;
        if (clustersApplied <= 15 || clustersApplied % 100 === 0) {
          console.log(
            `  [Cluster #${clustersApplied}/${multiClusters.length}] "${(prodPatch.name || targetProd.name).slice(0, 50)}" ` +
              `(merged ${sortedNodes.length} rows, stores=${Array.from(comp.storeIds).map((id) => storeSlugById.get(id)).join(',')})`
          );
        }
      }
    })
  );

  // Bulk deactivate merged variants and duplicate products cleanly in 200-row chunks
  console.log(`\nBulk deactivating ${pendingDeactivateVarIds.length} variants and ${pendingDeactivateProdIds.length} products...`);
  for (let i = 0; i < pendingDeactivateVarIds.length; i += 200) {
    const { error } = await supabase.from('product_variants').update({ is_active: false }).in('id', pendingDeactivateVarIds.slice(i, i + 200));
    if (error) console.warn(`  [WARN deact vars chunk ${i}] ${error.message}`);
  }
  for (let i = 0; i < pendingDeactivateProdIds.length; i += 200) {
    const { error } = await supabase.from('products').update({ is_active: false }).in('id', pendingDeactivateProdIds.slice(i, i + 200));
    if (error) console.warn(`  [WARN deact prods chunk ${i}] ${error.message}`);
  }

  // ── Final Integrity Reconciliation (0 active 0-offer products/variants, 0 uncategorized, brand backfill) ──
  console.log('\nRunning final integrity reconciliation...');
  const [finalProds, finalVars, finalPrices] = await Promise.all([
    fetchAll(supabase, 'products', 'id, name, normalized_name, brand_id, category_id, is_active'),
    fetchAll(supabase, 'product_variants', 'id, product_id, ram_gb, storage_gb, color, name, is_active'),
    fetchAll(supabase, 'prices', 'id, variant_id, store_id, product_url, updated_at, last_scraped_at, created_at, price, in_stock'),
  ]);

  const fVarPrices = new Map<string, any[]>();
  for (const pr of finalPrices) {
    if (!activeStoreIds.has(pr.store_id)) continue;
    if (!fVarPrices.has(pr.variant_id)) fVarPrices.set(pr.variant_id, []);
    fVarPrices.get(pr.variant_id)!.push(pr);
  }

  const fProdWithOffer = new Set<string>();
  const fFirstUrlByProd = new Map<string, string>();
  const fProdStores = new Map<string, Set<string>>();

  for (const v of finalVars) {
    const vp = fVarPrices.get(v.id) || [];
    if (vp.length > 0) {
      fProdWithOffer.add(v.product_id);
      if (!fProdStores.has(v.product_id)) fProdStores.set(v.product_id, new Set());
      for (const pr of vp) {
        fProdStores.get(v.product_id)!.add(pr.store_id);
        if (!fFirstUrlByProd.has(v.product_id) && pr.product_url) {
          fFirstUrlByProd.set(v.product_id, pr.product_url);
        }
      }
    }
  }

  const varActivate = finalVars.filter((v) => !v.is_active && (fVarPrices.get(v.id)?.length || 0) > 0).map((v) => v.id);
  const varDeactivate = finalVars.filter((v) => v.is_active && (fVarPrices.get(v.id)?.length || 0) === 0).map((v) => v.id);
  for (let i = 0; i < varActivate.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: true }).in('id', varActivate.slice(i, i + 200));
  }
  for (let i = 0; i < varDeactivate.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: false }).in('id', varDeactivate.slice(i, i + 200));
  }

  const prodDeact = finalProds.filter((p) => p.is_active && !fProdWithOffer.has(p.id)).map((p) => p.id);
  const prodAct = finalProds.filter((p) => !p.is_active && fProdWithOffer.has(p.id)).map((p) => p.id);
  for (let i = 0; i < prodDeact.length; i += 200) {
    await supabase.from('products').update({ is_active: false }).in('id', prodDeact.slice(i, i + 200));
  }
  for (let i = 0; i < prodAct.length; i += 200) {
    await supabase.from('products').update({ is_active: true }).in('id', prodAct.slice(i, i + 200));
  }

  // Fill missing brand_id / category_id / normalized_name on remaining active products
  let finalBrandsFilled = 0;
  let finalCatsFilled = 0;
  const prodMetaUpdates: Array<{ id: string; patch: Record<string, any> }> = [];
  for (const p of finalProds) {
    if (!fProdWithOffer.has(p.id)) continue;
    const patch: Record<string, any> = {};
    if (!p.brand_id) {
      const bName = resolveBrandName(p.name, null, meta);
      const bObj = bName ? meta.brandsByLowerName.get(bName.toLowerCase()) : null;
      if (bObj) {
        patch.brand_id = bObj.id;
        finalBrandsFilled++;
      }
    }
    if (!p.category_id) {
      const cSlug = resolveCanonicalCategorySlug(p.name, null, fFirstUrlByProd.get(p.id) || null, meta);
      const cObj = meta.categoriesBySlug.get(cSlug);
      if (cObj) {
        patch.category_id = cObj.id;
        finalCatsFilled++;
      }
    }
    const cleanNorm = normalizeProductName(decodeHtmlEntities(p.name));
    if (cleanNorm && p.normalized_name !== cleanNorm) {
      patch.normalized_name = cleanNorm;
    }
    if (Object.keys(patch).length > 0) prodMetaUpdates.push({ id: p.id, patch });
  }
  let updCur = 0;
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      while (true) {
        const i = updCur++;
        if (i >= prodMetaUpdates.length) break;
        await supabase.from('products').update(prodMetaUpdates[i].patch).eq('id', prodMetaUpdates[i].id);
      }
    })
  );

  // Check final overlap distribution
  const finalDist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const pid of fProdWithOffer) {
    const cnt = Math.min(fProdStores.get(pid)?.size || 0, 5);
    if (cnt >= 1) finalDist[cnt] = (finalDist[cnt] || 0) + 1;
  }
  const finalMultiStoreTotal = (finalDist[2] || 0) + (finalDist[3] || 0) + (finalDist[4] || 0) + (finalDist[5] || 0);

  const postStats = await enforce9aStorageGuardrail(supabase, 'Post-Global-Dedupe 9A');
  const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
  const reportPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/9a-global-dedupe-report.json');
  const cumulative = process.argv.includes('--cumulative');
  const prevReport =
    cumulative && fs.existsSync(reportPath)
      ? JSON.parse(fs.readFileSync(reportPath, 'utf8'))
      : null;

  const report = {
    generatedAt: new Date().toISOString(),
    elapsedSec: (prevReport?.elapsedSec || 0) + elapsedSec,
    activeProductsBefore: prevReport?.activeProductsBefore ?? nodes.length,
    activeProductsAfter: fProdWithOffer.size,
    exactBrandNormDupsBefore: prevReport?.exactBrandNormDupsBefore ?? preExactBrandNormExcess,
    multiStoreBefore: prevReport?.multiStoreBefore ?? preMultiStoreCount,
    multiStoreAfter: finalMultiStoreTotal,
    multiStoreDistributionAfter: finalDist,
    unionPassCounts: {
      exactTitle: (prevReport?.unionPassCounts?.exactTitle || 0) + mergeStats.exactTitle,
      exactSig: (prevReport?.unionPassCounts?.exactSig || 0) + mergeStats.exactSig,
      modelCode: (prevReport?.unionPassCounts?.modelCode || 0) + mergeStats.modelCode,
      sortedTokens: (prevReport?.unionPassCounts?.sortedTokens || 0) + mergeStats.sortedTokens,
    },
    clustersApplied: (prevReport?.clustersApplied || 0) + clustersApplied,
    productsDeactivated: (prevReport?.productsDeactivated || 0) + productsDeactivated,
    pricesMoved: (prevReport?.pricesMoved || 0) + pricesMoved,
    duplicateOffersRemoved: (prevReport?.duplicateOffersRemoved || 0) + duplicateOffersRemoved,
    reparentedColorVariants: (prevReport?.reparentedColorVariants || 0) + reparentedColorVariants,
    titlesCleaned: (prevReport?.titlesCleaned || 0) + titlesCleaned,
    reconciledEmptyProdsDeactivated: (prevReport?.reconciledEmptyProdsDeactivated || 0) + prodDeact.length,
    reconciledEmptyVarsDeactivated: (prevReport?.reconciledEmptyVarsDeactivated || 0) + varDeactivate.length,
    finalBrandsFilled: (prevReport?.finalBrandsFilled || 0) + finalBrandsFilled,
    finalCatsFilled: (prevReport?.finalCatsFilled || 0) + finalCatsFilled,
    dbBeforeMb: prevReport?.dbBeforeMb ?? preStats.databaseMb,
    dbAfterMb: postStats.databaseMb,
    pctOfQuota: postStats.pctOfQuota,
  };

  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n[9A Global Dedupe Report]', JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
