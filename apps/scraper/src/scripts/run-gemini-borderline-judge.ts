/**
 * Increment 15 Follow-Up — Live Gemini AI Judge Over Borderline Catalog Pairs
 *
 * Audits TWO high-value borderline buckets using Google AI Studio's free-tier
 * Gemini model (`gemini-3.5-flash-lite` by default, cached in `.crawl-state/ai-judge-cache.json`):
 *
 *   Bucket A (Unlinked Borderline Cross-Store Candidates):
 *     Two distinct active products sharing the same brand + category family +
 *     model/device key that deterministic rules held back (e.g. `cft_mismatch_strict`,
 *     `price_outlier_spread`, `tier_mismatch`, or `model_series_mismatch`).
 *     Verdicts of `SAME_PRODUCT_SAME_VARIANT` passing hard GPU/CPU/PTA/RAM/storage
 *     safety are eligible to link cleanly.
 *
 *   Bucket B (High-Spread Linked Multi-Store Variants, >= 50% spread):
 *     Multi-store variants where maxPrice / minPrice >= 1.50 (Sweep B).
 *     Compares the cheapest offer's URL-derived title vs the most expensive offer's
 *     URL-derived title to flag any hidden false merge that deterministic rules missed.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/run-gemini-borderline-judge.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/run-gemini-borderline-judge.ts --apply
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import * as cheerio from 'cheerio';
import {
  cleanCanonicalTitle,
  extractBaseModelKey,
  extractIdentitySignature,
  extractLeadingBrand,
  extractUrlSlugText,
  resolveCategoryFamily,
  buildSemanticBlockingKey,
  buildCanonicalVariantKey,
  canOffersMatch,
  normalizeProductName,
  generateProductSlug,
  extractShopifyPrimaryImageUrl,
  sanitizeShopifyImageUrl,
  isDeadOrLegacyImageUrl,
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
  brand_id: string | null;
  brand_name: string | null;
  brand_slug: string | null;
  category_id: string | null;
  category_slug: string;
  image_url: string | null;
  variants: LoadedVariant[];
}

const STRICT_APPLIANCE_PREFIXES = new Set(['hrf', 'hsu', 'hpu', 'hcf', 'prgd', 'prgf', 'prin', 'dwf', 'dwd', 'dpm']);
const NON_MODEL_CODE_CATEGORIES = new Set([
  'electronics', 'groceries-pantry', 'beauty-personal-care', 'health-pharmacy',
  'fashion-accessories', 'stationery-books', 'home-kitchen', 'baby-toys',
]);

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

function getDistinctStores(p: LoadedProduct): string[] {
  const s = new Set<string>();
  for (const v of p.variants) for (const pr of v.prices) s.add(pr.store_slug);
  return Array.from(s).sort();
}

function getMinPrice(p: LoadedProduct): number | null {
  const arr = p.variants.flatMap((v) => v.prices).filter((pr) => pr.price > 0).map((pr) => pr.price);
  return arr.length > 0 ? Math.min(...arr) : null;
}

function titleFromUrl(url: string): string {
  const slug = extractUrlSlugText(url);
  if (!slug) return '';
  return slug
    .split(/\s+/)
    .map((w) => (/\d/.test(w) && /[a-z]/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

async function fetchLiveOfferImage(url: string, storeSlug: string): Promise<string | null> {
  if (!url) return null;
  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  try {
    if (storeSlug === 'al-fatah' || storeSlug === 'telemart') {
      const u = new URL(url);
      const m = u.pathname.match(/\/products\/([^/?#]+)/i);
      if (m?.[1]) {
        const jsRes = await axios.get(`${u.origin}/products/${encodeURIComponent(m[1])}.js`, {
          headers: { 'User-Agent': ua },
          timeout: 8000,
        });
        const img = extractShopifyPrimaryImageUrl(jsRes.data);
        if (img && !isDeadOrLegacyImageUrl(img)) return img;
      }
    }
    const res = await axios.get(url, {
      headers: { 'User-Agent': ua },
      timeout: 8000,
      maxRedirects: 4,
    });
    if (res.status === 200 && typeof res.data === 'string') {
      const $ = cheerio.load(res.data);
      const og = $('meta[property="og:image"]').attr('content') || $('meta[name="twitter:image"]').attr('content');
      const clean = sanitizeShopifyImageUrl(og);
      if (clean && !isDeadOrLegacyImageUrl(clean)) return clean;
    }
  } catch {
    // Non-fatal; nightly backfill-missing-images.ts catches transient timeouts
  }
  return null;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const maxLinked = 200;
  const maxUnlinked = 100;

  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not set in environment.');
  }

  const supabase = createBulkSupabaseClient();
  console.log(`=== Live Gemini AI Judge on Borderline Pairs | mode=${apply ? 'APPLY' : 'DRY-RUN'} ===\n`);

  const [catRes, storeRes, brands] = await Promise.all([
    supabase.from('categories').select('id, slug'),
    supabase.from('stores').select('id, slug'),
    fetchPaged<{ id: string; name: string; slug: string }>(supabase, 'brands', 'id, name, slug'),
  ]);
  const catSlugById = new Map<string, string>((catRes.data || []).map((c: any) => [c.id, c.slug]));
  const storeSlugById = new Map<string, string>((storeRes.data || []).map((s: any) => [s.id, s.slug]));
  const brandById = new Map(brands.map((b) => [b.id, b]));
  const knownSlugs = new Set(brands.map((b) => b.slug.toLowerCase()));

  const [rawProducts, rawVariants, rawPrices] = await Promise.all([
    fetchPaged<any>(supabase, 'products', 'id, name, slug, brand_id, category_id, image_url', (q) => q.eq('is_active', true)),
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
      brand_id: p.brand_id ?? null,
      brand_name: b?.name ?? null,
      brand_slug: b?.slug ?? null,
      category_id: p.category_id ?? null,
      category_slug: p.category_id ? catSlugById.get(p.category_id) ?? 'electronics' : 'electronics',
      image_url: p.image_url ?? null,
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
  console.log(`Loaded ${products.length.toLocaleString()} active products, ${rawVariants.length.toLocaleString()} variants, ${rawPrices.length.toLocaleString()} prices.`);

  // ── Bucket A: Unlinked Borderline Cross-Store Candidates ──────────────────
  const blocks = new Map<string, LoadedProduct[]>();
  for (const p of products) {
    const clean = cleanCanonicalTitle(p.name, p.category_slug);
    const firstUrl = p.variants[0]?.prices[0]?.product_url || null;
    const sig = extractIdentitySignature(clean, firstUrl, p.category_slug);
    if (sig.isAccessory) continue;
    const lead = extractLeadingBrand(clean, knownSlugs, p.brand_slug || p.brand_name);
    const brand = (lead.brandSlug || p.brand_slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!brand || brand === 'unknown' || brand === 'generic') continue;
    const family = resolveCategoryFamily(p.category_slug, clean);
    const bmk = extractBaseModelKey(clean, brand, p.category_slug);

    let key: string | null = null;
    const semKey = buildSemanticBlockingKey(brand, p.category_slug, clean, firstUrl);
    if (semKey && (family === 'audio' || family === 'wearables' || family === 'mobile')) {
      key = `sem:${semKey}`;
    } else if (bmk.baseKey) {
      const parts = bmk.baseKey.split('|');
      const isDev = parts[0] === 'mobile' || parts[0] === 'tablet' || parts[0] === 'laptop';
      let rest = (isDev ? parts.slice(2) : parts.slice(1)).join('|');
      if (isDev && family === 'mobile') {
        rest = rest.replace(/\bgalaxy\b/g, ' ').replace(/\s+/g, ' ').trim();
      }
      if (rest) key = `bmk:${family}|${brand}|${rest}`;
    } else if (sig.applianceModels.length === 1 && STRICT_APPLIANCE_PREFIXES.has(sig.applianceModels[0].family)) {
      const am = sig.applianceModels[0];
      key = `app:${family}|${brand}|${am.family}-${am.number}${am.series2 ? `-${am.series2}` : ''}`;
    } else if (
      sig.exactFullModelCodes.length === 1 &&
      !NON_MODEL_CODE_CATEGORIES.has(family) &&
      sig.exactFullModelCodes[0] !== brand &&
      !knownSlugs.has(sig.exactFullModelCodes[0])
    ) {
      key = `code:${family}|${brand}|${sig.exactFullModelCodes[0]}`;
    }
    if (!key) continue;
    const arr = blocks.get(key);
    if (arr) arr.push(p);
    else blocks.set(key, [p]);
  }

  const bucketA: Array<{ input: BorderlinePairInput; prodA: LoadedProduct; prodB: LoadedProduct; veto: string }> = [];
  for (const [, list] of blocks.entries()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length && bucketA.length < maxUnlinked; i++) {
      for (let j = i + 1; j < list.length && bucketA.length < maxUnlinked; j++) {
        const a = list[i];
        const b = list[j];
        const sA = new Set(getDistinctStores(a));
        const sB = getDistinctStores(b);
        if (!sB.some((s) => !sA.has(s))) continue;
        const pA = getMinPrice(a);
        const pB = getMinPrice(b);
        const gate = canOffersMatch(
          { title: a.name, categorySlug: a.category_slug, url: a.variants[0]?.prices[0]?.product_url },
          { title: b.name, categorySlug: b.category_slug, url: b.variants[0]?.prices[0]?.product_url },
          { priceA: pA, priceB: pB }
        );
        if (gate.allowed) continue; // Already handled by deterministic linker
        // Keep only genuinely borderline vetoes (skip hard accessory/model_number mismatches)
        if (gate.vetoReason === 'accessory_mismatch') continue;
        bucketA.push({
          input: {
            id: `A|${a.id}|${b.id}`,
            titleA: a.name,
            priceA: pA,
            storeA: Array.from(sA).join(','),
            titleB: b.name,
            priceB: pB,
            storeB: sB.join(','),
            categoryFamily: resolveCategoryFamily(a.category_slug, a.name),
          },
          prodA: a,
          prodB: b,
          veto: gate.vetoReason || 'borderline',
        });
      }
    }
  }

  // ── Bucket B: High-Spread Linked Multi-Store Variants (>= 50% spread) ─────
  const bucketB: Array<{ input: BorderlinePairInput; prod: LoadedProduct; variant: LoadedVariant; low: LoadedPrice; high: LoadedPrice; ratio: number }> = [];
  for (const p of products) {
    for (const v of p.variants) {
      const valid = v.prices.filter((pr) => pr.price > 0).sort((x, y) => x.price - y.price);
      if (valid.length < 2) continue;
      const low = valid[0];
      const high = valid[valid.length - 1];
      const ratio = high.price / low.price;
      if (ratio < 1.5) continue;
      bucketB.push({
        input: {
          id: `B|${v.id}|${low.id}|${high.id}`,
          titleA: `${p.name} [${low.store_slug} URL: ${titleFromUrl(low.product_url)}]`,
          priceA: low.price,
          storeA: low.store_slug,
          titleB: `${p.name} [${high.store_slug} URL: ${titleFromUrl(high.product_url)}]`,
          priceB: high.price,
          storeB: high.store_slug,
          categoryFamily: resolveCategoryFamily(p.category_slug, p.name),
        },
        prod: p,
        variant: v,
        low,
        high,
        ratio,
      });
    }
  }
  bucketB.sort((a, b) => b.ratio - a.ratio);
  const bucketBTrimmed = bucketB.slice(0, maxLinked);

  console.log(`Bucket A (unlinked borderline cross-store pairs): ${bucketA.length}`);
  console.log(`Bucket B (linked multi-store >=50% spread pairs): ${bucketBTrimmed.length} / ${bucketB.length} total`);

  const allInputs = [...bucketA.map((x) => x.input), ...bucketBTrimmed.map((x) => x.input)];
  const aiRes = await judgeBorderlinePairs(allInputs);
  console.log('\n=== Gemini AI Judge Run Stats ===', {
    skipped: aiRes.skipped,
    borderlineCount: aiRes.borderlineCount,
    cachedHits: aiRes.cachedHits,
    newlyJudged: aiRes.newlyJudged,
  });

  const bucketACounts: Record<string, number> = {};
  const bucketAMerges: Array<{ item: (typeof bucketA)[number]; reason: string }> = [];
  for (const item of bucketA) {
    const v = aiRes.verdicts.get(item.input.id);
    const label = v?.verdict || 'UNJUDGED';
    bucketACounts[label] = (bucketACounts[label] || 0) + 1;
    if (v?.verdict === 'SAME_PRODUCT_SAME_VARIANT') {
      bucketAMerges.push({ item, reason: v.reason });
    }
  }

  const bucketBCounts: Record<string, number> = {};
  const bucketBDiff: Array<{ item: (typeof bucketBTrimmed)[number]; verdict: string; reason: string }> = [];
  for (const item of bucketBTrimmed) {
    const v = aiRes.verdicts.get(item.input.id);
    const label = v?.verdict || 'UNJUDGED';
    bucketBCounts[label] = (bucketBCounts[label] || 0) + 1;
    if (v && (v.verdict === 'DIFFERENT_PRODUCT' || v.verdict === 'SAME_PRODUCT_DIFF_VARIANT')) {
      bucketBDiff.push({ item, verdict: v.verdict, reason: v.reason });
    }
  }

  console.log('\nBucket A Verdict Breakdown:', bucketACounts);
  console.log(`Bucket A SAME_PRODUCT_SAME_VARIANT (${bucketAMerges.length}):`);
  for (const m of bucketAMerges.slice(0, 20)) {
    console.log(`  [Merge? veto=${m.item.veto}] "${m.item.prodA.name}" (${m.item.input.storeA} Rs.${m.item.input.priceA}) <-> "${m.item.prodB.name}" (${m.item.input.storeB} Rs.${m.item.input.priceB}) | ${m.reason}`);
  }

  console.log('\nBucket B Verdict Breakdown:', bucketBCounts);
  console.log(`Bucket B Flagged False Merges / Diff Variants (${bucketBDiff.length}):`);
  for (const d of bucketBDiff.slice(0, 25)) {
    console.log(`  [${d.verdict} ${d.item.ratio.toFixed(2)}x] "${d.item.prod.name}" | low=${d.item.low.store_slug} Rs.${d.item.low.price} (${titleFromUrl(d.item.low.product_url)}) vs high=${d.item.high.store_slug} Rs.${d.item.high.price} (${titleFromUrl(d.item.high.product_url)}) | ${d.reason}`);
  }

  if (!apply) {
    console.log('\n[DRY-RUN] Verdicts cached cleanly. Re-run with --apply to execute safe Gemini-confirmed splits.');
    return;
  }

  // 1. Safely split Bucket B DIFFERENT_PRODUCT items confirmed by Gemini (keeping higher-affinity offer on parent)
  let splitsApplied = 0;
  for (const d of bucketBDiff) {
    if (d.verdict !== 'DIFFERENT_PRODUCT') continue;
    const parentNorm = normalizeProductName(d.item.prod.name);
    const lowTitle = titleFromUrl(d.item.low.product_url);
    const highTitle = titleFromUrl(d.item.high.product_url);
    const tokScore = (t: string) => {
      const pSet = new Set(parentNorm.split(/\s+/).filter((w) => w.length >= 2));
      return normalizeProductName(t).split(/\s+/).filter((w) => pSet.has(w)).length;
    };
    const offerToSplit = tokScore(lowTitle) < tokScore(highTitle) ? d.item.low : d.item.high;
    const splitTitle = cleanCanonicalTitle(titleFromUrl(offerToSplit.product_url)) || `${d.item.prod.brand_name || ''} Product`.trim();
    if (!splitTitle || splitTitle.length < 4) continue;

    const liveImageUrl =
      (await fetchLiveOfferImage(offerToSplit.product_url, offerToSplit.store_slug)) ||
      (d.item.prod.image_url && !isDeadOrLegacyImageUrl(d.item.prod.image_url) ? d.item.prod.image_url : null);

    const { data: newProd, error: npErr } = await supabase
      .from('products')
      .insert({
        name: splitTitle,
        slug: `${generateProductSlug(d.item.prod.brand_name || 'item', splitTitle)}-${Math.random().toString(36).slice(2, 6)}`,
        brand_id: d.item.prod.brand_id,
        category_id: d.item.prod.category_id,
        image_url: liveImageUrl,
        normalized_name: normalizeProductName(splitTitle),
        is_active: true,
      })
      .select('id')
      .single();
    if (npErr || !newProd) continue;

    const sig = extractIdentitySignature(splitTitle, offerToSplit.product_url, d.item.prod.category_slug);
    const cvk = buildCanonicalVariantKey({ name: 'Default', ram_gb: sig.ramGb, storage_gb: sig.storageGb, pta_status: sig.ptaStatus }, d.item.prod.category_slug);
    const { data: newVar, error: nvErr } = await supabase
      .from('product_variants')
      .insert({
        product_id: newProd.id,
        name: cvk.displayLabel || 'Default',
        ram_gb: sig.ramGb,
        storage_gb: sig.storageGb,
        image_url: liveImageUrl,
        is_active: true,
      })
      .select('id')
      .single();
    if (nvErr || !newVar) continue;

    await supabase.from('prices').update({ variant_id: newVar.id }).eq('id', offerToSplit.id);
    await supabase.from('price_history').update({ variant_id: newVar.id }).eq('variant_id', offerToSplit.variant_id).eq('store_id', offerToSplit.store_id);
    splitsApplied++;
  }

  // 2. Safely merge Bucket A SAME_PRODUCT_SAME_VARIANT items confirmed by Gemini (1-variant-to-1-variant, zero dup stores)
  let mergesApplied = 0;
  const mergedIds = new Set<string>();
  const redirects: Array<{ old_slug: string; canonical_slug: string }> = [];
  for (const m of bucketAMerges) {
    const prodA = m.item.prodA;
    const prodB = m.item.prodB;
    if (mergedIds.has(prodA.id) || mergedIds.has(prodB.id)) continue;
    // Pick product with more stores as canonical winner
    const sA = getDistinctStores(prodA).length;
    const sB = getDistinctStores(prodB).length;
    const winner = sA >= sB ? prodA : prodB;
    const loser = sA >= sB ? prodB : prodA;
    if (winner.variants.length !== 1 || loser.variants.length !== 1) continue;
    const winVar = winner.variants[0];
    const loseVar = loser.variants[0];
    const winStores = new Set(winVar.prices.map((p) => p.store_id));
    let movedAny = false;
    for (const pr of loseVar.prices) {
      if (winStores.has(pr.store_id)) {
        await supabase.from('prices').delete().eq('id', pr.id);
      } else {
        await supabase.from('prices').update({ variant_id: winVar.id }).eq('id', pr.id);
        winStores.add(pr.store_id);
        movedAny = true;
      }
      await supabase.from('price_history').update({ variant_id: winVar.id }).eq('variant_id', loseVar.id).eq('store_id', pr.store_id);
    }
    if (!movedAny && loseVar.prices.length > 0) continue;
    await supabase.from('store_product_identifiers').delete().eq('variant_id', loseVar.id);
    await supabase.from('favorites').update({ variant_id: winVar.id }).eq('variant_id', loseVar.id);
    await supabase.from('price_alerts').update({ variant_id: winVar.id }).eq('variant_id', loseVar.id);
    const { count: remPrices } = await supabase.from('prices').select('id', { count: 'exact', head: true }).eq('variant_id', loseVar.id);
    if ((remPrices ?? 0) === 0) {
      await supabase.from('product_variants').delete().eq('id', loseVar.id);
      const { count: remVars } = await supabase.from('product_variants').select('id', { count: 'exact', head: true }).eq('product_id', loser.id);
      if ((remVars ?? 0) === 0) {
        if (loser.slug && winner.slug && loser.slug !== winner.slug) {
          redirects.push({ old_slug: loser.slug, canonical_slug: winner.slug });
        }
        await supabase.from('products').delete().eq('id', loser.id);
        mergedIds.add(loser.id);
        mergesApplied++;
      }
    }
  }

  if (redirects.length > 0) {
    await supabase.from('product_slug_redirects').upsert(redirects, { onConflict: 'old_slug' });
  }

  if (splitsApplied > 0 || mergesApplied > 0) {
    const stats = await finalizeBulkRun(supabase, 'Gemini Borderline Judge 15');
    console.log('\n[APPLY Summary]', { splitsApplied, mergesApplied, redirectsRecorded: redirects.length, databaseMb: stats?.databaseMb ?? null });
  } else {
    console.log('\n[APPLY Summary] No splits or merges required.');
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Gemini Borderline Judge Failed]', err);
    process.exit(1);
  });
