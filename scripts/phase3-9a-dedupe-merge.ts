/**
 * Increment 9A — Phase 3: Catalog Enrichment, Mis-Attached Model Repair & Deterministic Cross-Store Deduplication
 *
 * Strategy:
 *   0. Audit existing DB rows for corrupted model-code attachments (e.g., Shophive tcl-43s51k stuck inside
 *      TCL 43S59K, or Telemart h50s800ux stuck inside H43S80EUX) and backfill compact RAM/storage ("12/256")
 *      + missing brand_id / category_id / is_active reconciliation.
 *   1. Deterministic Cross-Store Deduplication & Merge:
 *        - Evaluates active single-store branded products against other stores sharing exact brand_id
 *        - Uses strict ProductMatcher + deterministic Brand + Model-Code (`extractSpecificModelCodes`)
 *        - Strictly enforces isConflictingProductFamily (tiers, pack sizes, screen sizes, accessories,
 *          Roman gen, distinct model codes) and variant spec compatibility (RAM/Storage/Color).
 *        - Moves prices, price_history, and store_product_identifiers with 0 duplicate (variant_id, store_id)
 *          rows and deactivates empty merged shells (0 active 0-offer products/variants).
 */

import fs from 'fs';
import path from 'path';
import {
  Product,
  ProductVariant,
  decodeHtmlEntities,
  extractRamFromTitle,
  extractSpecificModelCodes,
  extractStorageFromTitle,
  hasPackSizeConflict,
  isConflictingProductFamily,
  normalizeModelNumber,
  normalizeProductName,
  specsCompatible,
} from '@pakprice/shared';
import { ProductMatcher } from '../apps/scraper/src/services/ProductMatcher';
import { ProductRepository } from '../apps/scraper/src/repositories/ProductRepository';
import { ScrapedProductSchemaType } from '../apps/scraper/src/types/scraperTypes';
import {
  ensureExtendedCategories,
  loadCatalogMeta,
  resolveBrandName,
} from './lib/ingest-helpers';
import { resolveCanonicalCategorySlug } from './lib/batch-runner';
import { createSupabaseAdmin, enforce9aStorageGuardrail } from './lib/phase2-9a-utils';

async function fetchAll(supabase: any, table: string, select: string): Promise<any[]> {
  const rows: any[] = [];
  const PAGE = 1000;
  let offset = 0;
  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select(select)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(`Failed reading ${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return rows;
}

function rawSlugFromUrl(rawUrl: string): string {
  try {
    const seg = new URL(rawUrl).pathname.split('/').filter(Boolean).pop() || '';
    return seg.replace(/\.html?$/i, '').trim();
  } catch {
    return rawUrl;
  }
}

function titleFromSlugUrl(rawUrl: string): string {
  const seg = rawSlugFromUrl(rawUrl);
  return seg
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

const STEP0A_NON_MODEL = /^(?:\d+(?:x\d+)+|\d+(?:ml|l|g|gm|gms|kg|mg|w|kw|v|mah|gb|tb|mm|cm|m|ft|inch|inches|hz|fps|slice|slices|pack|packs|pcs|caps|tabs|sheets|ply|ltr|ltrs|dpi|strip|strips|pound|pounds|piece|pieces|person|meter|meters|year|years|month|months|bottle|bottles|tablet|tablets|sachet|sachets|unit|units|btu|ton|tons|volt|volts|amp|amps|way|pin|pins|core|cores|port|ports|watt|watts))$/i;
const STEP0A_STOP_PREFIX = /^(?:men|women|boys|girls|kids|baby|edt|edp|eau|cable|wire|scrub|cream|lotion|soap|wash|gel|oil|spray|store|card|with|from|pack|set|box|jar|tab|tub|bottle|strip|inch|plus|mini|pro|max|free|dual|pack|piece|only)$/i;

function extractRealModelsForStep0A(text: string): string[] {
  const decoded = decodeHtmlEntities(text);
  const rawCodes = extractSpecificModelCodes(decoded).filter((c) => !STEP0A_NON_MODEL.test(c));
  const folded = new Set<string>(rawCodes);
  const pairMatches = decoded.matchAll(/\b([a-z]{1,4})\s+(\d{3,5}[a-z0-9]{0,5})\b/gi);
  for (const m of pairMatches) {
    if (STEP0A_STOP_PREFIX.test(m[1])) continue;
    if (STEP0A_NON_MODEL.test(m[2])) continue;
    if (/\d+(?:ml|mg|gm|kg|gb|tb|mah|mm|cm|dpi|hz|w|kw)$/i.test(m[2])) continue;
    const tok = `${m[1]}${m[2]}`.toLowerCase();
    if (tok.length >= 4 && !STEP0A_NON_MODEL.test(tok)) folded.add(tok);
  }
  return Array.from(folded);
}

function editDistLe1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      edits++;
      if (edits > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else {
        i++;
        j++;
      }
    }
  }
  return true;
}

function modelCodesCompatible(pName: string, urlTitle: string, a: string[], b: string[]): boolean {
  const pNoSpace = decodeHtmlEntities(pName).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const uNoSpace = urlTitle.toLowerCase().replace(/[^a-z0-9]+/g, '');
  for (const x of a) {
    if (uNoSpace.includes(x)) return true;
  }
  for (const y of b) {
    if (pNoSpace.includes(y)) return true;
  }
  const aJoined = a.join('');
  const bJoined = b.join('');
  for (const x of a) {
    if (bJoined.includes(x)) return true;
    for (const y of b) {
      if (x === y || x.startsWith(y) || y.startsWith(x) || x.endsWith(y) || y.endsWith(x)) {
        return true;
      }
      const xDigits = x.replace(/[^0-9]/g, '');
      const yDigits = y.replace(/[^0-9]/g, '');
      if (xDigits.length >= 4 && xDigits === yDigits && editDistLe1(x, y)) {
        return true;
      }
      if (aJoined.includes(y)) return true;
    }
  }
  return false;
}

async function main() {
  const supabase = createSupabaseAdmin();
  console.log('\n=================================================================');
  console.log('INCREMENT 9A PHASE 3 — REPAIR, ENRICHMENT & MODEL-CODE DEDUPE');
  console.log('=================================================================\n');

  const preStats = await enforce9aStorageGuardrail(supabase, 'Pre-Phase 3 9A');
  await ensureExtendedCategories(supabase);
  const meta = await loadCatalogMeta(supabase);

  const [prices, variants, products, stores] = await Promise.all([
    fetchAll(supabase, 'prices', 'id, variant_id, store_id, price, original_price, shipping_fee, in_stock, product_url, updated_at'),
    fetchAll(supabase, 'product_variants', 'id, product_id, name, model_number, gtin, ram_gb, storage_gb, color, is_active'),
    fetchAll(supabase, 'products', 'id, name, normalized_name, slug, brand_id, category_id, image_url, is_active'),
    fetchAll(supabase, 'stores', 'id, slug, name, is_active'),
  ]);

  const storeBySlug = new Map(stores.map((s: any) => [s.slug, s]));
  const storeSlugById = new Map(stores.map((s: any) => [s.id, s.slug]));
  const variantById = new Map<string, any>(variants.map((v: any) => [v.id, v]));
  const productByIdRaw = new Map<string, any>(products.map((p: any) => [p.id, p]));
  const pricesByVariantId = new Map<string, any[]>();
  const variantsByProductId = new Map<string, any[]>();

  for (const v of variants) {
    if (!variantsByProductId.has(v.product_id)) variantsByProductId.set(v.product_id, []);
    variantsByProductId.get(v.product_id)!.push(v);
  }
  for (const pr of prices) {
    if (!pricesByVariantId.has(pr.variant_id)) pricesByVariantId.set(pr.variant_id, []);
    pricesByVariantId.get(pr.variant_id)!.push(pr);
  }

  // Step 0A: Repair mis-attached existing DB offers whose URL model code conflicts with parent product name
  let repairedMisattached = 0;
  const step0aRepairedProductIds = new Set<string>();
  for (const pr of prices) {
    const v = variantById.get(pr.variant_id);
    if (!v) continue;
    const p = productByIdRaw.get(v.product_id);
    if (!p || !p.is_active) continue;

    const pCodes = extractRealModelsForStep0A(p.name);
    if (pCodes.length === 0) continue;

    const urlTitle = titleFromSlugUrl(pr.product_url);
    const urlCodes = extractRealModelsForStep0A(urlTitle);
    if (urlCodes.length === 0) continue;

    if (modelCodesCompatible(p.name, urlTitle, pCodes, urlCodes)) continue;

    // Confirmed model-code conflict between offer URL slug and product title (e.g. tcl-43s51k inside TCL 43S59K)
    const cleanTitle = urlTitle;
    const norm = normalizeProductName(cleanTitle);
    const brandName = resolveBrandName(cleanTitle, null, meta);
    const bObj = brandName ? meta.brandsByLowerName.get(brandName.toLowerCase()) : null;
    const catSlug = resolveCanonicalCategorySlug(cleanTitle, null, pr.product_url, meta);
    const cObj = meta.categoriesBySlug.get(catSlug);
    const newSlugBase = `${(bObj?.slug || 'item')}-${norm}`.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120);
    const newSlug = `${newSlugBase}-${Math.random().toString(36).slice(2, 6)}`;

    let newProd: any = null;
    let npErr: any = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const ins = await supabase
        .from('products')
        .insert({
          name: cleanTitle,
          normalized_name: norm,
          slug: attempt === 1 ? newSlug : `${newSlug}-${attempt}`,
          brand_id: bObj?.id ?? p.brand_id ?? null,
          category_id: cObj?.id ?? p.category_id ?? null,
          image_url: p.image_url,
          is_active: true,
        })
        .select()
        .single();
      newProd = ins.data;
      npErr = ins.error;
      if (!npErr && newProd) break;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
    if (npErr || !newProd) {
      console.error(`  [Step 0A ERR] product insert failed for ${pr.id} (${cleanTitle}):`, npErr?.message || npErr);
      continue;
    }

    const ram = extractRamFromTitle(cleanTitle);
    const storage = extractStorageFromTitle(cleanTitle);
    let newVar: any = null;
    let nvErr: any = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const insV = await supabase
        .from('product_variants')
        .insert({
          product_id: newProd.id,
          name: ram || storage ? [ram ? `${ram}GB` : null, storage ? `${storage}GB` : null].filter(Boolean).join(' / ') : 'Default',
          ram_gb: ram ?? v.ram_gb,
          storage_gb: storage ?? v.storage_gb,
          is_active: true,
          normalized_name: [ram ? `${ram}gb` : null, storage ? `${storage}gb` : null].filter(Boolean).join(' '),
        })
        .select()
        .single();
      newVar = insV.data;
      nvErr = insV.error;
      if (!nvErr && newVar) break;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
    if (nvErr || !newVar) {
      console.error(`  [Step 0A ERR] variant insert failed for ${pr.id}:`, nvErr?.message || nvErr);
      continue;
    }

    await supabase.from('prices').update({ variant_id: newVar.id }).eq('id', pr.id);
    await supabase.from('price_history').update({ variant_id: newVar.id }).eq('variant_id', v.id).eq('store_id', pr.store_id);
    await supabase.from('store_product_identifiers').update({ variant_id: newVar.id }).eq('variant_id', v.id).eq('store_id', pr.store_id);

    // Update local state cleanly
    products.push(newProd);
    variants.push(newVar);
    productByIdRaw.set(newProd.id, newProd);
    variantById.set(newVar.id, newVar);
    variantsByProductId.set(newProd.id, [newVar]);
    pricesByVariantId.set(v.id, (pricesByVariantId.get(v.id) || []).filter((x) => x.id !== pr.id));
    pricesByVariantId.set(newVar.id, [pr]);
    pr.variant_id = newVar.id;

    repairedMisattached++;
    step0aRepairedProductIds.add(newProd.id);
    console.log(
      `  [Step 0A Repair #${repairedMisattached}] Detached ${storeSlugById.get(pr.store_id)} "${cleanTitle}" from "${p.name}" -> "${newProd.name}"`
    );
  }

  // Step 0B: Backfill compact RAM/storage (e.g. "12/256") on single-variant active products missing specs
  let variantSpecsBackfilled = 0;
  for (const p of products) {
    if (!p.is_active) continue;
    const pVars = variantsByProductId.get(p.id) || [];
    if (pVars.length !== 1) continue;
    const v = pVars[0];
    if (v.ram_gb != null && v.storage_gb != null) continue;
    const exRam = extractRamFromTitle(p.name);
    const exSto = extractStorageFromTitle(p.name);
    const patch: Record<string, any> = {};
    if (v.ram_gb == null && exRam != null) {
      patch.ram_gb = exRam;
      v.ram_gb = exRam;
    }
    if (v.storage_gb == null && exSto != null) {
      patch.storage_gb = exSto;
      v.storage_gb = exSto;
    }
    if (Object.keys(patch).length > 0) {
      const rVal = v.ram_gb;
      const sVal = v.storage_gb;
      patch.name = [rVal ? `${rVal}GB` : null, sVal ? `${sVal >= 1024 ? `${sVal / 1024}TB` : `${sVal}GB`}` : null, v.color || null].filter(Boolean).join(' / ') || 'Default';
      await supabase.from('product_variants').update(patch).eq('id', v.id);
      variantSpecsBackfilled++;
    }
  }

  // Step 0C: Reconcile is_active + brand_id + category_id + normalized_name
  const electronicsCat = meta.categoriesBySlug.get('electronics');
  const variantIdsWithPrice = new Set<string>(prices.map((pr: any) => pr.variant_id));
  const productIdsWithPrice = new Set<string>();
  const firstOfferUrlByProductId = new Map<string, string>();
  for (const v of variants) {
    if (variantIdsWithPrice.has(v.id)) productIdsWithPrice.add(v.product_id);
  }
  for (const pr of prices) {
    const v = variantById.get(pr.variant_id);
    if (v && !firstOfferUrlByProductId.has(v.product_id)) {
      firstOfferUrlByProductId.set(v.product_id, pr.product_url);
    }
  }

  const varActivate = variants.filter((v) => variantIdsWithPrice.has(v.id) && !v.is_active).map((v) => v.id);
  const varDeactivate = variants.filter((v) => !variantIdsWithPrice.has(v.id) && v.is_active).map((v) => v.id);
  for (let i = 0; i < varActivate.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: true }).in('id', varActivate.slice(i, i + 200));
  }
  for (let i = 0; i < varDeactivate.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: false }).in('id', varDeactivate.slice(i, i + 200));
  }
  for (const v of variants) v.is_active = variantIdsWithPrice.has(v.id);

  let brandsFilled = 0;
  let categoriesFixed = 0;
  const prodUpdates: Array<{ id: string; updates: Record<string, any> }> = [];
  for (const p of products) {
    const hasPrice = productIdsWithPrice.has(p.id);
    const updates: Record<string, any> = {};
    if (hasPrice && !p.is_active) {
      updates.is_active = true;
      p.is_active = true;
    } else if (!hasPrice && p.is_active) {
      updates.is_active = false;
      p.is_active = false;
    }
    if (hasPrice) {
      if (!p.brand_id) {
        const bName = resolveBrandName(p.name, null, meta);
        const bObj = bName ? meta.brandsByLowerName.get(bName.toLowerCase()) : undefined;
        if (bObj) {
          updates.brand_id = bObj.id;
          p.brand_id = bObj.id;
          brandsFilled++;
        }
      }
      // Enrich multi-store tablet title when surviving title dropped "Tab" (e.g., PriceOye "Samsung S11 Ultra 12/256 Wifi" merged w/ Shophive "Samsung Galaxy Tab S11 Ultra...")
      if (!/\btab\b/i.test(p.name)) {
        const pVarIds = (variantsByProductId.get(p.id) || []).map((vv) => vv.id);
        const urls = pVarIds.flatMap((vid) => (pricesByVariantId.get(vid) || []).map((pr: any) => String(pr.product_url || '')));
        const tabUrl = urls.find((u) => /galaxy-tab-s\d+/i.test(u) || /shophive\.com\/.*galaxy-tab/i.test(u));
        if (tabUrl) {
          try {
            const resp = await fetch(tabUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36' }, signal: AbortSignal.timeout(10000) });
            if (resp.ok) {
              const html = await resp.text();
              const h1Match = html.match(/<h1[^>]*class="[^"]*page-title[^"]*"[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i) || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
              const liveTitle = h1Match ? decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';
              if (liveTitle && /\btab\b/i.test(liveTitle) && liveTitle.length > p.name.length) {
                updates.name = liveTitle;
                p.name = liveTitle;
                const bObj = meta.brandsByLowerName.get((resolveBrandName(liveTitle, null, meta) || 'samsung').toLowerCase());
                if (bObj) {
                  updates.brand_id = bObj.id;
                  p.brand_id = bObj.id;
                }
                console.log(`  [Step 0C Enrich] Upgraded title -> "${liveTitle}"`);
              }
            }
          } catch {}
        }
      }
      if (!p.category_id || (electronicsCat && p.category_id === electronicsCat.id)) {
        const inferredSlug = resolveCanonicalCategorySlug(p.name, null, firstOfferUrlByProductId.get(p.id) || null, meta);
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
    if (Object.keys(updates).length > 0) prodUpdates.push({ id: p.id, updates });
  }

  let uCur = 0;
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      while (true) {
        const i = uCur++;
        if (i >= prodUpdates.length) break;
        await supabase.from('products').update(prodUpdates[i].updates).eq('id', prodUpdates[i].id);
      }
    })
  );

  console.log(
    `[Step 0 Complete] repairedMisattached=${repairedMisattached}, specsBackfilled=${variantSpecsBackfilled}, ` +
      `brandsFilled=${brandsFilled}, categoriesFixed=${categoriesFixed}, updatedProducts=${prodUpdates.length}`
  );

  // Step 1: Deterministic Model-Code + Strict ProductMatcher Cross-Store Deduplication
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
    if (!productRepPrice.has(v.product_id)) productRepPrice.set(v.product_id, Number(pr.price));
  }

  const brandNameById = new Map<string, string>();
  const brandByNormName = new Map<string, any>();
  for (const b of meta.brandListDesc) {
    brandNameById.set(b.id, b.name);
    brandByNormName.set(normalizeProductName(b.name), b);
    brandByNormName.set(b.name.toLowerCase().trim(), b);
  }

  // Build fast brand-scoped inverted indexes (both word tokens AND specific alphanumeric model codes)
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
    for (const mc of extractSpecificModelCodes(p.name)) {
      if (!tMap.has(mc)) tMap.set(mc, new Set());
      tMap.get(mc)!.add(p.id);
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

  const storePriority = new Map<string, number>([
    [storeBySlug.get('al-fatah')?.id || '', 1],
    [storeBySlug.get('shophive')?.id || '', 2],
    [storeBySlug.get('naheed')?.id || '', 3],
    [storeBySlug.get('telemart')?.id || '', 4],
    [storeBySlug.get('priceoye')?.id || '', 5],
  ]);

  const repairedOnly = process.argv.includes('--repaired-only');
  const singleStoreCandidates = products
    .filter((p) => {
      if (repairedOnly && !step0aRepairedProductIds.has(p.id)) return false;
      if (!p.is_active || !p.brand_id) return false;
      const stSet = productStoreSets.get(p.id);
      if (!stSet || stSet.size !== 1) return false;
      const vars = (variantsByProductId.get(p.id) || []).filter((v) => v.is_active);
      return vars.length === 1 && (pricesByVariantId.get(vars[0].id) || []).length === 1;
    })
    .sort((a, b) => {
      const aRep = step0aRepairedProductIds.has(a.id) ? 0 : 1;
      const bRep = step0aRepairedProductIds.has(b.id) ? 0 : 1;
      if (aRep !== bRep) return aRep - bRep;
      const sa = Array.from(productStoreSets.get(a.id) || [])[0] || '';
      const sb = Array.from(productStoreSets.get(b.id) || [])[0] || '';
      return (storePriority.get(sa) || 9) - (storePriority.get(sb) || 9);
    });

  console.log(`\n[Step 1 Cross-Match Dedupe] Evaluating ${singleStoreCandidates.length} single-store branded products...`);

  let evaluated = 0;
  let mergedByModelCode = 0;
  let mergedByOtherTiers = 0;
  const deactivatedIds = new Set<string>();
  const allowedMethods = new Set(['brand_model', 'brand_model_code', 'exact_specs', 'strong_specs', 'fuzzy']);

  for (const srcProd of singleStoreCandidates) {
    if (deactivatedIds.has(srcProd.id) || !productById.has(srcProd.id)) continue;
    const srcVar = (variantsByProductId.get(srcProd.id) || []).find((v) => v.is_active);
    if (!srcVar) continue;
    const srcPrice = (pricesByVariantId.get(srcVar.id) || [])[0];
    if (!srcPrice) continue;
    const srcStoreId = srcPrice.store_id;

    const scrapedObj: ScrapedProductSchemaType = {
      storeSlug: storeSlugById.get(srcStoreId) || 'naheed',
      sourceUrl: srcPrice.product_url,
      sourceIdentifier: srcVar.id,
      sourceIdentifierType: 'product_id',
      name: srcProd.name,
      brand: brandNameById.get(srcProd.brand_id) || null,
      modelNumber: srcVar.model_number || null,
      sku: null,
      gtin: null,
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
      if (isConflictingProductFamily(srcProd.name, p.name)) return false;
      const pTarget = productRepPrice.get(p.id) || 0;
      const pSrc = Number(srcPrice.price);
      if (pTarget > 0 && pSrc > 0) {
        const ratio = Math.max(pTarget, pSrc) / Math.min(pTarget, pSrc);
        if (ratio > 3.5) return false;
      }
      return true;
    };

    const matcher = new ProductMatcher();
    const scopedRepo: Partial<ProductRepository> & Record<string, any> = {
      getVariantByGtin: async () => null,
      getVariantByIdentifier: async () => null,
      getVariantByStoreUrl: async () => null,
      getVariantsByModelNumber: async (normModel: string) =>
        (variantsByNormModel.get(normModel.toLowerCase().trim()) || []).filter((e) => isEligibleTarget(e.product)),
      getBrandByName: async (name: string) => {
        const b = meta.brandsByLowerName.get(name.trim().toLowerCase());
        return b ? { ...b, normalized_name: normalizeProductName(b.name), logo_url: null, created_at: '' } : null;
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
      searchProductsByNameSimilarity: async (normName: string, brandId: string | null, limit = 30) => {
        if (!brandId) return [];
        const tMap = brandTokenMap.get(brandId);
        if (!tMap) return [];
        const baseTokens = normName.toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
        const mcTokens = extractSpecificModelCodes(srcProd.name);
        const mcSet = new Set(mcTokens);
        const searchTokens = Array.from(new Set([...baseTokens, ...mcTokens]));

        const scores = new Map<string, number>();
        for (const tok of searchTokens) {
          const ids = tMap.get(tok);
          if (!ids) continue;
          const weight = mcSet.has(tok) ? 6 : /\d/.test(tok) ? 3 : 1;
          for (const pid of ids) scores.set(pid, (scores.get(pid) || 0) + weight);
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
          ) return v;
        }
        for (const v of vars) {
          if (specsCompatible(ramGb, v.ram_gb) && specsCompatible(storageGb, v.storage_gb)) return v;
        }
        return null;
      },
      getVariantById: async (variantId: string) => variantById.get(variantId) || null,
      getProductById: async (productId: string) => productById.get(productId) || null,
    };
    (matcher as any).productRepo = scopedRepo;

    evaluated++;
    const matchRes = await matcher.match(scrapedObj, srcStoreId);
    if (matchRes.status !== 'matched' || !matchRes.variant || !matchRes.product) continue;
    if (!matchRes.method || !allowedMethods.has(matchRes.method)) continue;
    if (matchRes.confidence < 0.85) continue;

    const targetVar = matchRes.variant;
    const targetProd = matchRes.product;
    const pairKey = `${targetVar.id}:${srcStoreId}`;
    if (existingPairSet.has(pairKey)) continue;

    const { error: moveErr } = await supabase
      .from('prices')
      .update({ variant_id: targetVar.id, updated_at: new Date().toISOString() })
      .eq('id', srcPrice.id);
    if (moveErr) continue;

    await supabase.from('price_history').update({ variant_id: targetVar.id }).eq('variant_id', srcVar.id).eq('store_id', srcStoreId);
    const { error: idErr } = await supabase
      .from('store_product_identifiers')
      .update({ variant_id: targetVar.id })
      .eq('variant_id', srcVar.id)
      .eq('store_id', srcStoreId);
    if (idErr) {
      await supabase.from('store_product_identifiers').delete().eq('variant_id', srcVar.id).eq('store_id', srcStoreId);
    }

    await supabase.from('product_variants').update({ is_active: false }).eq('id', srcVar.id);
    await supabase.from('products').update({ is_active: false }).eq('id', srcProd.id);

    existingPairSet.delete(`${srcVar.id}:${srcStoreId}`);
    existingPairSet.add(pairKey);
    deactivatedIds.add(srcProd.id);
    srcProd.is_active = false;
    srcVar.is_active = false;
    if (!productStoreSets.has(targetProd.id)) productStoreSets.set(targetProd.id, new Set());
    productStoreSets.get(targetProd.id)!.add(srcStoreId);

    if (matchRes.method === 'brand_model_code') mergedByModelCode++;
    else mergedByOtherTiers++;

    const totalMerged = mergedByModelCode + mergedByOtherTiers;
    if (totalMerged <= 40 || totalMerged % 100 === 0) {
      console.log(
        `  [Dedupe Merge #${totalMerged}] "${srcProd.name.slice(0, 40)}" -> "${targetProd.name.slice(0, 40)}" (${matchRes.method}, ${matchRes.confidence.toFixed(2)})`
      );
    }
  }

  // Step 2: Final empty-shell reconciliation so 0 active 0-offer products/variants exist
  const [finalVariants, finalPrices, finalProds] = await Promise.all([
    fetchAll(supabase, 'product_variants', 'id, product_id, is_active'),
    fetchAll(supabase, 'prices', 'variant_id, store_id'),
    fetchAll(supabase, 'products', 'id, is_active'),
  ]);
  const fVarWithPrice = new Set<string>(finalPrices.map((p: any) => p.variant_id));
  const fProdWithPrice = new Set<string>();
  const fProdStores = new Map<string, Set<string>>();
  const fVarToProd = new Map<string, string>(finalVariants.map((v: any) => [v.id, v.product_id]));

  for (const pr of finalPrices) {
    const pid = fVarToProd.get(pr.variant_id);
    if (!pid) continue;
    fProdWithPrice.add(pid);
    if (!fProdStores.has(pid)) fProdStores.set(pid, new Set());
    fProdStores.get(pid)!.add(pr.store_id);
  }

  const deactFinalVars = finalVariants.filter((v) => v.is_active && !fVarWithPrice.has(v.id)).map((v) => v.id);
  const deactFinalProds = finalProds.filter((p) => p.is_active && !fProdWithPrice.has(p.id)).map((p) => p.id);
  for (let i = 0; i < deactFinalVars.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: false }).in('id', deactFinalVars.slice(i, i + 200));
  }
  for (let i = 0; i < deactFinalProds.length; i += 200) {
    await supabase.from('products').update({ is_active: false }).in('id', deactFinalProds.slice(i, i + 200));
  }

  const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const p of finalProds) {
    if (!p.is_active || !fProdWithPrice.has(p.id)) continue;
    const cnt = fProdStores.get(p.id)?.size || 0;
    if (cnt >= 1) dist[Math.min(cnt, 5)] = (dist[Math.min(cnt, 5)] || 0) + 1;
  }

  const postStats = await enforce9aStorageGuardrail(supabase, 'Post-Phase 3 9A');
  const rPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/9a-dedupe-report.json');
  const prevReport =
    repairedOnly && fs.existsSync(rPath) ? JSON.parse(fs.readFileSync(rPath, 'utf8')) : null;
  const report = {
    generatedAt: new Date().toISOString(),
    repairedMisattached: (prevReport?.repairedMisattached || 0) + repairedMisattached,
    variantSpecsBackfilled: (prevReport?.variantSpecsBackfilled || 0) + variantSpecsBackfilled,
    brandsFilled: (prevReport?.brandsFilled || 0) + brandsFilled,
    categoriesFixed: (prevReport?.categoriesFixed || 0) + categoriesFixed,
    evaluatedSingleStore: prevReport ? prevReport.evaluatedSingleStore + evaluated : evaluated,
    mergedByModelCode: (prevReport?.mergedByModelCode || 0) + mergedByModelCode,
    mergedByOtherTiers: (prevReport?.mergedByOtherTiers || 0) + mergedByOtherTiers,
    totalMerged: (prevReport?.totalMerged || 0) + mergedByModelCode + mergedByOtherTiers,
    multiStoreDistribution: dist,
    totalMultiStore2Plus: (dist[2] || 0) + (dist[3] || 0) + (dist[4] || 0) + (dist[5] || 0),
    dbBeforeMb: prevReport?.dbBeforeMb ?? preStats.databaseMb,
    dbAfterMb: postStats.databaseMb,
    pctOfQuota: postStats.pctOfQuota,
  };

  fs.mkdirSync(path.dirname(rPath), { recursive: true });
  fs.writeFileSync(rPath, JSON.stringify(report, null, 2), 'utf8');
  console.log('\nPhase 3 9A Complete:', JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
