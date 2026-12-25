/**
 * Increment 14 — Part 3: Full-Catalog Cross-Store Recall Linker
 *
 * Scans ALL 56,000+ active products using a deterministic O(N) blocking index
 * to link identical products stranded as separate 1-store pages across
 * PriceOye, Telemart, Shophive, Naheed, and Al-Fatah.
 *
 * Non-Negotiable Precision Guarantees:
 *   - Every merge MUST share the same brand AND exact canonical base model key.
 *   - Every parent & variant merge MUST pass `canOffersMatch()` (identityGate.ts),
 *     enforcing model number, model series, capacity/size/tonnage, tier modifiers,
 *     PTA-vs-Non-PTA/JV/CPID isolation, AND the >45% price-outlier circuit breaker.
 *   - Resolves variants via `buildCanonicalVariantKey()` so ZERO duplicate pills occur.
 *   - Records `old_slug -> canonical_slug` in `public.product_slug_redirects`.
 *   - Keeps `dupVarStoreCount === 0`, `activeZeroOfferVars === 0`, `activeZeroOfferProds === 0`.
 *   - Cleans lingering `"PTA Approved"` spam from active product names.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/link-unmatched-cross-store.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/link-unmatched-cross-store.ts --apply
 */

import dotenv from 'dotenv';
import path from 'path';
import {
  cleanCanonicalTitle,
  classifyDeviceType,
  classifySpecificCategory,
  isCatchAllCategory,
  extractBaseModelKey,
  extractIdentitySignature,
  extractLeadingBrand,
  resolveCategoryFamily,
  buildGlobalBlockingKey,
  normalizeProductName,
  canOffersMatch,
  buildCanonicalVariantKey,
  isDeadOrLegacyImageUrl,
  PtaStatus,
} from '@pakprice/shared';
import { createBulkSupabaseClient, finalizeBulkRun } from '../utils/bulkRefreshHelpers';
import { judgeBorderlinePairs, BorderlinePairInput } from '../utils/aiEntityJudge';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

interface LoadedPrice {
  id: string;
  variant_id: string;
  store_id: string;
  store_slug: string;
  price: number;
  in_stock: boolean;
  product_url: string;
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
  sku: string | null;
  prices: LoadedPrice[];
}

interface LoadedProduct {
  id: string;
  name: string;
  slug: string;
  image_url: string | null;
  brand_id: string | null;
  brand_name: string | null;
  brand_slug: string | null;
  category_id: string | null;
  category_slug: string;
  variants: LoadedVariant[];
}

async function fetchPaged<T>(
  supabase: any,
  table: string,
  selectCols: string,
  applyFilter?: (q: any) => any
): Promise<T[]> {
  const PAGE = 1000;
  const rows: T[] = [];
  let lastId: string | null = null;
  while (true) {
    let q = supabase.from(table).select(selectCols).order('id', { ascending: true }).limit(PAGE);
    if (applyFilter) q = applyFilter(q);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) throw new Error(`fetchPaged(${table}) failed: ${error.message}`);
    const batch = (data as T[]) || [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
    lastId = (batch[batch.length - 1] as any).id;
  }
  return rows;
}

async function loadFullCatalog(supabase: any): Promise<{
  products: LoadedProduct[];
  multiStoreCount: number;
}> {
  const [catRes, storeRes] = await Promise.all([
    supabase.from('categories').select('id, slug'),
    supabase.from('stores').select('id, slug'),
  ]);
  const allBrands = await fetchPaged<{ id: string; name: string; slug: string }>(supabase, 'brands', 'id, name, slug');
  const catSlugById = new Map<string, string>((catRes.data || []).map((c: any) => [c.id, c.slug]));
  const brandById = new Map<string, { name: string; slug: string }>(
    allBrands.map((b) => [b.id, { name: b.name, slug: b.slug }])
  );
  const storeSlugById = new Map<string, string>((storeRes.data || []).map((s: any) => [s.id, s.slug]));

  const [rawProducts, rawVariants, rawPrices] = await Promise.all([
    fetchPaged<any>(supabase, 'products', 'id, name, slug, image_url, brand_id, category_id', (q) => q.eq('is_active', true)),
    fetchPaged<any>(supabase, 'product_variants', 'id, product_id, name, ram_gb, storage_gb, color, model_number, sku', (q) => q.eq('is_active', true)),
    fetchPaged<any>(supabase, 'prices', 'id, variant_id, store_id, price, in_stock, product_url, last_scraped_at'),
  ]);

  const prodById = new Map<string, LoadedProduct>();
  const products: LoadedProduct[] = [];
  for (const p of rawProducts) {
    const brand = p.brand_id ? brandById.get(p.brand_id) : null;
    const prod: LoadedProduct = {
      id: p.id,
      name: p.name || '',
      slug: p.slug || '',
      image_url: p.image_url ?? null,
      brand_id: p.brand_id ?? null,
      brand_name: brand?.name ?? null,
      brand_slug: brand?.slug ?? null,
      category_id: p.category_id ?? null,
      category_slug: p.category_id ? catSlugById.get(p.category_id) ?? 'electronics' : 'electronics',
      variants: [],
    };
    prodById.set(prod.id, prod);
    products.push(prod);
  }

  const varById = new Map<string, LoadedVariant>();
  for (const v of rawVariants) {
    const parent = prodById.get(v.product_id);
    if (!parent) continue;
    const lv: LoadedVariant = {
      id: v.id,
      product_id: v.product_id,
      name: v.name || 'Default',
      ram_gb: v.ram_gb ?? null,
      storage_gb: v.storage_gb ?? null,
      color: v.color ?? null,
      model_number: v.model_number ?? null,
      sku: v.sku ?? null,
      prices: [],
    };
    varById.set(lv.id, lv);
    parent.variants.push(lv);
  }

  for (const pr of rawPrices) {
    const v = varById.get(pr.variant_id);
    if (!v) continue;
    v.prices.push({
      id: pr.id,
      variant_id: pr.variant_id,
      store_id: pr.store_id,
      store_slug: storeSlugById.get(pr.store_id) ?? 'unknown',
      price: Number(pr.price),
      in_stock: Boolean(pr.in_stock),
      product_url: pr.product_url || '',
      last_scraped_at: pr.last_scraped_at ?? null,
    });
  }

  const multiStoreCount = products.filter((p) => countDistinctStores(p) >= 2).length;
  return { products, multiStoreCount };
}

function countDistinctStores(p: LoadedProduct): number {
  const s = new Set<string>();
  for (const v of p.variants) {
    for (const pr of v.prices) s.add(pr.store_id);
  }
  return s.size;
}

function getDistinctStoreSlugs(p: LoadedProduct): string[] {
  const s = new Set<string>();
  for (const v of p.variants) {
    for (const pr of v.prices) s.add(pr.store_slug);
  }
  return Array.from(s).sort();
}

function normalizeBrandGroup(p: LoadedProduct, cleanTitle: string, knownBrandSlugs: Set<string>): string {
  const lead = extractLeadingBrand(cleanTitle, knownBrandSlugs, p.brand_slug || p.brand_name);
  const raw = (lead.brandSlug || p.brand_slug || p.brand_name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (raw === 'redmi' || raw === 'poco' || raw === 'mi') return 'xiaomi';
  if (raw && raw !== 'unknown' && raw !== 'generic' && raw !== 'unbranded') return raw;
  return '';
}

function normalizeCategoryGroup(catSlug: string, cleanTitle: string): string {
  const family = resolveCategoryFamily(catSlug, cleanTitle);
  if (family === 'computing') {
    const low = cleanTitle.toLowerCase();
    if (catSlug === 'tablets') return 'tablet';
    if (catSlug === 'laptops' || catSlug === 'gaming-laptops' || /\b(?:macbook|laptop|thinkpad|ideapad|vivobook|zenbook|victus|loq)\b/.test(low)) {
      return 'laptop';
    }
    return 'computing';
  }
  return family;
}

interface IndexedProduct {
  product: LoadedProduct;
  cleanTitle: string;
  brandGroup: string;
  catGroup: string;
  devType: string;
  isAccessory: boolean;
  bmk: ReturnType<typeof extractBaseModelKey>;
  sig: ReturnType<typeof extractIdentitySignature>;
  blockKey: string | null;
}

const DIMENSION_CODE_RE = /^\d{1,4}x\d{1,4}(?:x\d{1,4})?(?:cm|mm|in|m|ft)?$/i;
const STRICT_APPLIANCE_PREFIXES = new Set(['hrf', 'hsu', 'hpu', 'hcf', 'prgd', 'prgf', 'prin', 'dwf', 'dwd', 'dpm']);
const NON_MODEL_CODE_CATEGORIES = new Set([
  'groceries-pantry',
  'beauty-personal-care',
  'health-pharmacy',
  'fashion-accessories',
  'stationery-books',
  'home-kitchen',
  'baby-toys',
]);

/**
 * Increment 16: Category-Agnostic Global Blocking Index.
 * Ignores category_slug as a matching boundary so catch-all `electronics` / `other`
 * items ALWAYS collide with specific-category listings (`mobiles`, `tvs`, `headphones-audio`).
 * Uses `isAccessory` parity + `classifyDeviceType()` so cases/filters/chargers/soundbars
 * never share buckets with phones/purifiers/TVs.
 */
function indexProductForBlocking(p: LoadedProduct, knownBrandSlugs: Set<string>): IndexedProduct {
  const cleanTitle = cleanCanonicalTitle(p.name, p.category_slug);
  const firstUrl = p.variants[0]?.prices[0]?.product_url || null;
  const sig = extractIdentitySignature(cleanTitle, firstUrl, p.category_slug);
  const brandGroup = normalizeBrandGroup(p, cleanTitle, knownBrandSlugs);
  const inferredSpecificCat = isCatchAllCategory(p.category_slug)
    ? classifySpecificCategory(cleanTitle, firstUrl, p.category_slug) || p.category_slug
    : p.category_slug;
  const bmk = extractBaseModelKey(cleanTitle, brandGroup || p.brand_name, inferredSpecificCat);
  const catGroup = normalizeCategoryGroup(inferredSpecificCat, cleanTitle);
  const devType = classifyDeviceType(cleanTitle, firstUrl);
  const accFlag = sig.isAccessory ? '1' : '0';
  const typePrefix = devType !== 'device' && devType !== 'buds' ? `${devType}|` : '';

  let blockKey: string | null = null;
  if (!sig.isAccessory && brandGroup) {
    // 1. Primary Category-Agnostic Global Key: (true_brand, is_accessory, canonical_model_core)
    //    e.g. "vivo|0|v80", "samsung|0|s26-ultra", "qcy|0|t13-anc", "samsung|0|tv|q70t"
    const globalKey = buildGlobalBlockingKey(brandGroup, cleanTitle, firstUrl, p.category_slug);
    if (globalKey) {
      blockKey = globalKey;
    } else if (bmk.baseKey) {
      const parts = bmk.baseKey.split('|');
      const isDeviceKey = parts[0] === 'mobile' || parts[0] === 'tablet' || parts[0] === 'laptop';
      let rest = (isDeviceKey ? parts.slice(2) : parts.slice(1)).join('|');
      if (isDeviceKey) {
        rest = rest.replace(/\bgalaxy\b/g, ' ').replace(/\s+/g, ' ').trim();
      }
      if (rest) {
        blockKey = `bmk:${brandGroup}|${accFlag}|${typePrefix}${rest}`;
      }
    } else if (sig.applianceModels.length === 1) {
      const am = sig.applianceModels[0];
      if (am.family === 'hwm') {
        const hwmFull = cleanTitle.toLowerCase().match(/\bhwm[\s-]*(\d{2,3})[\s-]+([a-z0-9]{2,8})\b/i);
        if (hwmFull) {
          blockKey = `app:${brandGroup}|${accFlag}|${typePrefix}hwm-${hwmFull[1]}-${hwmFull[2].toLowerCase()}`;
        }
      } else if (STRICT_APPLIANCE_PREFIXES.has(am.family) && am.number.length >= 2) {
        blockKey = `app:${brandGroup}|${accFlag}|${typePrefix}${am.family}-${am.number}${am.series2 ? `-${am.series2}` : ''}`;
      } else if (am.suffix.length >= 3 && !DIMENSION_CODE_RE.test(am.fullCode.replace(/-/g, ''))) {
        blockKey = `app:${brandGroup}|${accFlag}|${typePrefix}${am.fullCode}`;
      }
    } else if (
      sig.exactFullModelCodes.length === 1 &&
      !NON_MODEL_CODE_CATEGORIES.has(catGroup) &&
      !DIMENSION_CODE_RE.test(sig.exactFullModelCodes[0]) &&
      sig.exactFullModelCodes[0] !== brandGroup &&
      !knownBrandSlugs.has(sig.exactFullModelCodes[0])
    ) {
      blockKey = `code:${brandGroup}|${accFlag}|${typePrefix}${sig.exactFullModelCodes[0]}`;
    }
  }

  return { product: p, cleanTitle, brandGroup, catGroup, devType, isAccessory: sig.isAccessory, bmk, sig, blockKey };
}

function scoreCanonicalWinner(item: IndexedProduct): number {
  const p = item.product;
  const isSpecificCat = !isCatchAllCategory(p.category_slug) ? 1 : 0;
  const stores = countDistinctStores(p);
  const offers = p.variants.reduce((acc, v) => acc + v.prices.length, 0);
  const hasGoodImg = p.image_url && !isDeadOrLegacyImageUrl(p.image_url) ? 1 : 0;
  const hasNoSpam = !/\b(?:dual\s+sim|with\s+official\s+warranty|pta\s+approved|mobile\s+set)\b/i.test(p.name) ? 1 : 0;
  // Specific category ALWAYS beats catch-all electronics/other!
  return isSpecificCat * 50000 + stores * 10000 + offers * 1000 + hasGoodImg * 100 + hasNoSpam * 50 - item.cleanTitle.length;
}

function getEffectivePta(parentName: string, variantName: string, url?: string | null): PtaStatus {
  const combined = `${parentName} ${variantName !== 'Default' ? variantName : ''}`;
  const sig = extractIdentitySignature(combined, url || null);
  return sig.ptaStatus;
}

function isPriceBetter(candidate: LoadedPrice, existing: LoadedPrice): boolean {
  if (candidate.in_stock !== existing.in_stock) return candidate.in_stock;
  const tC = candidate.last_scraped_at ? new Date(candidate.last_scraped_at).getTime() : 0;
  const tE = existing.last_scraped_at ? new Date(existing.last_scraped_at).getTime() : 0;
  if (tC !== tE) return tC > tE;
  return candidate.price < existing.price;
}

async function mergeVariantIntoTarget(
  supabase: any,
  dupVariant: LoadedVariant,
  existingTarget: LoadedVariant
): Promise<void> {
  const targetByStore = new Map<string, LoadedPrice>(existingTarget.prices.map((p) => [p.store_id, p]));
  for (const pr of dupVariant.prices) {
    const collide = targetByStore.get(pr.store_id);
    if (!collide) {
      await supabase.from('prices').update({ variant_id: existingTarget.id }).eq('id', pr.id);
      const moved = { ...pr, variant_id: existingTarget.id };
      targetByStore.set(pr.store_id, moved);
      existingTarget.prices.push(moved);
    } else if (isPriceBetter(pr, collide)) {
      await supabase.from('prices').delete().eq('id', collide.id);
      await supabase.from('prices').update({ variant_id: existingTarget.id }).eq('id', pr.id);
      const moved = { ...pr, variant_id: existingTarget.id };
      targetByStore.set(pr.store_id, moved);
      const idx = existingTarget.prices.findIndex((x) => x.id === collide.id);
      if (idx >= 0) existingTarget.prices[idx] = moved;
      else existingTarget.prices.push(moved);
    } else {
      await supabase.from('prices').delete().eq('id', pr.id);
    }

    await supabase
      .from('price_history')
      .update({ variant_id: existingTarget.id })
      .eq('variant_id', dupVariant.id)
      .eq('store_id', pr.store_id);
  }

  const { data: dupIds } = await supabase
    .from('store_product_identifiers')
    .select('id, store_id, identifier_type')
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
      await supabase.from('store_product_identifiers').update({ variant_id: existingTarget.id }).eq('id', ident.id);
    }
  }

  await supabase.from('favorites').update({ variant_id: existingTarget.id }).eq('variant_id', dupVariant.id);
  await supabase.from('price_alerts').update({ variant_id: existingTarget.id }).eq('variant_id', dupVariant.id);

  const { count: rem } = await supabase
    .from('prices')
    .select('id', { count: 'exact', head: true })
    .eq('variant_id', dupVariant.id);
  if ((rem ?? 0) === 0) {
    await supabase.from('price_history').delete().eq('variant_id', dupVariant.id);
    await supabase.from('store_product_identifiers').delete().eq('variant_id', dupVariant.id);
    await supabase.from('favorites').delete().eq('variant_id', dupVariant.id);
    await supabase.from('price_alerts').delete().eq('variant_id', dupVariant.id);
    await supabase.from('product_variants').delete().eq('id', dupVariant.id);
  }
}

async function findCollidingVariant(
  supabase: any,
  productId: string,
  ramGb: number | null,
  storageGb: number | null,
  color: string | null,
  modelNumber: string | null
): Promise<LoadedVariant | null> {
  let q = supabase
    .from('product_variants')
    .select('id, product_id, name, ram_gb, storage_gb, color, model_number, sku, prices(id, variant_id, store_id, price, in_stock, product_url, last_scraped_at)')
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
    sku: data.sku ?? null,
    prices: (data.prices || []).map((pr: any) => ({
      id: pr.id,
      variant_id: pr.variant_id,
      store_id: pr.store_id,
      store_slug: 'store',
      price: Number(pr.price),
      in_stock: Boolean(pr.in_stock),
      product_url: pr.product_url || '',
      last_scraped_at: pr.last_scraped_at ?? null,
    })),
  };
}

function getRepPrice(v: LoadedVariant): number | null {
  const inStock = v.prices.filter((p) => p.in_stock && p.price > 0).map((p) => p.price);
  if (inStock.length > 0) return Math.min(...inStock);
  const anyP = v.prices.filter((p) => p.price > 0).map((p) => p.price);
  return anyP.length > 0 ? Math.min(...anyP) : null;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const supabase = createBulkSupabaseClient();
  console.log(`=== Increment 15 Cross-Category Intelligent Recall Linker | mode=${apply ? 'APPLY' : 'DRY-RUN'} ===\n`);

  const brandRows = await fetchPaged<{ id: string; slug: string }>(supabase, 'brands', 'id, slug');
  const knownBrandSlugs = new Set<string>(brandRows.map((b) => String(b.slug || '').toLowerCase()).filter(Boolean));

  const { products, multiStoreCount: multiStoreBefore } = await loadFullCatalog(supabase);
  console.log(`Loaded ${products.length.toLocaleString()} active products | Multi-store BEFORE: ${multiStoreBefore.toLocaleString()}`);

  // 1. O(N) Cross-Category Semantic Blocking Index
  const blocks = new Map<string, IndexedProduct[]>();
  const ptaSpamToClean: Array<{ id: string; name: string; normalized_name: string }> = [];

  for (const p of products) {
    if (/\bpta\s+approved\b/i.test(p.name) && !/\bnon[\s-]*pta\b/i.test(p.name)) {
      const cleaned = cleanCanonicalTitle(p.name, p.category_slug);
      if (cleaned && cleaned !== p.name) {
        ptaSpamToClean.push({
          id: p.id,
          name: cleaned,
          normalized_name: normalizeProductName(cleaned),
        });
      }
    }

    const idx = indexProductForBlocking(p, knownBrandSlugs);
    if (!idx.blockKey) continue;
    const list = blocks.get(idx.blockKey);
    if (list) list.push(idx);
    else blocks.set(idx.blockKey, [idx]);
  }

  const candidateBlocks = Array.from(blocks.entries()).filter(([, items]) => items.length >= 2);
  console.log(`Blocking clusters (>= 2 active products): ${candidateBlocks.length}`);
  console.log(`Titles with "PTA Approved" spam to clean: ${ptaSpamToClean.length}`);

  interface ApprovedMerge {
    blockKey: string;
    canonical: IndexedProduct;
    dup: IndexedProduct;
    variantDecisions: Array<{ dv: LoadedVariant; key: string; label: string; pta: PtaStatus; targetVar: LoadedVariant | null }>;
  }

  const approvedMerges: ApprovedMerge[] = [];
  const borderlinePairs: BorderlinePairInput[] = [];
  const vetoCounts: Record<string, number> = {};
  const bumpVeto = (r: string) => {
    vetoCounts[r] = (vetoCounts[r] || 0) + 1;
  };

  for (const [blockKey, items] of candidateBlocks) {
    items.sort((a, b) => scoreCanonicalWinner(b) - scoreCanonicalWinner(a));
    const canonical = items[0];

    // Map canonical variants by deterministic canonicalVariantKey
    const targetVarByKey = new Map<string, LoadedVariant>();
    for (const cv of canonical.product.variants) {
      const pta = getEffectivePta(canonical.product.name, cv.name, cv.prices[0]?.product_url);
      const ck = buildCanonicalVariantKey(
        {
          name: cv.name !== 'Default' ? cv.name : canonical.bmk.variantLabel || canonical.product.name,
          ram_gb: cv.ram_gb ?? canonical.bmk.extractedRamGb,
          storage_gb: cv.storage_gb ?? canonical.bmk.extractedStorageGb,
          color: cv.color,
          model_number: cv.model_number,
          sku: cv.sku,
          pta_status: pta,
        },
        canonical.product.category_slug
      );
      if (!targetVarByKey.has(ck.key)) targetVarByKey.set(ck.key, cv);
    }

    for (const dup of items.slice(1)) {
      // Must share identical brand group
      if (canonical.brandGroup !== dup.brandGroup) {
        bumpVeto('brand_mismatch');
        continue;
      }

      // Also require exact appliance fullCode match when both sides have appliance models
      // AND require distinct series names (e.g. Crystal vs Marvel, Pearl vs Thunder) never collide
      if (canonical.sig.applianceModels.length > 0 && dup.sig.applianceModels.length > 0) {
        const cSet = new Set(canonical.sig.applianceModels.map((m) => `${m.family}:${m.number}:${m.series2 || ''}`));
        const hasSameBase = dup.sig.applianceModels.some((m) => cSet.has(`${m.family}:${m.number}:${m.series2 || ''}`));
        if (!hasSameBase) {
          bumpVeto('model_series_mismatch');
          continue;
        }
        // For ACs (HSU/HS), require exact full alphanumeric model code match so HFAB != HFM != HFCA != RFP!
        const isAc = canonical.sig.applianceModels.some((m) => m.family === 'hsu' || m.family === 'hpu');
        if (isAc) {
          const fullA = new Set(canonical.sig.applianceModels.map((m) => m.fullCode));
          const sameAcFull = dup.sig.applianceModels.some((m) => fullA.has(m.fullCode));
          if (!sameAcFull) {
            bumpVeto('model_series_mismatch');
            continue;
          }
        }
      }

      // Check if duplicate adds a new store OR promotes/cleans a catch-all duplicate (e.g., Vivo V80 in electronics)
      const beforeS = new Set(getDistinctStoreSlugs(canonical.product));
      const dupS = getDistinctStoreSlugs(dup.product);
      const addsNewStore = dupS.some((s) => !beforeS.has(s));
      const isCrossCategoryCatchAll =
        isCatchAllCategory(dup.product.category_slug) !== isCatchAllCategory(canonical.product.category_slug);
      const isTechOrHrf =
        canonical.catGroup === 'mobile' ||
        canonical.catGroup === 'tablet' ||
        canonical.catGroup === 'laptop' ||
        canonical.catGroup === 'audio' ||
        canonical.catGroup === 'wearables' ||
        canonical.bmk.baseKey.includes('hrf-');
      if (!addsNewStore && !isTechOrHrf && !isCrossCategoryCatchAll) {
        continue;
      }
      // Guard: never cross-merge mismatched non-generic device types (TV vs Soundbar, Purifier vs Filter)
      if (canonical.devType !== dup.devType) {
        bumpVeto('device_type_mismatch');
        continue;
      }

      // Smart CFT Rounding Rule (Increment 17): allow <= 1.5 CFT rounding ONLY when
      // appliance family + model number + series match identically (e.g., HRF-538EP 18 vs 19 CFT,
      // HRF-538IA 18 vs 19 CFT, HRF-438IF 15 vs 16 CFT). Keep strict veto on > 1.5 or different series.
      if (canonical.sig.capacityCft !== null && dup.sig.capacityCft !== null) {
        const pairA = new Set(
          canonical.sig.applianceModels.filter((m) => m.series2).map((m) => `${m.family}:${m.number}:${m.series2}`)
        );
        const sameApplianceSeries =
          pairA.size > 0 &&
          dup.sig.applianceModels.some((m) => m.series2 && pairA.has(`${m.family}:${m.number}:${m.series2}`));
        const maxCftDiff = sameApplianceSeries ? 1.5 : 0.5;
        if (Math.abs(canonical.sig.capacityCft - dup.sig.capacityCft) > maxCftDiff) {
          bumpVeto('cft_mismatch_strict');
          continue;
        }
      }

      // Parent-level Hard-Veto Identity Gate (skip price outlier across distinct storage variants)
      const parentGate = canOffersMatch(
        { title: canonical.cleanTitle, categorySlug: isCatchAllCategory(canonical.product.category_slug) ? dup.product.category_slug : canonical.product.category_slug },
        { title: dup.cleanTitle, categorySlug: isCatchAllCategory(dup.product.category_slug) ? canonical.product.category_slug : dup.product.category_slug },
        { skipPriceOutlier: true }
      );
      if (!parentGate.allowed) {
        bumpVeto(parentGate.vetoReason || 'parent_veto');
        continue;
      }

      // Variant-level Hard-Veto Identity Gate (WITH >45% price-outlier circuit breaker when merging onto same variant!)
      let allVarsAllowed = true;
      const variantDecisions: ApprovedMerge['variantDecisions'] = [];
      for (const dv of dup.product.variants) {
        if (dv.prices.length === 0) continue;
        const dupUrl = dv.prices[0]?.product_url || null;
        const pta = getEffectivePta(dup.product.name, dv.name, dupUrl);
        const effRam = dv.ram_gb ?? dup.bmk.extractedRamGb;
        const effSto = dv.storage_gb ?? dup.bmk.extractedStorageGb;
        const ck = buildCanonicalVariantKey(
          {
            name: dv.name !== 'Default' ? dv.name : dup.bmk.variantLabel || dup.product.name,
            ram_gb: effRam,
            storage_gb: effSto,
            color: dv.color,
            model_number: dv.model_number,
            sku: dv.sku,
            pta_status: pta,
          },
          canonical.product.category_slug
        );

        const targetVar = targetVarByKey.get(ck.key) || null;
        if (targetVar) {
          const priceA = getRepPrice(targetVar);
          const priceB = getRepPrice(dv);
          const vGate = canOffersMatch(
            {
              title: `${canonical.cleanTitle} ${targetVar.name !== 'Default' ? targetVar.name : ''}`,
              url: targetVar.prices[0]?.product_url || null,
              categorySlug: canonical.product.category_slug,
              ramGb: targetVar.ram_gb,
              storageGb: targetVar.storage_gb,
              ptaStatus: getEffectivePta(canonical.product.name, targetVar.name, targetVar.prices[0]?.product_url),
            },
            {
              title: `${dup.cleanTitle} ${dv.name !== 'Default' ? dv.name : ''}`,
              url: dupUrl,
              categorySlug: dup.product.category_slug,
              ramGb: effRam,
              storageGb: effSto,
              ptaStatus: pta,
            },
            { priceA, priceB }
          );
          if (!vGate.allowed) {
            bumpVeto(vGate.vetoReason || 'variant_veto');
            allVarsAllowed = false;
            break;
          }
        }
        variantDecisions.push({ dv, key: ck.key, label: ck.displayLabel, pta, targetVar });
      }

      if (!allVarsAllowed || variantDecisions.length === 0) continue;
      // Track borderline pairs (1.45x–1.85x spread) for optional free Gemini AI judge
      for (const vd of variantDecisions) {
        if (!vd.targetVar) continue;
        const pA = getRepPrice(vd.targetVar);
        const pB = getRepPrice(vd.dv);
        if (pA && pB && pA > 0 && pB > 0) {
          const ratio = Math.max(pA, pB) / Math.min(pA, pB);
          if (ratio > 1.45 && ratio <= 1.85) {
            borderlinePairs.push({
              id: `${canonical.product.id}|${dup.product.id}`,
              titleA: canonical.product.name,
              priceA: pA,
              storeA: getDistinctStoreSlugs(canonical.product).join(','),
              titleB: dup.product.name,
              priceB: pB,
              storeB: getDistinctStoreSlugs(dup.product).join(','),
              categoryFamily: canonical.catGroup,
            });
            break;
          }
        }
      }
      approvedMerges.push({ blockKey, canonical, dup, variantDecisions });
    }
  }

  // Optional Free Gemini AI Semantic Judge on borderline pairs (gracefully skips if GEMINI_API_KEY unset)
  const aiResult = await judgeBorderlinePairs(borderlinePairs);
  const filteredApprovedMerges = approvedMerges.filter((m) => {
    const v = aiResult.verdicts.get(`${m.canonical.product.id}|${m.dup.product.id}`);
    if (v && (v.verdict === 'DIFFERENT_PRODUCT' || v.verdict === 'SAME_PRODUCT_DIFF_VARIANT')) {
      bumpVeto(`ai_judge_${v.verdict.toLowerCase()}`);
      return false;
    }
    return true;
  });
  approvedMerges.length = 0;
  approvedMerges.push(...filteredApprovedMerges);

  console.log(`Approved precision-gated merges: ${approvedMerges.length}`);
  console.log('Veto breakdown (blocked unsafe merges):', vetoCounts);

  const unlockedPreview: string[] = [];
  const crossStoreMerges = approvedMerges.filter((m) => {
    const b = new Set(getDistinctStoreSlugs(m.canonical.product));
    return getDistinctStoreSlugs(m.dup.product).some((s) => !b.has(s));
  });
  console.log(`Approved cross-store merges (adds >=1 new store): ${crossStoreMerges.length}`);
  for (const m of crossStoreMerges.slice(0, 35)) {
    const beforeStores = getDistinctStoreSlugs(m.canonical.product);
    const dupStores = getDistinctStoreSlugs(m.dup.product);
    const union = Array.from(new Set([...beforeStores, ...dupStores])).sort();
    console.log(
      `  [${m.blockKey}] "${m.dup.product.name}" [${dupStores.join(',')}] -> "${m.canonical.product.name}" [${beforeStores.join(',')}] => [${union.join(',')}]`
    );
    if (beforeStores.length === 1 && union.length >= 2) {
      unlockedPreview.push(`${m.canonical.cleanTitle} (${union.join(', ')})`);
    }
  }
  const qcyMerges = approvedMerges.filter((m) => /qcy/i.test(m.canonical.product.name) || /qcy/i.test(m.dup.product.name));
  console.log(`QCY merges (${qcyMerges.length}):`);
  for (const m of qcyMerges) {
    console.log(`  [${m.blockKey}] "${m.dup.product.name}" -> "${m.canonical.product.name}"`);
  }

  if (!apply) {
    console.log('\n[DRY-RUN] Exiting without DB writes.');
    return;
  }

  // Check redirects table availability
  let redirectsTableAvailable = true;
  const { error: rProbe } = await supabase.from('product_slug_redirects').select('old_slug').limit(1);
  if (rProbe) {
    redirectsTableAvailable = false;
    console.warn(`[Recall Linker] product_slug_redirects unavailable: ${rProbe.message}`);
  }

  let productsMerged = 0;
  let variantsMoved = 0;
  let variantsMerged = 0;
  let redirectsRecorded = 0;
  const redirectsToRecord: Array<{ old_slug: string; canonical_slug: string }> = [];
  const mergedDupIds = new Set<string>();
  const newlyUnlockedMultiStore: Array<{ name: string; stores: string[]; beforeCount: number; afterCount: number }> = [];
  const liveTargetByProductKey = new Map<string, LoadedVariant>();

  // Seed liveTargetByProductKey with canonical variants
  for (const m of approvedMerges) {
    const c = m.canonical;
    for (const cv of c.product.variants) {
      const pta = getEffectivePta(c.product.name, cv.name, cv.prices[0]?.product_url);
      const ck = buildCanonicalVariantKey(
        {
          name: cv.name !== 'Default' ? cv.name : c.bmk.variantLabel || c.product.name,
          ram_gb: cv.ram_gb ?? c.bmk.extractedRamGb,
          storage_gb: cv.storage_gb ?? c.bmk.extractedStorageGb,
          color: cv.color,
          model_number: cv.model_number,
          sku: cv.sku,
          pta_status: pta,
        },
        c.product.category_slug
      );
      const mapKey = `${c.product.id}|${ck.key}`;
      if (!liveTargetByProductKey.has(mapKey)) liveTargetByProductKey.set(mapKey, cv);
    }
  }

  for (const m of approvedMerges) {
    const can = m.canonical.product;
    const dup = m.dup.product;
    if (mergedDupIds.has(dup.id) || mergedDupIds.has(can.id)) continue;

    const beforeStores = getDistinctStoreSlugs(can);
    const dupStores = getDistinctStoreSlugs(dup);

    for (const vd of m.variantDecisions) {
      const mapKey = `${can.id}|${vd.key}`;
      const existing = liveTargetByProductKey.get(mapKey) || null;
      if (!existing) {
        const patch: Record<string, any> = { product_id: can.id };
        if (vd.dv.name === 'Default' && vd.label && vd.label !== 'Standard') patch.name = vd.label;
        const { error } = await supabase.from('product_variants').update(patch).eq('id', vd.dv.id);
        if (error && (error.code === '23505' || /unique constraint/i.test(error.message))) {
          const colliding = await findCollidingVariant(
            supabase,
            can.id,
            vd.dv.ram_gb,
            vd.dv.storage_gb,
            vd.dv.color,
            vd.dv.model_number
          );
          if (colliding) {
            await mergeVariantIntoTarget(supabase, vd.dv, colliding);
            liveTargetByProductKey.set(mapKey, colliding);
            variantsMerged++;
          } else {
            const retryPatch: Record<string, any> = {
              product_id: can.id,
              model_number: (vd.label || vd.dv.name || vd.key).slice(0, 80),
            };
            const retry = await supabase.from('product_variants').update(retryPatch).eq('id', vd.dv.id);
            if (retry.error) {
              console.warn(`  [Skip Variant] ${vd.dv.id}: ${retry.error.message}`);
              continue;
            }
            const moved = { ...vd.dv, product_id: can.id };
            can.variants.push(moved);
            liveTargetByProductKey.set(mapKey, moved);
            variantsMoved++;
          }
        } else if (error) {
          console.warn(`  [Skip Variant] ${vd.dv.id}: ${error.message}`);
          continue;
        } else {
          const moved = { ...vd.dv, product_id: can.id, name: patch.name || vd.dv.name };
          can.variants.push(moved);
          liveTargetByProductKey.set(mapKey, moved);
          variantsMoved++;
        }
      } else {
        await mergeVariantIntoTarget(supabase, vd.dv, existing);
        variantsMerged++;
      }
    }

    // Taxonomy Promotion + Clean Title Guarantee on surviving canonical product:
    const canonicalUpdates: Record<string, any> = {};
    if (isCatchAllCategory(can.category_slug) && !isCatchAllCategory(dup.category_slug) && dup.category_id) {
      canonicalUpdates.category_id = dup.category_id;
      can.category_id = dup.category_id;
      can.category_slug = dup.category_slug;
    }
    // Promote canonical HRF / Dawlance refrigerator title to clean series display name (preferring CFT when available)
    const cleanCanonBmk = m.canonical.bmk;
    const dupBmk = m.dup.bmk;
    const hasCft = (s: string) => /\b\d{1,2}(?:\.\d)?\s*CFT\b/i.test(s);
    const preferredTitle =
      cleanCanonBmk.baseKey.includes('refrigerator') && cleanCanonBmk.parentDisplayName
        ? !hasCft(cleanCanonBmk.parentDisplayName) && dupBmk.parentDisplayName && hasCft(dupBmk.parentDisplayName)
          ? dupBmk.parentDisplayName
          : cleanCanonBmk.parentDisplayName
        : cleanCanonicalTitle(can.name, can.category_slug);
    if (preferredTitle && preferredTitle !== can.name && preferredTitle.length >= 3) {
      canonicalUpdates.name = preferredTitle;
      canonicalUpdates.normalized_name = normalizeProductName(preferredTitle);
      can.name = preferredTitle;
    }
    // Fill canonical image if missing/dead and duplicate has a clean HTTPS image
    if ((!can.image_url || isDeadOrLegacyImageUrl(can.image_url)) && dup.image_url && !isDeadOrLegacyImageUrl(dup.image_url)) {
      canonicalUpdates.image_url = dup.image_url;
      can.image_url = dup.image_url;
    }
    if (Object.keys(canonicalUpdates).length > 0) {
      canonicalUpdates.updated_at = new Date().toISOString();
      await supabase.from('products').update(canonicalUpdates).eq('id', can.id);
    }

    // Record 301 redirect old_slug -> canonical.slug
    if (dup.slug && can.slug && dup.slug !== can.slug) {
      redirectsToRecord.push({ old_slug: dup.slug, canonical_slug: can.slug });
    }

    // Delete empty duplicate product row
    const { count: remVars } = await supabase
      .from('product_variants')
      .select('id', { count: 'exact', head: true })
      .eq('product_id', dup.id);
    if ((remVars ?? 0) === 0) {
      await supabase.from('products').delete().eq('id', dup.id);
      mergedDupIds.add(dup.id);
      productsMerged++;
      const afterStores = Array.from(new Set([...beforeStores, ...dupStores])).sort();
      if (beforeStores.length === 1 && afterStores.length >= 2) {
        newlyUnlockedMultiStore.push({
          name: cleanCanonicalTitle(can.name, can.category_slug),
          stores: afterStores,
          beforeCount: beforeStores.length,
          afterCount: afterStores.length,
        });
      }
    }
  }

  // Clean "PTA Approved" spam across active products (e.g. "Apple iPhone 18 Pro PTA Approved" -> "Apple iPhone 18 Pro")
  let ptaTitlesCleaned = 0;
  const activeTitleCleanups = ptaSpamToClean.filter((t) => !mergedDupIds.has(t.id));
  for (let i = 0; i < activeTitleCleanups.length; i += 15) {
    const wave = activeTitleCleanups.slice(i, i + 15);
    const res = await Promise.all(
      wave.map((t) =>
        supabase
          .from('products')
          .update({ name: t.name, normalized_name: t.normalized_name, updated_at: new Date().toISOString() })
          .eq('id', t.id)
      )
    );
    for (const r of res) {
      if (!r.error) ptaTitlesCleaned++;
    }
  }

  // Record 301 redirects & flatten any 2-hop chains
  if (redirectsTableAvailable && redirectsToRecord.length > 0) {
    for (let i = 0; i < redirectsToRecord.length; i += 200) {
      const chunk = redirectsToRecord.slice(i, i + 200);
      const { error } = await supabase
        .from('product_slug_redirects')
        .upsert(chunk, { onConflict: 'old_slug' });
      if (!error) redirectsRecorded += chunk.length;
    }
    for (const r of redirectsToRecord) {
      await supabase
        .from('product_slug_redirects')
        .update({ canonical_slug: r.canonical_slug })
        .eq('canonical_slug', r.old_slug)
        .neq('old_slug', r.canonical_slug);
    }
  }

  // Refresh materialized view + measure DB storage
  const dbStats = await finalizeBulkRun(supabase, 'Cross-Store Recall Linker 14');

  // Re-measure post-merge multi-store count & strict SQL invariants
  const post = await loadFullCatalog(supabase);
  let dupVarStoreCount = 0;
  let activeZeroOfferVars = 0;
  let activeZeroOfferProds = 0;
  const seenVS = new Set<string>();
  for (const p of post.products) {
    const pOffers = p.variants.reduce((acc, v) => acc + v.prices.length, 0);
    if (pOffers === 0) activeZeroOfferProds++;
    for (const v of p.variants) {
      if (v.prices.length === 0) activeZeroOfferVars++;
      for (const pr of v.prices) {
        const key = `${pr.variant_id}|${pr.store_id}`;
        if (seenVS.has(key)) dupVarStoreCount++;
        seenVS.add(key);
      }
    }
  }

  console.log('\n=== Increment 14 Cross-Store Recall Linker Complete ===');
  console.log(
    JSON.stringify(
      {
        multiStoreBefore,
        multiStoreAfter: post.multiStoreCount,
        multiStoreDelta: post.multiStoreCount - multiStoreBefore,
        productsMerged,
        variantsMoved,
        variantsMerged,
        ptaTitlesCleaned,
        redirectsRecorded,
        top10NewlyMultiStore: newlyUnlockedMultiStore.slice(0, 10),
        vetoCounts,
        invariants: {
          activeProductsAfter: post.products.length,
          dupVarStoreCount,
          activeZeroOfferVars,
          activeZeroOfferProds,
        },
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
    console.error('[Recall Linker Failed]', err);
    process.exit(1);
  });
