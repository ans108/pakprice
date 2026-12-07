/**
 * Increment 10B.1 — Phase 2: Database Cleanup for iPhones (Null-Storage / PTA / Multi-Variant)
 * & Naheed Color-Duplicate / Short-Name Smartphones (e.g. Samsung A07)
 *
 * 1. Moves stray phone accessories (cases, handsfree, cables, protectors) accidentally categorized as `mobiles`
 *    to `mobile-accessories` / `headphones-audio` / `electronics`.
 * 2. Audits ALL active Apple iPhone 11–18 phones:
 *    - Verifies Shopify `?variant=` storage tiers (via live store `.json`) and URL storage tokens so wrong-storage
 *      offers (e.g. Telemart 512GB Rs 605,000 inside 256GB iPhone 17 Pro, or Shophive 128GB + PriceOye 512GB inside
 *      null-storage Default iPhone 16) are relocated to their true `storage_gb` variant.
 *    - Backfills missing `storage_gb` on Default variants from title/URL.
 *    - Keeps PTA Approved vs Non-PTA vs JV strictly isolated (`phonePtaCompatible` + price ratio guard).
 *    - Unifies duplicate `(brand, modelKey, ptaStatus)` iPhone cards (e.g. iPhone 17 Pro 256GB + 512GB + 1TB)
 *      into 1 canonical product with selectable storage variants (`256GB`, `512GB`, `1TB`).
 * 3. Uses shared `extractPhoneModelKey` from `@pakprice/shared` to backfill null RAM/storage and merge all
 *    remaining color-duplicate / short-name smartphones (e.g. Naheed `Samsung A07 ... Dust Protected ... Green`,
 *    `,B Light Voilet`, `4 + 128GB`) into their canonical product & exact `(ram_gb, storage_gb)` variant.
 * 4. Guarantees 0 duplicate `(variant_id, store_id)` rows, deactivates emptied variants/products, and
 *    refreshes `product_search_summary()`.
 *
 * Usage:
 *   npx tsx scripts/phase2-10b1-dedupe-phones.ts [--dry-run]
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { createClient } from '@supabase/supabase-js';
import {
  extractPhoneModelKey,
  extractRamFromTitle,
  extractStorageFromTitle,
  isConflictingProductFamily,
  normalizeProductName,
  phonePtaCompatible,
  PhonePtaStatus,
} from '@pakprice/shared';
import { enforceDbStorageGuardrail } from '../apps/scraper/src/scripts/crawl-checkpoint';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const DRY_RUN = process.argv.includes('--dry-run');
const HARD_ABORT_MB = 440;

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
if (!supabaseUrl || !supabaseKey) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}
const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function fetchAll<T = any>(
  table: string,
  cols: string,
  filterFn?: (q: any) => any,
  orderCol = 'id'
): Promise<T[]> {
  const PAGE = 1000;
  let countQ = supabase.from(table).select(orderCol, { count: 'exact', head: true });
  if (filterFn) countQ = filterFn(countQ);
  const { count, error: countErr } = await countQ;
  if (countErr) throw new Error(`fetchAll(${table}) count failed: ${countErr.message}`);
  const total = count ?? 0;
  if (total === 0) return [];

  const offsets: number[] = [];
  for (let o = 0; o < total; o += PAGE) offsets.push(o);

  const out: T[] = [];
  const WAVE = 8;
  for (let i = 0; i < offsets.length; i += WAVE) {
    const wave = offsets.slice(i, i + WAVE);
    const results = await Promise.all(
      wave.map(async (off) => {
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            let q = supabase
              .from(table)
              .select(cols)
              .order(orderCol, { ascending: true })
              .range(off, off + PAGE - 1)
              .abortSignal(AbortSignal.timeout(20000));
            if (filterFn) q = filterFn(q);
            const { data, error } = await q;
            if (error) throw new Error(error.message);
            return (data as T[]) || [];
          } catch (e: any) {
            if (attempt >= 3) throw e;
            await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
          }
        }
        return [] as T[];
      })
    );
    for (const r of results) out.push(...r);
  }
  return out;
}

async function fetchChunkedIn<T = any>(
  table: string,
  cols: string,
  inCol: string,
  ids: string[],
  filterFn?: (q: any) => any
): Promise<T[]> {
  if (ids.length === 0) return [];
  const CHUNK = 120;
  const WAVE = 6;
  const slices: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) slices.push(ids.slice(i, i + CHUNK));

  const out: T[] = [];
  for (let i = 0; i < slices.length; i += WAVE) {
    const wave = slices.slice(i, i + WAVE);
    const results = await Promise.all(
      wave.map(async (chunk) => {
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            let q = supabase.from(table).select(cols).in(inCol, chunk).abortSignal(AbortSignal.timeout(20000));
            if (filterFn) q = filterFn(q);
            const { data, error } = await q;
            if (error) throw new Error(error.message);
            return (data as T[]) || [];
          } catch (e: any) {
            if (attempt >= 3) throw e;
            await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
          }
        }
        return [] as T[];
      })
    );
    for (const r of results) out.push(...r);
  }
  return out;
}

const MOBILE_ACCESSORY_RE = /\b(?:case|cases|cover|covers|back\s*cover|flip\s*cover|silicone?\s*(?:case|cover)|pouch|bumper|protector|tempered\s*glass|screen\s*guard|camera\s*lens|lens\s*(?:protector|ring)|charger|charging\s*(?:dock|pad|stand|cable|brick|kit|adapter)|adapter|data\s*cable|cable|earbuds?|airpods?|earphones?|headphones?|headset|neckband|handsfree|tws|watch\s*(?:strap|band)|stylus\s*pen|active\s*stylus|touch\s*screen\s*pen|apple\s*pencil|s[\s-]?pen\s*(?:tip|nib|replacement)|selfie\s*stick|tripod|gimbal|car\s*mount|phone\s*holder|stand|power\s*bank|powerbank|wallet|card\s*holder|screen\s*protector|magsafe\s*wallet)\b/i;

function isAccessoryMistakenAsMobile(name: string): boolean {
  const stripped = (name || '')
    .replace(/\b\d{3,5}\s*mah\s+battery\b/gi, ' ')
    .replace(/\b\d{1,3}\s*mp(?:\s+\w+)?\s*camera\b/gi, ' ')
    .replace(/\bwith\s+\d{2,3}w\s+(?:fast\s+)?charger\b/gi, ' ')
    .replace(/\bcamera\s*control\b/gi, ' ');
  return MOBILE_ACCESSORY_RE.test(stripped);
}

function buildVariantLabel(ramGb: number | null, storageGb: number | null, color?: string | null): string {
  const parts: string[] = [];
  if (ramGb != null) parts.push(`${ramGb}GB`);
  if (storageGb != null) parts.push(storageGb >= 1024 ? `${storageGb / 1024}TB` : `${storageGb}GB`);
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
  return Number(candidate.price) < Number(current.price);
}

async function safeMoveVariantRefs(table: string, oldVarId: string, newVarId: string, storeId?: string): Promise<void> {
  let q = supabase.from(table).update({ variant_id: newVarId }).eq('variant_id', oldVarId);
  if (storeId) q = q.eq('store_id', storeId);
  const { error } = await q;
  if (error) {
    let dq = supabase.from(table).delete().eq('variant_id', oldVarId);
    if (storeId) dq = dq.eq('store_id', storeId);
    await dq;
  }
}

const shopifyProductCache = new Map<string, any | null>();
async function preloadShopifyCollections(origin: string, handles: string[]): Promise<void> {
  for (const handle of handles) {
    for (let page = 1; page <= 4; page++) {
      try {
        const url = `${origin}/collections/${handle}/products.json?limit=250&page=${page}`;
        const res = await axios.get<any>(url, { headers: { Accept: 'application/json' }, timeout: 15000 });
        const list: any[] = res.data?.products || [];
        if (list.length === 0) break;
        for (const prod of list) {
          if (prod?.handle) {
            shopifyProductCache.set(`${origin}/products/${prod.handle}.json`, prod);
          }
        }
        if (list.length < 250) break;
        await new Promise((r) => setTimeout(r, 600));
      } catch {
        break;
      }
    }
  }
}

async function fetchShopifyProductJson(productUrl: string): Promise<any | null> {
  try {
    const u = new URL(productUrl);
    const m = u.pathname.match(/\/products\/([^/?#]+)/i);
    if (!m) return null;
    const key = `${u.origin}/products/${m[1]}.json`;
    if (shopifyProductCache.has(key)) return shopifyProductCache.get(key);

    await new Promise((r) => setTimeout(r, 1200));
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await axios.get<any>(key, { headers: { Accept: 'application/json' }, timeout: 15000 });
        const prod = res.data?.product ?? null;
        shopifyProductCache.set(key, prod);
        return prod;
      } catch (err: any) {
        if (err?.response?.status === 429) {
          await new Promise((r) => setTimeout(r, 3500 * (attempt + 1)));
          continue;
        }
        shopifyProductCache.set(key, null);
        return null;
      }
    }
    shopifyProductCache.set(key, null);
    return null;
  } catch {
    return null;
  }
}

async function fetchShopifyTierMap(
  productUrl: string
): Promise<Map<number, { id: number | string; priceNum: number; inStock: boolean; sto: number }>> {
  const tierBest = new Map<number, { id: number | string; priceNum: number; inStock: boolean; sto: number }>();
  try {
    const u = new URL(productUrl);
    const m = u.pathname.match(/\/products\/([^/?#]+)/i);
    if (!m) return tierBest;

    let variants: any[] | null = null;
    let pricesInPaisa = false;

    // Prefer `.js` endpoint because Shopify includes real boolean `available` per variant there
    const jsUrl = `${u.origin}/products/${m[1]}.js`;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await axios.get<any>(jsUrl, { headers: { Accept: 'application/json' }, timeout: 15000 });
        if (Array.isArray(res.data?.variants)) {
          variants = res.data.variants;
          pricesInPaisa = true;
          break;
        }
      } catch (err: any) {
        if (err?.response?.status === 429) {
          await new Promise((r) => setTimeout(r, 3500 * (attempt + 1)));
          continue;
        }
        break;
      }
    }

    if (!variants) {
      const jsonProd = await fetchShopifyProductJson(productUrl);
      if (Array.isArray(jsonProd?.variants)) {
        variants = jsonProd.variants;
        pricesInPaisa = false;
      }
    }

    for (const sv of variants || []) {
      const sto = extractStorageFromTitle(`${sv.option1 || ''} ${sv.title || ''}`);
      const rawPrice = parseFloat(String(sv.price || '0'));
      const priceNum = pricesInPaisa && rawPrice > 10_000_000 ? Math.round(rawPrice / 100) : Math.round(rawPrice);
      if (!sto || !priceNum || priceNum <= 0) continue;
      // Zero-fabrication: only mark inStock=true when `.js` explicitly confirms `sv.available === true`
      const inStock = pricesInPaisa ? sv.available === true : false;
      const curr = tierBest.get(sto);
      if (!curr || (inStock && !curr.inStock) || (inStock === curr.inStock && priceNum < curr.priceNum)) {
        tierBest.set(sto, { id: sv.id, priceNum, inStock, sto });
      }
    }
  } catch {
    // non-fatal
  }
  return tierBest;
}

function inferStorageFromOfferUrl(url: string): number | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const qStorage = u.searchParams.get('storage');
    if (qStorage) {
      const s = extractStorageFromTitle(qStorage.replace(/-/g, ' '));
      if (s) return s;
    }
    return extractStorageFromTitle(u.pathname.replace(/[-_/]+/g, ' '));
  } catch {
    return extractStorageFromTitle(url.replace(/[-_/]+/g, ' '));
  }
}

async function main() {
  console.log(`=== Increment 10B.1 Phase 2: iPhone & Smartphone Cleanup / Merge (dryRun=${DRY_RUN}) ===`);
  await enforceDbStorageGuardrail(supabase, 'phase2-10b1-start', HARD_ABORT_MB);

  const [stores, brands, categories] = await Promise.all([
    fetchAll('stores', 'id, slug, is_active'),
    fetchAll('brands', 'id, name, slug'),
    fetchAll('categories', 'id, name, slug'),
  ]);

  const activeStoreIds = new Set(stores.filter((s) => s.is_active).map((s) => s.id));
  const storeSlugById = new Map(stores.map((s) => [s.id, s.slug]));
  const brandById = new Map(brands.map((b) => [b.id, b]));
  const mobilesCat = categories.find((c) => c.slug === 'mobiles');
  const headphonesCat = categories.find((c) => c.slug === 'headphones-audio');
  const electronicsCat = categories.find((c) => c.slug === 'electronics');
  if (!mobilesCat || !electronicsCat) throw new Error('Required categories missing');

  const allProds = await fetchAll(
    'products',
    'id, name, slug, normalized_name, brand_id, category_id, image_url, is_active',
    (q) => q.eq('is_active', true).eq('category_id', mobilesCat.id)
  );
  console.log(`Loaded active mobiles products: ${allProds.length}`);
  const allVars = await fetchChunkedIn(
    'product_variants',
    'id, product_id, name, normalized_name, ram_gb, storage_gb, color, is_active',
    'product_id',
    allProds.map((p) => p.id),
    (q) => q.eq('is_active', true)
  );
  const allPrices = await fetchChunkedIn(
    'prices',
    'id, variant_id, store_id, price, original_price, discount_percent, in_stock, product_url, last_scraped_at, updated_at, created_at',
    'variant_id',
    allVars.map((v) => v.id)
  );
  console.log(`Loaded mobile variants=${allVars.length}, mobile prices=${allPrices.length}`);

  const pricesByVar = new Map<string, any[]>();
  for (const pr of allPrices) {
    if (!activeStoreIds.has(pr.store_id)) continue;
    if (!pricesByVar.has(pr.variant_id)) pricesByVar.set(pr.variant_id, []);
    pricesByVar.get(pr.variant_id)!.push(pr);
  }
  const varsByProd = new Map<string, any[]>();
  for (const v of allVars) {
    if (!varsByProd.has(v.product_id)) varsByProd.set(v.product_id, []);
    varsByProd.get(v.product_id)!.push(v);
  }

  // ── Step 1: Move non-phone accessories mistakenly classified under `mobiles` ──
  let accessoriesMoved = 0;
  for (const p of allProds) {
    if (p.category_id !== mobilesCat.id) continue;
    if (isAccessoryMistakenAsMobile(p.name)) {
      const targetCatId =
        /\b(?:handsfree|earphone|earbud|headphone|airpods)\b/i.test(p.name) && headphonesCat
          ? headphonesCat.id
          : electronicsCat.id;
      accessoriesMoved++;
      console.log(`  [Accessory Out] "${p.name}" -> ${targetCatId === headphonesCat?.id ? 'headphones-audio' : 'electronics'}`);
      if (!DRY_RUN) {
        p.category_id = targetCatId;
        await supabase.from('products').update({ category_id: targetCatId }).eq('id', p.id);
      }
    }
  }
  console.log(`[Step 1] Accessories moved out of mobiles: ${accessoriesMoved}`);

  // Preload Telemart smartphone Shopify collections once so Step 2a avoids per-product 429 limits
  await preloadShopifyCollections('https://www.telemart.pk', ['smart-phones', 'apple-iphone']);

  // ── Step 2: Backfill missing storage/RAM & repair mismatched URL/variant offers on iPhones & Phones ──
  const mobileProds = allProds.filter((p) => p.category_id === mobilesCat.id);
  let specsFixed = 0;
  let offersRelocated = 0;
  const createdVarsList: any[] = [];

  for (const p of mobileProds) {
    const isIphone = /\biphone\b/i.test(p.name);
    const pVars = varsByProd.get(p.id) || [];

    // 2a. Relocate Shopify ?variant= or explicit storage URL offers that sit on wrong storage_gb (e.g. Telemart 512GB on 256GB iPhone 17 Pro, or Shophive 128GB + PriceOye 512GB on Default iPhone 16)
    if (isIphone) {
      for (const v of [...pVars]) {
        const vPrices = pricesByVar.get(v.id) || [];
        for (const pr of [...vPrices]) {
          const slug = storeSlugById.get(pr.store_id) || '';
          let detectedStorage = inferStorageFromOfferUrl(pr.product_url || '');

          if (!detectedStorage && (slug === 'telemart' || slug === 'al-fatah') && /\/products\/[^/?#]+/i.test(pr.product_url || '')) {
            const u = new URL(pr.product_url);
            const varParam = u.searchParams.get('variant');
            if (varParam) {
              const sProd = await fetchShopifyProductJson(pr.product_url);
              const sVar = (sProd?.variants || []).find((sv: any) => String(sv.id) === String(varParam));
              if (sVar) {
                const sTitle = `${sVar.option1 || ''} ${sVar.option2 || ''} ${sVar.title || ''}`;
                detectedStorage = extractStorageFromTitle(sTitle);
              }
            }
          }

          if (detectedStorage && v.storage_gb === null && vPrices.every((x) => {
            const st = inferStorageFromOfferUrl(x.product_url || '');
            return !st || st === detectedStorage;
          })) {
            // Unanimous storage across all offers on this null-storage variant -> update in-place
            v.storage_gb = detectedStorage;
            v.name = buildVariantLabel(v.ram_gb, detectedStorage, v.color);
            specsFixed++;
            console.log(`  [Backfill Null Storage] "${p.name}" var ${v.id} -> ${v.name}`);
            if (!DRY_RUN) {
              await supabase.from('product_variants').update({ storage_gb: detectedStorage, name: v.name }).eq('id', v.id);
            }
          } else if (detectedStorage && v.storage_gb !== detectedStorage) {
            // Mismatched storage tier! Move this offer to matching storage variant on the same product (or create one)
            let destVar = (varsByProd.get(p.id) || []).find(
              (cand) => cand.storage_gb === detectedStorage && (cand.ram_gb === v.ram_gb || cand.ram_gb === null)
            );
            if (!destVar) {
              const vName = buildVariantLabel(v.ram_gb, detectedStorage, null);
              console.log(`  [Create Clean Storage Var] "${p.name}" new ${vName} for ${slug} (was inside ${v.storage_gb ?? 'null'}GB)`);
              if (!DRY_RUN) {
                const { data: created, error: cErr } = await supabase
                  .from('product_variants')
                  .insert({
                    product_id: p.id,
                    name: vName,
                    normalized_name: normalizeProductName(vName),
                    ram_gb: v.ram_gb,
                    storage_gb: detectedStorage,
                    is_active: true,
                  })
                  .select()
                  .single();
                if (cErr || !created) continue;
                destVar = created;
              } else {
                destVar = { id: `dry-${p.id}-${detectedStorage}`, product_id: p.id, name: vName, ram_gb: v.ram_gb, storage_gb: detectedStorage, is_active: true };
              }
              varsByProd.get(p.id)!.push(destVar);
              allVars.push(destVar);
              createdVarsList.push(destVar);
              pricesByVar.set(destVar.id, []);
            }

            const destOffers = pricesByVar.get(destVar.id) || [];
            const conflictSameStore = destOffers.find((d) => d.store_id === pr.store_id);
            console.log(`  [Relocate Mismatched Offer] "${p.name}" ${slug}: Rs ${pr.price} (${v.storage_gb ?? 'null'}GB -> ${detectedStorage}GB)`);
            offersRelocated++;
            if (!DRY_RUN) {
              if (!conflictSameStore) {
                await supabase.from('prices').update({ variant_id: destVar.id, updated_at: new Date().toISOString() }).eq('id', pr.id);
                await safeMoveVariantRefs('price_history', v.id, destVar.id, pr.store_id);
                await safeMoveVariantRefs('store_product_identifiers', v.id, destVar.id, pr.store_id);
              } else {
                if (isBetterOffer(pr, conflictSameStore)) {
                  await supabase.from('prices').update({
                    price: pr.price, original_price: pr.original_price, in_stock: pr.in_stock, product_url: pr.product_url, updated_at: new Date().toISOString(),
                  }).eq('id', conflictSameStore.id);
                }
                await safeMoveVariantRefs('price_history', v.id, destVar.id, pr.store_id);
                await safeMoveVariantRefs('store_product_identifiers', v.id, destVar.id, pr.store_id);
                await supabase.from('prices').delete().eq('id', pr.id);
              }
            }
            if (!conflictSameStore) {
              pr.variant_id = destVar.id;
              destOffers.push(pr);
            } else {
              if (DRY_RUN) {
                const pIdx = allPrices.indexOf(pr);
                if (pIdx >= 0) allPrices.splice(pIdx, 1);
              }
            }
            const idx = vPrices.indexOf(pr);
            if (idx >= 0) vPrices.splice(idx, 1);
          }
        }
      }
    }

    // 2b. Backfill null ram_gb / storage_gb on ALL mobile variants from title + variant name + offer URLs
    for (const v of varsByProd.get(p.id) || []) {
      const offerTexts = (pricesByVar.get(v.id) || []).map((pr) => (pr.product_url || '').replace(/[-_/]+/g, ' ')).join(' ');
      const text = `${p.name} ${v.name !== 'Default' ? v.name : ''} ${offerTexts}`;
      const pRam = isIphone ? null : extractRamFromTitle(`${p.name} ${v.name !== 'Default' ? v.name : ''}`);
      const pSto = extractStorageFromTitle(text);
      const patch: Record<string, any> = {};
      if (v.ram_gb === null && pRam !== null) patch.ram_gb = pRam;
      if (v.storage_gb === null && pSto !== null) patch.storage_gb = pSto;
      if (Object.keys(patch).length > 0) {
        v.ram_gb = patch.ram_gb ?? v.ram_gb;
        v.storage_gb = patch.storage_gb ?? v.storage_gb;
        if (!v.name || v.name === 'Default') {
          patch.name = buildVariantLabel(v.ram_gb, v.storage_gb, v.color);
          v.name = patch.name;
        }
        specsFixed++;
        if (!DRY_RUN) {
          await supabase.from('product_variants').update(patch).eq('id', v.id);
        }
      }
    }
  }
  console.log(`[Step 2] Variant specs fixed=${specsFixed}, mismatched offers relocated=${offersRelocated}`);

  // ── Step 3: Global Smartphone & iPhone Unified Merging ──
  // Reload fresh variants + prices after Step 2 relocations cleanly
  const mobileProdIds = mobileProds.map((p) => p.id);
  const freshVars = DRY_RUN
    ? allVars
    : await fetchChunkedIn(
        'product_variants',
        'id, product_id, name, normalized_name, ram_gb, storage_gb, color, is_active',
        'product_id',
        mobileProdIds,
        (q) => q.eq('is_active', true)
      );
  const freshPrices = DRY_RUN
    ? allPrices
    : await fetchChunkedIn(
        'prices',
        'id, variant_id, store_id, price, original_price, discount_percent, in_stock, product_url, last_scraped_at, updated_at, created_at',
        'variant_id',
        freshVars.map((v) => v.id)
      );

  const fPricesByVar = new Map<string, any[]>();
  for (const pr of freshPrices) {
    if (!activeStoreIds.has(pr.store_id)) continue;
    if (!fPricesByVar.has(pr.variant_id)) fPricesByVar.set(pr.variant_id, []);
    fPricesByVar.get(pr.variant_id)!.push(pr);
  }
  const fVarsByProd = new Map<string, any[]>();
  for (const v of freshVars) {
    if ((fPricesByVar.get(v.id)?.length || 0) === 0) continue;
    if (!fVarsByProd.has(v.product_id)) fVarsByProd.set(v.product_id, []);
    fVarsByProd.get(v.product_id)!.push(v);
  }

  interface PhoneEntry {
    product: any;
    variants: any[];
    key: NonNullable<ReturnType<typeof extractPhoneModelKey>>;
    pta: PhonePtaStatus;
    familySig: string;
    tierKeys: Set<string>;
    storeIds: Set<string>;
    minPrice: number;
    maxPrice: number;
  }

  const entries: PhoneEntry[] = [];
  for (const p of mobileProds) {
    if (isAccessoryMistakenAsMobile(p.name)) continue;
    const pVars = fVarsByProd.get(p.id) || [];
    if (pVars.length === 0) continue;
    const brandName = p.brand_id ? brandById.get(p.brand_id)?.name || null : null;
    const key = extractPhoneModelKey(p.name, brandName);
    if (!key) continue;

    const storeIds = new Set<string>();
    const tierKeys = new Set<string>();
    let minP = Infinity;
    let maxP = 0;

    for (const v of pVars) {
      tierKeys.add(`${v.ram_gb ?? 'null'}::${v.storage_gb ?? 'null'}`);
      for (const pr of fPricesByVar.get(v.id) || []) {
        storeIds.add(pr.store_id);
        const val = Number(pr.price);
        if (val > 0) {
          if (val < minP) minP = val;
          if (val > maxP) maxP = val;
        }
      }
    }

    entries.push({
      product: p,
      variants: pVars,
      key,
      pta: key.ptaStatus,
      familySig: `${key.brandKey}::${key.modelKey}::${key.modifiers.join(',')}`,
      tierKeys,
      storeIds,
      minPrice: minP < Infinity ? minP : 0,
      maxPrice: maxP,
    });
  }

  const byFamily = new Map<string, PhoneEntry[]>();
  for (const e of entries) {
    if (!byFamily.has(e.familySig)) byFamily.set(e.familySig, []);
    byFamily.get(e.familySig)!.push(e);
  }

  interface MergeOp {
    target: PhoneEntry;
    sources: PhoneEntry[];
  }
  const mergeOps: MergeOp[] = [];
  const consumed = new Set<string>();

  for (const group of byFamily.values()) {
    if (group.length < 2) continue;
    const isAppleSeries = group[0].key.brandKey === 'apple';

    // For Apple iPhones, unify ALL storage variants sharing (modelKey + PTA status compatibility)
    // onto ONE canonical product (so 256GB, 512GB, 1TB become selectable variant pills on ONE page).
    if (isAppleSeries) {
      const ptaBuckets: PhoneEntry[][] = [];
      for (const e of group) {
        let placed = false;
        for (const bucket of ptaBuckets) {
          const rep = bucket[0];
          if (!phonePtaCompatible(e.pta, rep.pta)) continue;
          // Price check on overlapping storage tiers (blocks Non-PTA unlabelled ~35% cheaper merging into PTA)
          let ptaPriceConflict = false;
          for (const ev of e.variants) {
            for (const rv of bucket.flatMap((b) => b.variants)) {
              if (ev.storage_gb && rv.storage_gb && ev.storage_gb === rv.storage_gb) {
                const ep = Math.min(...(fPricesByVar.get(ev.id) || []).map((x) => Number(x.price) || Infinity));
                const rp = Math.min(...(fPricesByVar.get(rv.id) || []).map((x) => Number(x.price) || Infinity));
                if (ep < Infinity && rp < Infinity && Math.max(ep, rp) / Math.min(ep, rp) > 1.35) {
                  ptaPriceConflict = true;
                }
              }
            }
          }
          if (!ptaPriceConflict) {
            bucket.push(e);
            placed = true;
            break;
          }
        }
        if (!placed) ptaBuckets.push([e]);
      }

      for (const bucket of ptaBuckets) {
        if (bucket.length < 2) continue;
        bucket.sort((a, b) => {
          const officialA = /official\s*warranty|pta\s*approved/i.test(a.product.name) && !/\b\d+\s*(?:gb|tb)\b/i.test(a.product.name) ? 1 : 0;
          const officialB = /official\s*warranty|pta\s*approved/i.test(b.product.name) && !/\b\d+\s*(?:gb|tb)\b/i.test(b.product.name) ? 1 : 0;
          if (officialA !== officialB) return officialB - officialA;
          return b.storeIds.size - a.storeIds.size || b.variants.length - a.variants.length;
        });
        const target = bucket[0];
        const srcs = bucket.slice(1).filter((s) => !consumed.has(s.product.id));
        if (srcs.length > 0) {
          consumed.add(target.product.id);
          for (const s of srcs) consumed.add(s.product.id);
          mergeOps.push({ target, sources: srcs });
        }
      }
      continue;
    }

    // For all other smartphones (Samsung A07, Redmi, Infinix, Tecno, Vivo, Oppo, etc.):
    // Pass 1: Multi-variant host merges any single-tier duplicate cards (like Naheed A07 color cards) into exact matching variant
    const multiHosts = group.filter((e) => e.tierKeys.size >= 2);
    if (multiHosts.length > 0) {
      multiHosts.sort((a, b) => b.tierKeys.size - a.tierKeys.size || b.storeIds.size - a.storeIds.size);
      const host = multiHosts[0];
      const attached: PhoneEntry[] = [];
      for (const cand of group) {
        if (cand.product.id === host.product.id || consumed.has(cand.product.id)) continue;
        if (isConflictingProductFamily(host.product.name, cand.product.name)) continue;
        if (!phonePtaCompatible(host.pta, cand.pta)) continue;

        const allMatch = cand.variants.every((cv) =>
          host.variants.some((hv) => hv.storage_gb !== null && hv.storage_gb === cv.storage_gb && hv.ram_gb === cv.ram_gb)
        );
        if (!allMatch) continue;

        let ratioBad = false;
        for (const cv of cand.variants) {
          const hv = host.variants.find((x) => x.storage_gb === cv.storage_gb && x.ram_gb === cv.ram_gb)!;
          const hp = Math.min(...(fPricesByVar.get(hv.id) || []).map((pr) => Number(pr.price) || Infinity));
          const cp = Math.min(...(fPricesByVar.get(cv.id) || []).map((pr) => Number(pr.price) || Infinity));
          if (hp < Infinity && cp < Infinity && Math.max(hp, cp) / Math.min(hp, cp) > 2.2) ratioBad = true;
        }
        if (ratioBad) continue;

        attached.push(cand);
        consumed.add(cand.product.id);
      }
      if (attached.length > 0) {
        consumed.add(host.product.id);
        mergeOps.push({ target: host, sources: attached });
      }
    }

    // Pass 2: Remaining cards with exact same single (ram_gb, storage_gb) tier
    const byTier = new Map<string, PhoneEntry[]>();
    for (const cand of group) {
      if (consumed.has(cand.product.id) || cand.tierKeys.size !== 1) continue;
      const tk = Array.from(cand.tierKeys)[0];
      if (!byTier.has(tk)) byTier.set(tk, []);
      byTier.get(tk)!.push(cand);
    }
    for (const tGroup of byTier.values()) {
      if (tGroup.length < 2) continue;
      tGroup.sort((a, b) => b.storeIds.size - a.storeIds.size || a.product.name.length - b.product.name.length);
      const target = tGroup[0];
      const srcs: PhoneEntry[] = [];
      for (const cand of tGroup.slice(1)) {
        if (consumed.has(cand.product.id)) continue;
        if (isConflictingProductFamily(target.product.name, cand.product.name)) continue;
        if (!phonePtaCompatible(target.pta, cand.pta)) continue;
        const minP = Math.min(target.minPrice || Infinity, cand.minPrice || Infinity);
        const maxP = Math.max(target.maxPrice || 0, cand.maxPrice || 0);
        if (minP < Infinity && maxP > 0 && maxP / minP > 2.2) continue;
        srcs.push(cand);
        consumed.add(cand.product.id);
      }
      if (srcs.length > 0) {
        consumed.add(target.product.id);
        mergeOps.push({ target, sources: srcs });
      }
    }
  }

  console.log(`\n[Step 3] Unified merge clusters found: ${mergeOps.length}`);
  for (const op of mergeOps) {
    console.log(`  * "${op.target.product.name}" <- [${op.sources.map((s) => `"${s.product.name}"`).join(', ')}]`);
  }

  let duplicateCardsMerged = 0;
  let pricesMoved = 0;
  let dupOffersRemoved = 0;
  const deactVarIds: string[] = [];
  const deactProdIds: string[] = [];

  if (!DRY_RUN && mergeOps.length > 0) {
    for (const op of mergeOps) {
      const targetProd = op.target.product;
      const targetVariants = [...op.target.variants];
      const targetOffersByVar = new Map<string, Map<string, any>>();
      for (const tv of targetVariants) {
        const m = new Map<string, any>();
        for (const pr of fPricesByVar.get(tv.id) || []) m.set(pr.store_id, pr);
        targetOffersByVar.set(tv.id, m);
      }

      for (const src of op.sources) {
        duplicateCardsMerged++;
        for (const sv of src.variants) {
          let destVar = targetVariants.find(
            (tv) => tv.storage_gb === sv.storage_gb && tv.ram_gb === sv.ram_gb
          );

          // For Apple iPhone unified products, re-parent new storage variants cleanly onto targetProd!
          if (!destVar && op.target.key.brandKey === 'apple' && sv.storage_gb !== null) {
            const { error: repErr } = await supabase
              .from('product_variants')
              .update({ product_id: targetProd.id, name: buildVariantLabel(sv.ram_gb, sv.storage_gb, null) })
              .eq('id', sv.id);
            if (!repErr) {
              sv.product_id = targetProd.id;
              sv.name = buildVariantLabel(sv.ram_gb, sv.storage_gb, null);
              targetVariants.push(sv);
              const sMap = new Map<string, any>();
              for (const pr of fPricesByVar.get(sv.id) || []) sMap.set(pr.store_id, pr);
              targetOffersByVar.set(sv.id, sMap);
              pricesMoved += sMap.size;
              continue;
            }
          }

          if (!destVar) destVar = targetVariants[0];
          if (!destVar) continue;

          const destMap = targetOffersByVar.get(destVar.id)!;
          for (const pr of fPricesByVar.get(sv.id) || []) {
            const existing = destMap.get(pr.store_id);
            if (!existing) {
              const { error: mvErr } = await supabase
                .from('prices')
                .update({ variant_id: destVar.id, updated_at: new Date().toISOString() })
                .eq('id', pr.id);
              if (!mvErr) {
                destMap.set(pr.store_id, { ...pr, variant_id: destVar.id });
                await safeMoveVariantRefs('price_history', sv.id, destVar.id, pr.store_id);
                await safeMoveVariantRefs('store_product_identifiers', sv.id, destVar.id, pr.store_id);
                pricesMoved++;
              }
            } else {
              if (isBetterOffer(pr, existing)) {
                await supabase
                  .from('prices')
                  .update({
                    price: pr.price,
                    original_price: pr.original_price,
                    discount_percent: pr.discount_percent,
                    in_stock: pr.in_stock,
                    product_url: pr.product_url,
                    last_scraped_at: pr.last_scraped_at,
                    updated_at: new Date().toISOString(),
                  })
                  .eq('id', existing.id);
                destMap.set(pr.store_id, { ...existing, ...pr });
              }
              await safeMoveVariantRefs('price_history', sv.id, destVar.id, pr.store_id);
              await safeMoveVariantRefs('store_product_identifiers', sv.id, destVar.id, pr.store_id);
              await supabase.from('prices').delete().eq('id', pr.id);
              dupOffersRemoved++;
            }
          }
          deactVarIds.push(sv.id);
        }
        deactProdIds.push(src.product.id);
      }

      // Clean target title when storage-specific title became the survivor for a multi-variant Apple iPhone
      if (op.target.key.brandKey === 'apple' && targetVariants.length >= 2) {
        const cleanTitle = targetProd.name
          .replace(/\b(?:128|256|512)\s*GB\b|\b[12]\s*TB\b/gi, '')
          .replace(/\(\s*\)/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (cleanTitle && cleanTitle !== targetProd.name) {
          await supabase
            .from('products')
            .update({ name: cleanTitle, normalized_name: normalizeProductName(cleanTitle) })
            .eq('id', targetProd.id);
        }
      }
    }

    // ── Step 4: Backfill missing Telemart tiers (256GB / 1TB) on unified Apple iPhone 17 Pro ──
    const iphone17ProId = '657a19f9-7c9b-45ea-9f9e-1ef8d26fe0ac';
    const telemartId = stores.find((s) => s.slug === 'telemart')?.id;
    if (telemartId) {
      const { data: live17ProVars } = await supabase
        .from('product_variants')
        .select('id, storage_gb, ram_gb, name')
        .eq('product_id', iphone17ProId)
        .eq('is_active', true);
      if (live17ProVars && live17ProVars.length > 0) {
        const { data: live17ProPrices } = await supabase
          .from('prices')
          .select('variant_id, store_id')
          .in('variant_id', live17ProVars.map((v: any) => v.id));
        const tierBest = await fetchShopifyTierMap(
          'https://www.telemart.pk/products/apple-iphone-17-pro-pta-approved-with-official-warranty'
        );
        for (const [sto, info] of tierBest.entries()) {
          const matchingVar = live17ProVars.find((v: any) => v.storage_gb === sto);
          if (!matchingVar) continue;
          const existsTm = (live17ProPrices || []).some(
            (pr: any) => pr.variant_id === matchingVar.id && pr.store_id === telemartId
          );
          if (!existsTm) {
            console.log(`  [Step 4 iPhone 17 Pro] Backfill Telemart ${sto}GB: Rs ${info.priceNum} (inStock=${info.inStock}, ?variant=${info.id})`);
            await supabase.from('prices').upsert({
              variant_id: matchingVar.id,
              store_id: telemartId,
              price: info.priceNum,
              in_stock: info.inStock,
              shipping_fee: 0,
              coupon_discount: 0,
              bank_discount: 0,
              product_url: `https://www.telemart.pk/products/apple-iphone-17-pro-pta-approved-with-official-warranty?variant=${info.id}`,
              last_scraped_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            }, { onConflict: 'variant_id,store_id' });
          }
        }
      }
    }

    // Also reconcile any active zero-offer variants/products across mobile products
    const curVars = await fetchChunkedIn('product_variants', 'id, product_id', 'product_id', mobileProdIds, (q) =>
      q.eq('is_active', true)
    );
    const curProds = await fetchChunkedIn('products', 'id', 'id', mobileProdIds, (q) => q.eq('is_active', true));
    const curPrices = await fetchChunkedIn(
      'prices',
      'variant_id',
      'variant_id',
      curVars.map((v) => v.id)
    );
    const hasPriceVar = new Set(curPrices.map((p) => p.variant_id));
    for (const v of curVars) if (!hasPriceVar.has(v.id)) deactVarIds.push(v.id);
    const activeProdsWithVar = new Set(curVars.filter((v) => hasPriceVar.has(v.id)).map((v) => v.product_id));
    for (const p of curProds) if (!activeProdsWithVar.has(p.id)) deactProdIds.push(p.id);

    const uniqueDeactVars = Array.from(new Set(deactVarIds));
    const uniqueDeactProds = Array.from(new Set(deactProdIds));
    for (let i = 0; i < uniqueDeactVars.length; i += 200) {
      await supabase.from('product_variants').update({ is_active: false }).in('id', uniqueDeactVars.slice(i, i + 200));
    }
    for (let i = 0; i < uniqueDeactProds.length; i += 200) {
      await supabase.from('products').update({ is_active: false }).in('id', uniqueDeactProds.slice(i, i + 200));
    }

    console.log('\nRefreshing product_search_summary materialized view...');
    const { error: refErr } = await supabase.rpc('refresh_product_search_summary');
    if (refErr) console.warn(`[WARN] refresh_product_search_summary: ${refErr.message}`);
  } else {
    duplicateCardsMerged = mergeOps.reduce((sum, op) => sum + op.sources.length, 0);
    // Dry-run preview of Step 4 Telemart iPhone 17 Pro tier backfill
    const iphone17ProId = '657a19f9-7c9b-45ea-9f9e-1ef8d26fe0ac';
    const telemartId = stores.find((s) => s.slug === 'telemart')?.id;
    const simOp = mergeOps.find((op) => op.target.product.id === iphone17ProId);
    const simVars = simOp
      ? [...simOp.target.variants, ...simOp.sources.flatMap((s) => s.variants)]
      : freshVars.filter((v) => v.product_id === iphone17ProId);
    if (telemartId && simVars.length > 0) {
      const tierBest = await fetchShopifyTierMap(
        'https://www.telemart.pk/products/apple-iphone-17-pro-pta-approved-with-official-warranty'
      );
      for (const [sto, info] of tierBest.entries()) {
        const matchingVar = simVars.find((v) => v.storage_gb === sto);
        const hasTm = matchingVar && (fPricesByVar.get(matchingVar.id) || []).some((pr) => pr.store_id === telemartId);
        if (matchingVar && !hasTm) {
          console.log(`  [Step 4 DryRun iPhone 17 Pro] Would backfill Telemart ${sto}GB: Rs ${info.priceNum} (inStock=${info.inStock}, ?variant=${info.id})`);
        }
      }
    }
  }

  const endStats = await enforceDbStorageGuardrail(supabase, 'phase2-10b1-end', HARD_ABORT_MB);
  const summary = {
    generatedAt: new Date().toISOString(),
    dryRun: DRY_RUN,
    accessoriesMoved,
    specsFixed,
    offersRelocated,
    mergeClusters: mergeOps.length,
    duplicateCardsMerged,
    pricesMoved,
    dupOffersRemoved,
    dbMb: endStats.databaseMb,
  };
  if (!DRY_RUN) {
    const outPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/10b1-phase2-report.json');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(summary, null, 2), 'utf8');
  }
  console.log('\n=== Phase 2 (10B.1) Summary ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error('[Phase 2 10B.1 Fatal]', err);
  process.exit(1);
});
