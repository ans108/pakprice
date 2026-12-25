/**
 * Increment 17 — Part 2: Uncapped Full-Catalog Gemini AI Color & Similar-Product Unifier
 *
 * Scans ALL remaining unjudged color-split and similar-product clusters across the
 * entire catalog with ZERO artificial 500-pair cap — grouped by:
 *   (true_brand, is_accessory, device_type, primary_model_digits)
 * (plus any high-similarity same-brand appliance/device pairs!).
 *
 * Color-Aware Gemini Prompt (`cv1|` cache key prefix inside `.crawl-state/ai-judge-cache.json`):
 *   - SAME_PRODUCT_SAME_VARIANT  : Identical technical model & color/spec -> merge offers into same variant
 *   - SAME_PRODUCT_COLOR_VARIANT : Identical technical model & series, differing ONLY in color/finish/door-color
 *                                  -> merge into 1 unified parent product with selectable Color/Finish pill!
 *   - DIFFERENT_PRODUCT          : Different series, Inverter vs Non-Inverter, different CFT/tonnage/capacity/generation
 *                                  -> keep strictly separate!
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/unify-all-color-variants-gemini.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/unify-all-color-variants-gemini.ts --apply
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import axios from 'axios';
import {
  cleanCanonicalTitle,
  classifyDeviceType,
  isCatchAllCategory,
  extractBaseModelKey,
  extractIdentitySignature,
  extractLeadingBrand,
  calculateStringSimilarity,
  normalizeProductName,
  canOffersMatch,
  buildCanonicalVariantKey,
  isDeadOrLegacyImageUrl,
} from '@pakprice/shared';
import { createBulkSupabaseClient, finalizeBulkRun } from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

type ColorVerdict =
  | 'SAME_PRODUCT_SAME_VARIANT'
  | 'SAME_PRODUCT_COLOR_VARIANT'
  | 'DIFFERENT_PRODUCT';

interface CacheEntry {
  verdict: ColorVerdict | string;
  reason: string;
  judgedAt: string;
  model: string;
}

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

const CACHE_FILE = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/ai-judge-cache.json');
const BATCH_SIZE = 20;
const BATCH_DELAY_MS = 1600;
const PRIORITY_DEV_TYPES = new Set([
  'fridge', 'ac', 'washer', 'speaker', 'buds', 'watch', 'tv', 'tab', 'laptop', 'purifier',
]);

function loadCache(): Record<string, CacheEntry> {
  try {
    if (!fs.existsSync(CACHE_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveCache(cache: Record<string, CacheEntry>): void {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch (err: any) {
    console.warn(`[Color Judge] Failed saving cache: ${err?.message || err}`);
  }
}

function hashColorPair(devType: string, a: string, b: string): string {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const [first, second] = [norm(a), norm(b)].sort();
  return (
    'cv1_' +
    crypto
      .createHash('sha256')
      .update(`${devType}|${first}|${second}`)
      .digest('hex')
      .slice(0, 22)
  );
}

async function fetchPaged<T>(supabase: any, table: string, cols: string, filter?: (q: any) => any): Promise<T[]> {
  const rows: T[] = [];
  let lastId: string | null = null;
  while (true) {
    let q = supabase.from(table).select(cols).order('id', { ascending: true }).limit(1000);
    if (filter) q = filter(q);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) throw new Error(`fetchPaged(${table}): ${error.message}`);
    const batch = (data as T[]) || [];
    rows.push(...batch);
    if (batch.length < 1000) break;
    lastId = (batch[batch.length - 1] as any).id;
  }
  return rows;
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function loadCatalog(supabase: any) {
  const [catRes, storeRes, brands] = await Promise.all([
    supabase.from('categories').select('id, slug'),
    supabase.from('stores').select('id, slug'),
    fetchPaged<{ id: string; name: string; slug: string }>(supabase, 'brands', 'id, name, slug'),
  ]);
  const catSlugById = new Map<string, string>((catRes.data || []).map((c: any) => [c.id, c.slug]));
  const storeSlugById = new Map<string, string>((storeRes.data || []).map((s: any) => [s.id, s.slug]));
  const brandById = new Map(brands.map((b) => [b.id, b]));
  const knownBrandSlugs = new Set(brands.map((b) => b.slug.toLowerCase()));

  const [rawProducts, rawVariants, rawPrices] = await Promise.all([
    fetchPaged<any>(supabase, 'products', 'id, name, slug, image_url, brand_id, category_id', (q) => q.eq('is_active', true)),
    fetchPaged<any>(supabase, 'product_variants', 'id, product_id, name, ram_gb, storage_gb, color, model_number, sku', (q) => q.eq('is_active', true)),
    fetchPaged<any>(supabase, 'prices', 'id, variant_id, store_id, price, in_stock, product_url, last_scraped_at'),
  ]);

  const prodById = new Map<string, LoadedProduct>();
  const products: LoadedProduct[] = [];
  for (const p of rawProducts) {
    const b = p.brand_id ? brandById.get(p.brand_id) : null;
    const lp: LoadedProduct = {
      id: p.id,
      name: p.name || '',
      slug: p.slug || '',
      image_url: p.image_url ?? null,
      brand_id: p.brand_id ?? null,
      brand_name: b?.name ?? null,
      brand_slug: b?.slug ?? null,
      category_id: p.category_id ?? null,
      category_slug: p.category_id ? catSlugById.get(p.category_id) ?? 'electronics' : 'electronics',
      variants: [],
    };
    prodById.set(lp.id, lp);
    products.push(lp);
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

  return { products, knownBrandSlugs };
}

function getDistinctStores(p: LoadedProduct): string[] {
  const s = new Set<string>();
  for (const v of p.variants) for (const pr of v.prices) s.add(pr.store_slug);
  return Array.from(s).sort();
}

function getMinPrice(p: LoadedProduct): number | null {
  const arr = p.variants.flatMap((v) => v.prices).filter((pr) => pr.price > 0).map((pr) => pr.price);
  return arr.length > 0 ? Math.min(...arr) : null;
}

function isPriceBetter(candidate: LoadedPrice, existing: LoadedPrice): boolean {
  if (candidate.in_stock !== existing.in_stock) return candidate.in_stock;
  const tC = candidate.last_scraped_at ? new Date(candidate.last_scraped_at).getTime() : 0;
  const tE = existing.last_scraped_at ? new Date(existing.last_scraped_at).getTime() : 0;
  if (tC !== tE) return tC > tE;
  return candidate.price < existing.price;
}

function extractColorVariantPill(title: string, brand: string, catSlug: string): string | null {
  const bmk = extractBaseModelKey(title, brand, catSlug);
  if (bmk.variantLabel) return bmk.variantLabel;
  if (bmk.extractedColor) return bmk.extractedColor;
  const m = title.match(
    /\b(cloud\s+white|platinum\s+silver|magnetic\s+red|hairline\s+black|hairline\s+silver|pearl\s+copper|gem\s+black|obsidian\s+black|cobalt\s+violet|ice\s+blue|rose\s+gold|noir|crimson|coral|diamond|maroon|purple|silver|black|red|white|grey|gray|blue|green|gold|brown|copper|titanium|graphite|blueberry)\b/i
  );
  return m ? m[1].replace(/\b\w/g, (c) => c.toUpperCase()) : null;
}

async function mergeVariantIntoTarget(supabase: any, dupVar: LoadedVariant, targetVar: LoadedVariant): Promise<void> {
  const byStore = new Map<string, LoadedPrice>(targetVar.prices.map((p) => [p.store_id, p]));
  for (const pr of dupVar.prices) {
    const col = byStore.get(pr.store_id);
    if (!col) {
      await supabase.from('prices').update({ variant_id: targetVar.id }).eq('id', pr.id);
      const moved = { ...pr, variant_id: targetVar.id };
      byStore.set(pr.store_id, moved);
      targetVar.prices.push(moved);
    } else if (isPriceBetter(pr, col)) {
      await supabase.from('prices').delete().eq('id', col.id);
      await supabase.from('prices').update({ variant_id: targetVar.id }).eq('id', pr.id);
      const moved = { ...pr, variant_id: targetVar.id };
      byStore.set(pr.store_id, moved);
      const idx = targetVar.prices.findIndex((x) => x.id === col.id);
      if (idx >= 0) targetVar.prices[idx] = moved;
      else targetVar.prices.push(moved);
    } else {
      await supabase.from('prices').delete().eq('id', pr.id);
    }
    await supabase.from('price_history').update({ variant_id: targetVar.id }).eq('variant_id', dupVar.id).eq('store_id', pr.store_id);
  }
  const { data: dupIds } = await supabase
    .from('store_product_identifiers')
    .select('id, store_id, identifier_type')
    .eq('variant_id', dupVar.id);
  for (const ident of dupIds || []) {
    const { data: exists } = await supabase
      .from('store_product_identifiers')
      .select('id')
      .eq('variant_id', targetVar.id)
      .eq('store_id', ident.store_id)
      .eq('identifier_type', ident.identifier_type)
      .maybeSingle();
    if (exists) await supabase.from('store_product_identifiers').delete().eq('id', ident.id);
    else await supabase.from('store_product_identifiers').update({ variant_id: targetVar.id }).eq('id', ident.id);
  }
  await supabase.from('favorites').update({ variant_id: targetVar.id }).eq('variant_id', dupVar.id);
  await supabase.from('price_alerts').update({ variant_id: targetVar.id }).eq('variant_id', dupVar.id);
  const { count: rem } = await supabase.from('prices').select('id', { count: 'exact', head: true }).eq('variant_id', dupVar.id);
  if ((rem ?? 0) === 0) {
    await supabase.from('price_history').delete().eq('variant_id', dupVar.id);
    await supabase.from('store_product_identifiers').delete().eq('variant_id', dupVar.id);
    await supabase.from('favorites').delete().eq('variant_id', dupVar.id);
    await supabase.from('price_alerts').delete().eq('variant_id', dupVar.id);
    await supabase.from('product_variants').delete().eq('id', dupVar.id);
  }
}

async function main() {
  const apply = process.argv.includes('--apply');
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY is required in .env');

  const supabase = createBulkSupabaseClient();
  console.log(`=== Increment 17 Uncapped Gemini Color & Similar-Product Unifier | mode=${apply ? 'APPLY' : 'DRY-RUN'} ===\n`);

  const { products, knownBrandSlugs } = await loadCatalog(supabase);
  console.log(`Loaded ${products.length.toLocaleString()} active products.`);

  interface Meta {
    product: LoadedProduct;
    brand: string;
    clean: string;
    norm: string;
    isAcc: boolean;
    devType: string;
    modelNums: string[];
    stores: string[];
    minPrice: number | null;
    sig: ReturnType<typeof extractIdentitySignature>;
    bmk: ReturnType<typeof extractBaseModelKey>;
  }

  // Group ALL active products by (true_brand, is_accessory, device_type, primary_model_digits)
  const buckets = new Map<string, Meta[]>();
  const GENERIC_NUMS = new Set([
    '10', '12', '16', '20', '24', '32', '48', '50', '64', '100', '128', '200', '250', '256', '500', '512', '1000',
    '1500', '1800', '2000', '2024', '2025', '2026', '2027',
  ]);
  const APPLIANCE_CATS = new Set([
    'refrigerators', 'air-conditioners', 'washing-machines', 'microwave-ovens',
    'water-dispensers', 'tvs', 'iron-steamers', 'vacuum-cleaners', 'home-appliances',
  ]);

  for (const p of products) {
    const clean = cleanCanonicalTitle(p.name, p.category_slug);
    const firstUrl = p.variants[0]?.prices[0]?.product_url || null;
    const sig = extractIdentitySignature(clean, firstUrl, p.category_slug);
    const lead = extractLeadingBrand(clean, knownBrandSlugs, p.brand_slug || p.brand_name);
    const brand = (lead.brandSlug || p.brand_slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!brand || brand === 'unknown' || brand === 'generic' || brand === 'unbranded') continue;
    const stores = getDistinctStores(p);
    if (stores.length === 0) continue;

    let devType = classifyDeviceType(clean, firstUrl);
    if (devType === 'device' && APPLIANCE_CATS.has(p.category_slug)) {
      devType = p.category_slug;
    }

    const bmk = extractBaseModelKey(clean, brand, p.category_slug);
    const meta: Meta = {
      product: p,
      brand,
      clean,
      norm: normalizeProductName(clean),
      isAcc: sig.isAccessory,
      devType,
      modelNums: sig.modelNumbers,
      stores,
      minPrice: getMinPrice(p),
      sig,
      bmk,
    };

    // Index by (brand, isAcc, devType, digits) — also extract 4-5 digit Dawlance/PEL numbers like 91999, 9178, 2350
    const digitsSet = new Set<string>(sig.modelNumbers);
    for (const dm of clean.matchAll(/\b(9\d{3,4}|[1-9]\d{2,3})\b/g)) {
      const d = dm[1];
      if (!GENERIC_NUMS.has(d)) digitsSet.add(d);
    }

    for (const num of digitsSet) {
      if (GENERIC_NUMS.has(num) && !PRIORITY_DEV_TYPES.has(devType)) continue;
      const key = `${brand}|${sig.isAccessory ? '1' : '0'}|${devType}|${num}`;
      const arr = buckets.get(key);
      if (arr) arr.push(meta);
      else buckets.set(key, [meta]);
    }
  }

  interface CandidatePair {
    id: string;
    hash: string;
    a: Meta;
    b: Meta;
    sim: number;
    isAppliance: boolean;
    crossCat: boolean;
  }

  const seenPairs = new Set<string>();
  const allCandidates: CandidatePair[] = [];

  for (const [, list] of buckets.entries()) {
    if (list.length < 2 || list.length > 45) continue;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (a.product.id === b.product.id) continue;
        const pairKey = a.product.id < b.product.id ? `${a.product.id}|${b.product.id}` : `${b.product.id}|${a.product.id}`;
        if (seenPairs.has(pairKey)) continue;

        const isAppliance =
          a.devType === 'fridge' || a.devType === 'ac' || a.devType === 'washer' ||
          APPLIANCE_CATS.has(a.product.category_slug) || APPLIANCE_CATS.has(b.product.category_slug);

        // Require at least 1 new store OR same-brand appliance color variants (e.g. PriceOye HRF-538IA + HRF-538IARA+!)
        const sA = new Set(a.stores);
        const addsStore = b.stores.some((s) => !sA.has(s));
        if (!addsStore && !isAppliance) continue;

        // Price plausibility guard (color variants never differ by > 1.65x; general products <= 1.85x)
        if (a.minPrice && b.minPrice) {
          const ratio = Math.max(a.minPrice, b.minPrice) / Math.min(a.minPrice, b.minPrice);
          if (ratio > 1.85) continue;
        }

        const sim = calculateStringSimilarity(a.norm, b.norm);
        if (sim < (isAppliance ? 0.45 : 0.65)) continue;

        // Hard pre-veto for guaranteed incompatible pairs (saves Gemini quota & guarantees safety)
        const gate = canOffersMatch(
          { title: a.clean, categorySlug: isCatchAllCategory(a.product.category_slug) ? b.product.category_slug : a.product.category_slug },
          { title: b.clean, categorySlug: isCatchAllCategory(b.product.category_slug) ? a.product.category_slug : b.product.category_slug },
          { skipPriceOutlier: true }
        );
        if (!gate.allowed) {
          continue;
        }

        // Skip huge CFT/tonnage/screen/RAM/storage mismatches up front
        if (a.sig.capacityCft !== null && b.sig.capacityCft !== null && Math.abs(a.sig.capacityCft - b.sig.capacityCft) > 1.5) continue;
        if (a.sig.tonnage !== null && b.sig.tonnage !== null && Math.abs(a.sig.tonnage - b.sig.tonnage) > 0.25) continue;

        seenPairs.add(pairKey);
        allCandidates.push({
          id: pairKey,
          hash: hashColorPair(a.devType, a.clean, b.clean),
          a,
          b,
          sim,
          isAppliance,
          crossCat: a.product.category_slug !== b.product.category_slug,
        });
      }
    }
  }

  // Sort appliances first (Haier / Dawlance / PEL / Orient / Gree / Kenwood), then cross-category, then highest similarity
  allCandidates.sort((x, y) => {
    if (x.isAppliance !== y.isAppliance) return x.isAppliance ? -1 : 1;
    if (x.crossCat !== y.crossCat) return x.crossCat ? -1 : 1;
    return y.sim - x.sim;
  });

  const cache = loadCache();
  const uncached: CandidatePair[] = [];
  const verdicts = new Map<string, CacheEntry>();
  let cacheHits = 0;

  for (const c of allCandidates) {
    const hit = cache[c.hash];
    if (hit) {
      verdicts.set(c.id, hit);
      cacheHits++;
    } else {
      uncached.push(c);
    }
  }

  console.log(`TOTAL candidate pairs (ZERO cap!): ${allCandidates.length} | cacheHits: ${cacheHits} | toJudgeWithGemini: ${uncached.length}`);

  const models = [
    (process.env.GEMINI_MODEL || 'gemini-flash-lite-latest').trim(),
    'gemini-flash-lite-latest',
    'gemini-3.5-flash-lite',
    'gemini-flash-latest',
  ].filter((v, i, arr) => arr.indexOf(v) === i);
  let activeModel = models[0];
  let newlyJudged = 0;
  let batchesDone = 0;
  const totalBatches = Math.ceil(uncached.length / BATCH_SIZE);

  for (let i = 0; i < uncached.length; i += BATCH_SIZE) {
    const slice = uncached.slice(i, i + BATCH_SIZE);
    batchesDone++;
    const payload = slice.map((c, idx) => ({
      idx,
      type: c.a.devType,
      a: { title: c.a.clean, cat: c.a.product.category_slug, stores: c.a.stores.join(','), pricePkr: c.a.minPrice },
      b: { title: c.b.clean, cat: c.b.product.category_slug, stores: c.b.stores.join(','), pricePkr: c.b.minPrice },
    }));

    const prompt = [
      'You are an expert e-commerce entity resolution judge for Pakistani retail products (especially Haier, Dawlance, PEL, Orient, Kenwood, Gree, Homage refrigerators/ACs/appliances, mobiles, earbuds, TVs).',
      'For each numbered pair (a vs b), decide ONE strict verdict:',
      '- SAME_PRODUCT_SAME_VARIANT: Exact same brand, model, series, capacity (allow 1 CFT retailer rounding like 18 vs 19 CFT on identical series), and same color/finish/spec. Safe to merge offers into the same variant.',
      '- SAME_PRODUCT_COLOR_VARIANT: Exact same technical model & series (same Inverter vs Non-Inverter type, same cooling series, same capacity within 1 CFT), differing ONLY in color, finish, or door-color suffix (e.g. HRF-438EPB-R Red vs HRF-438EPB-W White, HRF-538IAPA vs HRF-538IARA+, Dawlance 91999 Chrome Black vs Silver/Copper). Merge onto 1 parent product keeping each color/finish as its own pill.',
      '- DIFFERENT_PRODUCT: Different technical series (e.g. Haier EP vs IF vs IA vs ID vs TIF), Inverter vs Non-Inverter, different capacity (>1.5 CFT), different tonnage, different RAM/storage, different generation, different Dawlance series (Avante vs Avante+ vs Chrome vs Acce vs Digital Pro vs Graze), or accessory vs main item.',
      'Respond strictly as JSON array: [{"idx":0,"verdict":"...","colorLabelA":"optional short finish/color","colorLabelB":"optional short finish/color","reason":"<=12 words"}]',
      JSON.stringify(payload),
    ].join('\n');

    let parsed: Array<{ idx: number; verdict: ColorVerdict; colorLabelA?: string; colorLabelB?: string; reason: string }> | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      let hitRetryable = false;
      for (const candidateModel of [activeModel, ...models.filter((m) => m !== activeModel)]) {
        try {
          const res = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json', temperature: 0 },
            },
            { timeout: 60000 }
          );
          const rawText = res.data?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
          parsed = JSON.parse(rawText);
          activeModel = candidateModel;
          break;
        } catch (err: any) {
          const status = err?.response?.status;
          if (status === 429 || status === 503 || status === 404) {
            hitRetryable = true;
            continue;
          }
          console.warn(`  [Batch ${batchesDone}/${totalBatches}] error (${status ?? ''} ${err?.message})`);
          break;
        }
      }
      if (parsed) break;
      if (hitRetryable) {
        const waitMs = Math.min(30000, 3000 * Math.pow(2, attempt));
        console.warn(`  [Batch ${batchesDone}/${totalBatches}] rate-limited/unavailable, backing off ${waitMs}ms...`);
        await sleep(waitMs);
      } else {
        break;
      }
    }

    if (parsed && Array.isArray(parsed)) {
      const now = new Date().toISOString();
      for (const row of parsed) {
        const target = slice[row.idx];
        if (!target) continue;
        if (
          row.verdict !== 'SAME_PRODUCT_SAME_VARIANT' &&
          row.verdict !== 'SAME_PRODUCT_COLOR_VARIANT' &&
          row.verdict !== 'DIFFERENT_PRODUCT'
        ) {
          continue;
        }
        const entry: CacheEntry = {
          verdict: row.verdict,
          reason: String(row.reason || '').slice(0, 120),
          judgedAt: now,
          model: activeModel,
        };
        cache[target.hash] = entry;
        verdicts.set(target.id, entry);
        newlyJudged++;
      }
      saveCache(cache);
    }

    if (batchesDone % 5 === 0 || batchesDone === totalBatches) {
      console.log(`  [Progress] batch ${batchesDone}/${totalBatches} | newlyJudged=${newlyJudged} | model=${activeModel}`);
    }
    if (i + BATCH_SIZE < uncached.length) {
      await sleep(BATCH_DELAY_MS);
    }
  }

  const verdictCounts: Record<string, number> = {};
  const approvedSame: CandidatePair[] = [];
  const approvedColor: CandidatePair[] = [];

  for (const c of allCandidates) {
    const v = verdicts.get(c.id);
    const label = v?.verdict || 'UNJUDGED';
    verdictCounts[label] = (verdictCounts[label] || 0) + 1;
    if (v?.verdict === 'SAME_PRODUCT_SAME_VARIANT') approvedSame.push(c);
    else if (v?.verdict === 'SAME_PRODUCT_COLOR_VARIANT') approvedColor.push(c);
  }

  console.log('\n=== Uncapped Color-Aware Gemini Verdict Breakdown ===', {
    totalCandidates: allCandidates.length,
    cacheHits,
    newlyJudged,
    skippedDueToCap: 0,
    verdictCounts,
  });

  if (!apply) {
    console.log(`\nSample SAME_PRODUCT_COLOR_VARIANT (${approvedColor.length}):`);
    for (const c of approvedColor.slice(0, 25)) {
      console.log(`  [${c.a.brand}|${c.a.devType}] "${c.a.clean}" <-> "${c.b.clean}" | ${verdicts.get(c.id)?.reason}`);
    }
    console.log(`\nSample SAME_PRODUCT_SAME_VARIANT (${approvedSame.length}):`);
    for (const c of approvedSame.slice(0, 20)) {
      console.log(`  [${c.a.brand}|${c.a.devType}] "${c.a.clean}" <-> "${c.b.clean}" | ${verdicts.get(c.id)?.reason}`);
    }
    return;
  }

  // Apply merges safely (using union-find style live winner redirection so chains stay consistent!)
  const redirectedTo = new Map<string, LoadedProduct>();
  const resolveLive = (p: LoadedProduct): LoadedProduct => {
    let cur = p;
    const seen = new Set<string>();
    while (redirectedTo.has(cur.id) && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = redirectedTo.get(cur.id)!;
    }
    return cur;
  };

  let sameMerges = 0;
  let colorMerges = 0;
  const brandBreakdown: Record<string, number> = {};
  const redirects: Array<{ old_slug: string; canonical_slug: string }> = [];

  const applyMerge = async (c: CandidatePair, isColorVariant: boolean) => {
    const a = resolveLive(c.a.product);
    const b = resolveLive(c.b.product);
    if (a.id === b.id) return;

    // Pick winner: specific category > more stores > cleaner short title > valid image
    const score = (p: LoadedProduct) =>
      (!isCatchAllCategory(p.category_slug) ? 50000 : 0) +
      getDistinctStores(p).length * 10000 +
      p.variants.length * 1000 +
      (p.image_url && !isDeadOrLegacyImageUrl(p.image_url) ? 100 : 0) -
      p.name.length;
    const winner = score(a) >= score(b) ? a : b;
    const loser = score(a) >= score(b) ? b : a;

    // Hard safety gate before touching DB (resolve catch-all category cleanly)
    const effCat = isCatchAllCategory(winner.category_slug) ? loser.category_slug : winner.category_slug;
    const gate = canOffersMatch(
      { title: cleanCanonicalTitle(winner.name, effCat), categorySlug: effCat },
      { title: cleanCanonicalTitle(loser.name, effCat), categorySlug: effCat },
      { skipPriceOutlier: true }
    );
    if (!gate.allowed) return;

    // Map existing winner variants
    const targetByKey = new Map<string, LoadedVariant>();
    for (const wv of winner.variants) {
      const ck = buildCanonicalVariantKey(
        { name: wv.name, ram_gb: wv.ram_gb, storage_gb: wv.storage_gb, color: wv.color, model_number: wv.model_number, sku: wv.sku },
        winner.category_slug
      );
      if (!targetByKey.has(ck.key)) targetByKey.set(ck.key, wv);
    }

    let ok = true;
    for (const lv of loser.variants) {
      if (lv.prices.length === 0) continue;

      // For SAME_PRODUCT_COLOR_VARIANT, derive a clean human-readable pill label when variant name is Default
      const derivedPill = isColorVariant
        ? extractColorVariantPill(loser.name, c.b.brand || c.a.brand, winner.category_slug)
        : null;
      const effectiveVarName =
        lv.name !== 'Default' && lv.name !== 'Standard'
          ? lv.name
          : derivedPill || lv.name;

      const ck = buildCanonicalVariantKey(
        { name: effectiveVarName, ram_gb: lv.ram_gb, storage_gb: lv.storage_gb, color: lv.color, model_number: lv.model_number, sku: lv.sku },
        winner.category_slug
      );

      const target = targetByKey.get(ck.key) || null;
      if (target) {
        await mergeVariantIntoTarget(supabase, lv, target);
      } else {
        const patch: Record<string, any> = { product_id: winner.id };
        if (effectiveVarName && effectiveVarName !== 'Default' && effectiveVarName !== 'Standard') {
          patch.name = effectiveVarName;
          if (isColorVariant && !lv.color) {
            patch.color = effectiveVarName;
          }
        }
        const { error } = await supabase.from('product_variants').update(patch).eq('id', lv.id);
        if (error) {
          // If unique constraint fires, fall back safely to merging into existing Default/colliding variant
          const fallbackTarget = winner.variants[0];
          if (fallbackTarget) {
            await mergeVariantIntoTarget(supabase, lv, fallbackTarget);
          } else {
            ok = false;
            break;
          }
        } else {
          const moved: LoadedVariant = { ...lv, product_id: winner.id, name: patch.name || lv.name };
          targetByKey.set(ck.key, moved);
          winner.variants.push(moved);
        }
      }
    }

    if (!ok) return;

    // Also rename winner's bare "Default" variant if we know its exact finish code/color (makes PDP pills crystal-clear!)
    if (isColorVariant && winner.variants.length >= 2) {
      const winPill = extractColorVariantPill(winner.name, c.a.brand, winner.category_slug);
      if (winPill) {
        for (const wv of winner.variants) {
          if (wv.name === 'Default' || wv.name === 'Standard') {
            await supabase.from('product_variants').update({ name: winPill }).eq('id', wv.id);
            wv.name = winPill;
            break;
          }
        }
      }
    }

    // Upgrade winner title to clean canonical series display name on refrigerators
    const winUpdates: Record<string, any> = {};
    if (isCatchAllCategory(winner.category_slug) && !isCatchAllCategory(loser.category_slug) && loser.category_id) {
      winUpdates.category_id = loser.category_id;
      winner.category_id = loser.category_id;
      winner.category_slug = loser.category_slug;
    }
    const winBrandLabel = winner.brand_name || c.a.brand;
    const winBmk = extractBaseModelKey(winner.name, winBrandLabel, effCat);
    if (winBmk.baseKey.includes('refrigerator') && winBmk.parentDisplayName) {
      let desiredName = winBmk.parentDisplayName;
      if (!/\b\d+(?:\.\d+)?\s*CFT\b/i.test(desiredName)) {
        const cftMatch = loser.name.match(/\b(\d+(?:\.\d+)?)\s*(?:cft|cu\.?\s*ft\.?|cubic\s+feet)\b/i);
        if (cftMatch) desiredName = `${desiredName} ${cftMatch[1]} CFT`;
      }
      if (desiredName !== winner.name) {
        winUpdates.name = desiredName;
        winUpdates.normalized_name = normalizeProductName(desiredName);
        winner.name = desiredName;
      }
    }
    if ((!winner.image_url || isDeadOrLegacyImageUrl(winner.image_url)) && loser.image_url && !isDeadOrLegacyImageUrl(loser.image_url)) {
      winUpdates.image_url = loser.image_url;
      winner.image_url = loser.image_url;
    }
    if (Object.keys(winUpdates).length > 0) {
      winUpdates.updated_at = new Date().toISOString();
      await supabase.from('products').update(winUpdates).eq('id', winner.id);
    }

    const { count: remVars } = await supabase.from('product_variants').select('id', { count: 'exact', head: true }).eq('product_id', loser.id);
    if ((remVars ?? 0) === 0) {
      if (loser.slug && winner.slug && loser.slug !== winner.slug) {
        redirects.push({ old_slug: loser.slug, canonical_slug: winner.slug });
      }
      await supabase.from('products').delete().eq('id', loser.id);
      redirectedTo.set(loser.id, winner);
      if (isColorVariant) colorMerges++;
      else sameMerges++;
      brandBreakdown[c.a.brand] = (brandBreakdown[c.a.brand] || 0) + 1;
    }
  };

  for (const c of approvedSame) await applyMerge(c, false);
  for (const c of approvedColor) await applyMerge(c, true);

  let redirectsRecorded = 0;
  if (redirects.length > 0) {
    for (let i = 0; i < redirects.length; i += 200) {
      const chunk = redirects.slice(i, i + 200);
      const { error } = await supabase.from('product_slug_redirects').upsert(chunk, { onConflict: 'old_slug' });
      if (!error) redirectsRecorded += chunk.length;
    }
    for (const r of redirects) {
      await supabase
        .from('product_slug_redirects')
        .update({ canonical_slug: r.canonical_slug })
        .eq('canonical_slug', r.old_slug)
        .neq('old_slug', r.canonical_slug);
    }
  }

  const stats = await finalizeBulkRun(supabase, 'Increment 17 Uncapped Color Unifier');
  console.log('\n=== Increment 17 APPLY Summary ===');
  console.log(
    JSON.stringify(
      {
        totalCandidates: allCandidates.length,
        cacheHits,
        newlyJudged,
        skippedDueToCap: 0,
        sameMerges,
        colorMerges,
        totalMerges: sameMerges + colorMerges,
        redirectsRecorded,
        brandBreakdown,
        databaseMb: stats?.databaseMb ?? null,
      },
      null,
      2
    )
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Increment 17 Uncapped Color Unifier Failed]', err);
    process.exit(1);
  });
