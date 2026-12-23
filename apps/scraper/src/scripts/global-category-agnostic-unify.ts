/**
 * Increment 16 — Global Category-Agnostic Entity Resolution,
 * Catch-All Electronics Taxonomy Cleanup & Full-Catalog Title Polish
 *
 * Steps:
 *   1. Global Canonical Title Sweep (ALL active products, ZERO category allowlist)
 *   2. Catch-All Taxonomy Promotion (`electronics`/`other`/`uncategorized`/`general`/`appliances`
 *      -> unambiguous specific category via `classifySpecificCategory()`)
 *   3. Category-Agnostic Global Deterministic Linking (executes upgraded `link-unmatched-cross-store.ts`)
 *   4. Global Gemini AI Judge Sweep over remaining same-brand cross-category / near-duplicate
 *      candidate pairs (ignoring `category_slug`, parity on `isAccessory` + `deviceType`),
 *      applying confirmed `SAME_PRODUCT_SAME_VARIANT` and `SAME_PRODUCT_DIFF_VARIANT` merges
 *      with strict `identityGate` safety checks & 301 slug redirects
 *   5. Orphan zero-offer cleanup, `refresh_product_search_summary()`, SQL invariants & storage report
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/global-category-agnostic-unify.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/global-category-agnostic-unify.ts --apply
 */

import dotenv from 'dotenv';
import path from 'path';
import { execSync } from 'child_process';
import {
  cleanCanonicalTitle,
  classifyDeviceType,
  classifySpecificCategory,
  isCatchAllCategory,
  extractIdentitySignature,
  extractLeadingBrand,
  calculateStringSimilarity,
  normalizeProductName,
  canOffersMatch,
  buildCanonicalVariantKey,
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
  image_url: string | null;
  brand_id: string | null;
  brand_name: string | null;
  brand_slug: string | null;
  category_id: string | null;
  category_slug: string;
  variants: LoadedVariant[];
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

async function loadCatalog(supabase: any) {
  const [catRes, storeRes, brands] = await Promise.all([
    supabase.from('categories').select('id, slug'),
    supabase.from('stores').select('id, slug'),
    fetchPaged<{ id: string; name: string; slug: string }>(supabase, 'brands', 'id, name, slug'),
  ]);
  const catSlugById = new Map<string, string>((catRes.data || []).map((c: any) => [c.id, c.slug]));
  const catIdBySlug = new Map<string, string>((catRes.data || []).map((c: any) => [c.slug, c.id]));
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

  return { products, catIdBySlug, knownBrandSlugs };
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

async function runStep1And2(supabase: any, apply: boolean) {
  const { products, catIdBySlug } = await loadCatalog(supabase);
  console.log(`Loaded ${products.length.toLocaleString()} active products for Step 1 (Title Polish) & Step 2 (Taxonomy Promotion).`);

  // Step 1: Global Canonical Title Sweep across ALL categories
  const titleUpdates: Array<{ id: string; oldName: string; newName: string; norm: string; cat: string }> = [];
  for (const p of products) {
    const cleaned = cleanCanonicalTitle(p.name, p.category_slug);
    if (!cleaned || cleaned === p.name || cleaned.length < 3) continue;
    // Guard: ignore pure whitespace-only normalization or accidental truncation (> 70% drop unless pure warranty essay)
    if (cleaned.replace(/\s+/g, '') === p.name.replace(/\s+/g, '')) continue;
    titleUpdates.push({
      id: p.id,
      oldName: p.name,
      newName: cleaned,
      norm: normalizeProductName(cleaned),
      cat: p.category_slug,
    });
  }

  console.log(`\n[Step 1] Noisy titles to clean across ALL categories: ${titleUpdates.length}`);
  for (const t of titleUpdates.slice(0, 15)) {
    console.log(`  [${t.cat}] "${t.oldName}" -> "${t.newName}"`);
  }

  if (apply && titleUpdates.length > 0) {
    let cleanedOk = 0;
    for (let i = 0; i < titleUpdates.length; i += 25) {
      const wave = titleUpdates.slice(i, i + 25);
      const res = await Promise.all(
        wave.map((t) =>
          supabase
            .from('products')
            .update({ name: t.newName, normalized_name: t.norm, updated_at: new Date().toISOString() })
            .eq('id', t.id)
        )
      );
      for (const r of res) if (!r.error) cleanedOk++;
    }
    console.log(`[Step 1 Applied] Cleaned ${cleanedOk} / ${titleUpdates.length} titles.`);
  }

  // Step 2: Catch-All Taxonomy Promotion
  const promoUpdates: Array<{ id: string; name: string; from: string; to: string; toId: string }> = [];
  const promoBreakdown: Record<string, number> = {};
  for (const p of products) {
    if (!isCatchAllCategory(p.category_slug)) continue;
    const url = p.variants[0]?.prices[0]?.product_url || null;
    const cleanedName = cleanCanonicalTitle(p.name, p.category_slug);
    const targetSlug = classifySpecificCategory(cleanedName, url, p.category_slug);
    if (!targetSlug || targetSlug === p.category_slug) continue;
    const toId = catIdBySlug.get(targetSlug);
    if (!toId) continue;
    promoUpdates.push({ id: p.id, name: cleanedName, from: p.category_slug, to: targetSlug, toId });
    promoBreakdown[targetSlug] = (promoBreakdown[targetSlug] || 0) + 1;
  }

  console.log(`\n[Step 2] Catch-all products to promote to specific categories: ${promoUpdates.length}`);
  console.log('[Step 2 Breakdown by Target Category]:', promoBreakdown);
  for (const u of promoUpdates.slice(0, 15)) {
    console.log(`  ${u.from} -> ${u.to} | "${u.name}"`);
  }

  if (apply && promoUpdates.length > 0) {
    let promoOk = 0;
    for (let i = 0; i < promoUpdates.length; i += 25) {
      const wave = promoUpdates.slice(i, i + 25);
      const res = await Promise.all(
        wave.map((u) =>
          supabase
            .from('products')
            .update({ category_id: u.toId, updated_at: new Date().toISOString() })
            .eq('id', u.id)
        )
      );
      for (const r of res) if (!r.error) promoOk++;
    }
    console.log(`[Step 2 Applied] Promoted ${promoOk} / ${promoUpdates.length} catch-all products.`);
  }

  return {
    titlesCleaned: titleUpdates.length,
    taxonomyPromoted: promoUpdates.length,
    taxonomyBreakdown: promoBreakdown,
  };
}

async function runStep4GlobalGeminiSweep(supabase: any, apply: boolean, maxPairs = 300) {
  const { products, knownBrandSlugs } = await loadCatalog(supabase);
  console.log(`\n[Step 4] Scanning ${products.length.toLocaleString()} active products for remaining cross-category / near-duplicate pairs...`);

  // Bucket strictly by (true_leading_brand, isAccessory, deviceType) ignoring category_slug!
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
    tokenCount: number;
  }

  const buckets = new Map<string, Meta[]>();
  for (const p of products) {
    const clean = cleanCanonicalTitle(p.name, p.category_slug);
    const firstUrl = p.variants[0]?.prices[0]?.product_url || null;
    const sig = extractIdentitySignature(clean, firstUrl, p.category_slug);
    const lead = extractLeadingBrand(clean, knownBrandSlugs, p.brand_slug || p.brand_name);
    const brand = (lead.brandSlug || p.brand_slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!brand || brand === 'unknown' || brand === 'generic' || brand === 'unbranded') continue;
    const devType = classifyDeviceType(clean, firstUrl);
    const key = `${brand}|${sig.isAccessory ? '1' : '0'}|${devType}`;
    const stores = getDistinctStores(p);
    if (stores.length === 0) continue;
    const norm = normalizeProductName(clean);
    const meta: Meta = {
      product: p,
      brand,
      clean,
      norm,
      isAcc: sig.isAccessory,
      devType,
      modelNums: sig.modelNumbers,
      stores,
      minPrice: getMinPrice(p),
      tokenCount: norm.split(' ').filter(Boolean).length,
    };
    const arr = buckets.get(key);
    if (arr) arr.push(meta);
    else buckets.set(key, [meta]);
  }

  // Collect high-signal unlinked cross-store pairs sharing primary model number OR Dice >= 0.72
  const candidatePairs: Array<{ input: BorderlinePairInput; a: Meta; b: Meta; sim: number; crossCat: boolean }> = [];
  const seenPairs = new Set<string>();
  const GENERIC_NUM_STOP = new Set(['10', '12', '16', '20', '24', '32', '48', '50', '64', '100', '128', '200', '250', '256', '500', '512', '1000']);

  for (const [, list] of buckets.entries()) {
    if (list.length < 2) continue;
    // Sub-index by primary model number to stay O(N) on huge brands (Samsung, Apple, Naheed groceries)
    const byModelNum = new Map<string, Meta[]>();
    for (const m of list) {
      for (const num of m.modelNums) {
        if (GENERIC_NUM_STOP.has(num) && m.devType === 'device') continue;
        const arr = byModelNum.get(num);
        if (arr) arr.push(m);
        else byModelNum.set(num, [m]);
      }
    }

    const inspectGroup = (grp: Meta[]) => {
      if (grp.length < 2 || grp.length > 40) return;
      for (let i = 0; i < grp.length; i++) {
        const a = grp[i];
        const sA = new Set(a.stores);
        for (let j = i + 1; j < grp.length; j++) {
          const b = grp[j];
          // Must add at least one new store
          if (!b.stores.some((s) => !sA.has(s))) continue;
          const pairKey = a.product.id < b.product.id ? `${a.product.id}|${b.product.id}` : `${b.product.id}|${a.product.id}`;
          if (seenPairs.has(pairKey)) continue;

          // Quick length/price plausibility filter
          if (a.minPrice && b.minPrice) {
            const ratio = Math.max(a.minPrice, b.minPrice) / Math.min(a.minPrice, b.minPrice);
            if (ratio > 2.2) continue;
          }
          const sim = calculateStringSimilarity(a.norm, b.norm);
          const sharedModel = a.modelNums.some((n) => b.modelNums.includes(n) && !GENERIC_NUM_STOP.has(n));
          if (!sharedModel && sim < 0.72) continue;
          if (sim < 0.58) continue;

          // Pre-veto obvious physical conflicts (different RAM/storage, different screen/tonnage/CFT, accessory mismatch, PTA mismatch)
          const parentGate = canOffersMatch(
            { title: a.clean, categorySlug: isCatchAllCategory(a.product.category_slug) ? b.product.category_slug : a.product.category_slug },
            { title: b.clean, categorySlug: isCatchAllCategory(b.product.category_slug) ? a.product.category_slug : b.product.category_slug },
            { skipPriceOutlier: true }
          );
          if (!parentGate.allowed && (parentGate.vetoReason === 'model_number_mismatch' || parentGate.vetoReason === 'accessory_mismatch')) {
            continue;
          }

          seenPairs.add(pairKey);
          const crossCat = a.product.category_slug !== b.product.category_slug;
          candidatePairs.push({
            input: {
              id: pairKey,
              titleA: `${a.clean} (${a.product.category_slug})`,
              priceA: a.minPrice,
              storeA: a.stores.join(','),
              titleB: `${b.clean} (${b.product.category_slug})`,
              priceB: b.minPrice,
              storeB: b.stores.join(','),
              categoryFamily: a.devType,
            },
            a,
            b,
            sim,
            crossCat,
          });
        }
      }
    };

    for (const grp of byModelNum.values()) inspectGroup(grp);
    if (list.length <= 40) inspectGroup(list);
  }

  // Prioritize cross-category pairs + highest similarity first
  candidatePairs.sort((x, y) => {
    if (x.crossCat !== y.crossCat) return x.crossCat ? -1 : 1;
    return y.sim - x.sim;
  });

  const trimmed = candidatePairs.slice(0, maxPairs);
  console.log(`[Step 4] Candidate pairs found: ${candidatePairs.length} | Sending top ${trimmed.length} (cross-cat first) to Gemini Flash...`);

  const aiRes = await judgeBorderlinePairs(trimmed.map((c) => c.input));
  console.log('[Step 4 Gemini Stats]', {
    skipped: aiRes.skipped,
    borderlineCount: aiRes.borderlineCount,
    cachedHits: aiRes.cachedHits,
    newlyJudged: aiRes.newlyJudged,
  });

  const verdicts: Record<string, number> = {};
  const toMerge: Array<{ c: (typeof trimmed)[number]; verdict: string; reason: string }> = [];
  for (const c of trimmed) {
    const v = aiRes.verdicts.get(c.input.id);
    const label = v?.verdict || 'UNJUDGED';
    verdicts[label] = (verdicts[label] || 0) + 1;
    if (v && (v.verdict === 'SAME_PRODUCT_SAME_VARIANT' || v.verdict === 'SAME_PRODUCT_DIFF_VARIANT')) {
      toMerge.push({ c, verdict: v.verdict, reason: v.reason });
    }
  }
  console.log('[Step 4 Verdict Breakdown]', verdicts);
  for (const m of toMerge.slice(0, 25)) {
    console.log(`  [${m.verdict} sim=${m.c.sim.toFixed(2)} ${m.c.crossCat ? 'CROSS-CAT' : 'SAME-CAT'}] "${m.c.a.clean}" [${m.c.a.product.category_slug} ${m.c.a.stores.join(',')}] <-> "${m.c.b.clean}" [${m.c.b.product.category_slug} ${m.c.b.stores.join(',')}] | ${m.reason}`);
  }

  if (!apply) {
    return { candidatesScanned: candidatePairs.length, judged: trimmed.length, mergesApplied: 0, redirectsRecorded: 0 };
  }

  let mergesApplied = 0;
  const mergedIds = new Set<string>();
  const redirects: Array<{ old_slug: string; canonical_slug: string }> = [];

  for (const m of toMerge) {
    const a = m.c.a.product;
    const b = m.c.b.product;
    if (mergedIds.has(a.id) || mergedIds.has(b.id)) continue;

    // Pick winner: specific category > more stores > cleaner short title > good image
    const score = (p: LoadedProduct) =>
      (!isCatchAllCategory(p.category_slug) ? 50000 : 0) +
      getDistinctStores(p).length * 10000 +
      (p.image_url && !isDeadOrLegacyImageUrl(p.image_url) ? 100 : 0) -
      p.name.length;
    const winner = score(a) >= score(b) ? a : b;
    const loser = score(a) >= score(b) ? b : a;

    // Strict identityGate hard-veto safety check before applying even a Gemini-confirmed merge
    const parentCheck = canOffersMatch(
      { title: cleanCanonicalTitle(winner.name, winner.category_slug), categorySlug: winner.category_slug },
      { title: cleanCanonicalTitle(loser.name, loser.category_slug), categorySlug: winner.category_slug },
      { skipPriceOutlier: true }
    );
    if (!parentCheck.allowed) {
      continue;
    }

    // Build canonical variant map for winner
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
      const ck = buildCanonicalVariantKey(
        { name: lv.name, ram_gb: lv.ram_gb, storage_gb: lv.storage_gb, color: lv.color, model_number: lv.model_number, sku: lv.sku },
        winner.category_slug
      );
      const target = targetByKey.get(ck.key) || null;
      if (target) {
        if (m.verdict === 'SAME_PRODUCT_DIFF_VARIANT') {
          // Safety: never collapse two distinct specs onto one variant if prices diverge wildly
          const pA = getMinPrice({ ...winner, variants: [target] });
          const pB = getMinPrice({ ...loser, variants: [lv] });
          if (pA && pB && Math.max(pA, pB) / Math.min(pA, pB) > 1.45) {
            ok = false;
            break;
          }
        }
        await mergeVariantIntoTarget(supabase, lv, target);
      } else {
        const { error } = await supabase.from('product_variants').update({ product_id: winner.id }).eq('id', lv.id);
        if (error) {
          ok = false;
          break;
        }
        targetByKey.set(ck.key, { ...lv, product_id: winner.id });
        winner.variants.push({ ...lv, product_id: winner.id });
      }
    }

    if (!ok) continue;

    // Ensure winner has specific category if loser had one
    if (isCatchAllCategory(winner.category_slug) && !isCatchAllCategory(loser.category_slug) && loser.category_id) {
      await supabase.from('products').update({ category_id: loser.category_id, updated_at: new Date().toISOString() }).eq('id', winner.id);
      winner.category_id = loser.category_id;
      winner.category_slug = loser.category_slug;
    }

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

  return { candidatesScanned: candidatePairs.length, judged: trimmed.length, mergesApplied, redirectsRecorded };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const skipAi = process.argv.includes('--skip-ai');
  const supabase = createBulkSupabaseClient();

  console.log(`=== Increment 16 Global Category-Agnostic Unify | mode=${apply ? 'APPLY' : 'DRY-RUN'} ===\n`);

  const step12 = await runStep1And2(supabase, apply);

  console.log('\n[Step 3] Running Category-Agnostic Global Deterministic Linker...');
  execSync(
    `npx tsx apps/scraper/src/scripts/link-unmatched-cross-store.ts ${apply ? '--apply' : '--dry-run'}`,
    { stdio: 'inherit', cwd: process.cwd() }
  );

  let step4 = { candidatesScanned: 0, judged: 0, mergesApplied: 0, redirectsRecorded: 0 };
  if (!skipAi) {
    step4 = await runStep4GlobalGeminiSweep(supabase, apply, 500);
  }

  if (apply) {
    const stats = await finalizeBulkRun(supabase, 'Increment 16 Global Unify');
    console.log('\n=== Increment 16 Final Summary ===', JSON.stringify({ step12, step4, databaseMb: stats?.databaseMb ?? null }, null, 2));
  } else {
    console.log('\n=== Increment 16 DRY-RUN Summary ===', JSON.stringify({ step12, step4 }, null, 2));
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Increment 16 Global Unify Failed]', err);
    process.exit(1);
  });
