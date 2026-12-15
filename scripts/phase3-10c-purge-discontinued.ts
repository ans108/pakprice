/**
 * Increment 10C — Phase 3: Sweep & Purge Discontinued PriceOye Listings + Fix False In-Stock
 *
 * Audits all active PriceOye offers in Supabase via direct HTTP fetches (resumable via
 * gitignored `.crawl-state/purge-discontinued-10c.json`, polite concurrency=8 with keep-alive):
 *   1. Detects permanently discontinued listings (`.ribbon_discontinued`, `window.product_data.product_status === 'discontinued'`,
 *      JSON-LD `Discontinued`, or HTTP 404/410) and purges ONLY PriceOye's offer via `purgeDiscontinuedOffer()`.
 *   2. Preserves any product still offered by Telemart, Shophive, Naheed, or Al-Fatah; permanently deletes
 *      orphaned `product_variants` and `products` when 0 store offers remain anywhere.
 *   3. Fixes `in_stock = false` on live non-discontinued PriceOye listings falsely marked `in_stock = true`
 *      (e.g., Soundpeats Q3 Pro ANC Wireless Earbuds or any all-Sold-Out PDP), and refreshes `product_search_summary()`.
 *
 * Usage:
 *   npx tsx scripts/phase3-10c-purge-discontinued.ts [--dry-run] [--limit=100] [--reset]
 */

import dotenv from 'dotenv';
import fs from 'fs';
import https from 'https';
import path from 'path';
import axios from 'axios';
import { createClient } from '@supabase/supabase-js';
import {
  extractPriceOyeVariantsFromDataPrices,
  inspectPriceOyePageStatus,
  matchPriceOyeVariantOffer,
  purgeDiscontinuedOffer,
} from '@pakprice/shared';
import { scraperConfig } from '../apps/scraper/src/config/scraperConfig';
import { validatePrice } from '../apps/scraper/src/validation/PriceValidator';
import { measureDbStorage } from '../apps/scraper/src/scripts/crawl-checkpoint';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const ARGS = process.argv.slice(2);
const DRY_RUN = ARGS.includes('--dry-run');
const RESET = ARGS.includes('--reset');
const LIMIT_ARG = ARGS.find((a) => a.startsWith('--limit='));
const MAX_URLS = LIMIT_ARG ? Math.max(1, parseInt(LIMIT_ARG.slice('--limit='.length), 10) || 0) : null;

const CONCURRENCY = 20;
const CHECKPOINT_PATH = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/purge-discontinued-10c.json');
const HARD_ABORT_MB = 440;

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
if (!supabaseUrl || !supabaseKey) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 40 });
const httpClient = axios.create({
  httpsAgent: keepAliveAgent,
  timeout: 12000,
  maxRedirects: 5,
  validateStatus: () => true,
  headers: {
    'User-Agent': scraperConfig.userAgent,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  },
});

interface PriceOyeOfferRow {
  priceId: string;
  variantId: string;
  productId: string;
  productName: string;
  storeId: string;
  price: number;
  originalPrice: number | null;
  shippingFee: number;
  inStock: boolean;
  productUrl: string;
  ramGb: number | null;
  storageGb: number | null;
}

interface CheckpointState {
  initialDbMb: number;
  processedUrls: string[];
  stats: {
    urlsFetched: number;
    discontinuedUrls: number;
    http404Urls: number;
    offersPurged: number;
    multiStorePreserved: number;
    variantsDeleted: number;
    productsDeleted: number;
    stockFixedToOos: number;
    stockFixedToInStock: number;
    pricesUpdated: number;
    fetchErrors: number;
  };
}

function stripStorageParam(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    u.searchParams.delete('storage');
    u.hash = '';
    return u.toString();
  } catch {
    return rawUrl.split('#')[0].split('?')[0].trim();
  }
}

async function fetchPriceOyeOffers(storeId: string): Promise<PriceOyeOfferRow[]> {
  const PAGE = 1000;
  const rows: PriceOyeOfferRow[] = [];
  let lastId: string | null = null;

  while (true) {
    let q = supabase
      .from('prices')
      .select(
        'id, variant_id, store_id, price, original_price, shipping_fee, in_stock, product_url, product_variants!inner(product_id, ram_gb, storage_gb, products!inner(name))'
      )
      .eq('store_id', storeId)
      .order('id', { ascending: true })
      .limit(PAGE);
    if (lastId) q = q.gt('id', lastId);

    const { data, error } = await q;
    if (error) throw new Error(`Failed loading PriceOye prices: ${error.message}`);
    const batch = data || [];
    for (const r of batch as any[]) {
      const pv = Array.isArray(r.product_variants) ? r.product_variants[0] : r.product_variants;
      const pr = Array.isArray(pv?.products) ? pv.products[0] : pv?.products;
      if (!r.product_url || !pv?.product_id) continue;
      rows.push({
        priceId: r.id,
        variantId: r.variant_id,
        productId: pv.product_id,
        productName: pr?.name || r.product_url,
        storeId: r.store_id,
        price: Number(r.price),
        originalPrice: r.original_price !== null && r.original_price !== undefined ? Number(r.original_price) : null,
        shippingFee: r.shipping_fee !== null && r.shipping_fee !== undefined ? Number(r.shipping_fee) : 0,
        inStock: Boolean(r.in_stock),
        productUrl: r.product_url,
        ramGb: pv.ram_gb ?? null,
        storageGb: pv.storage_gb ?? null,
      });
    }
    if (batch.length < PAGE) break;
    lastId = batch[batch.length - 1].id;
  }
  return rows;
}

async function fetchHtmlWithRetry(url: string): Promise<{ status: number; finalUrl: string; html: string } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await httpClient.get<string>(url);
      if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      const finalUrl = String((res.request as any)?.res?.responseUrl || url);
      return {
        status: res.status,
        finalUrl,
        html: typeof res.data === 'string' ? res.data : '',
      };
    } catch {
      if (attempt === 2) return null;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  return null;
}

function loadCheckpoint(initialDbMb: number): CheckpointState {
  if (!RESET && fs.existsSync(CHECKPOINT_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
      if (parsed && Array.isArray(parsed.processedUrls) && parsed.stats) {
        return parsed;
      }
    } catch {
      // Ignore corrupt checkpoint and start cleanly
    }
  }
  return {
    initialDbMb,
    processedUrls: [],
    stats: {
      urlsFetched: 0,
      discontinuedUrls: 0,
      http404Urls: 0,
      offersPurged: 0,
      multiStorePreserved: 0,
      variantsDeleted: 0,
      productsDeleted: 0,
      stockFixedToOos: 0,
      stockFixedToInStock: 0,
      pricesUpdated: 0,
      fetchErrors: 0,
    },
  };
}

function saveCheckpoint(state: CheckpointState, processedSet: Set<string>): void {
  if (DRY_RUN) return;
  fs.mkdirSync(path.dirname(CHECKPOINT_PATH), { recursive: true });
  state.processedUrls = Array.from(processedSet);
  fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(state), 'utf8');
}

async function main() {
  console.log(
    `=== Increment 10C Phase 3: PriceOye Discontinued Purge & Stock Sweep (dryRun=${DRY_RUN}, limit=${MAX_URLS ?? 'ALL'}) ===`
  );

  const beforeStats = await measureDbStorage(supabase);
  console.log(
    `[Before DB Storage] ${beforeStats.databaseMb} MB / ${beforeStats.quotaMb} MB (${beforeStats.pctOfQuota}%) | ` +
      `products=${beforeStats.tableCounts.products}, variants=${beforeStats.tableCounts.variants}, prices=${beforeStats.tableCounts.prices}`
  );

  const { data: poStore, error: storeErr } = await supabase
    .from('stores')
    .select('id, slug')
    .eq('slug', 'priceoye')
    .single();
  if (storeErr || !poStore) throw new Error('PriceOye store row not found');

  const allOffers = await fetchPriceOyeOffers(poStore.id);
  const byBaseUrl = new Map<string, PriceOyeOfferRow[]>();
  for (const off of allOffers) {
    const base = stripStorageParam(off.productUrl);
    const list = byBaseUrl.get(base);
    if (list) list.push(off);
    else byBaseUrl.set(base, [off]);
  }

  const state = loadCheckpoint(beforeStats.databaseMb);
  const processedSet = new Set<string>(state.processedUrls);
  const pendingAll = Array.from(byBaseUrl.entries()).filter(([u]) => !processedSet.has(u));
  const pending = MAX_URLS ? pendingAll.slice(0, MAX_URLS) : pendingAll;

  console.log(
    `Loaded ${allOffers.length} PriceOye offers across ${byBaseUrl.size} unique PDPs ` +
      `(${processedSet.size} already checkpointed, ${pending.length} queued).`
  );

  const allowHistoryInserts = beforeStats.databaseMb < HARD_ABORT_MB;
  let cursor = 0;
  let completedSinceFlush = 0;

  async function processEntry(baseUrl: string, rows: PriceOyeOfferRow[]) {
    const resp = await fetchHtmlWithRetry(baseUrl);
    if (!resp) {
      state.stats.fetchErrors++;
      return;
    }
    state.stats.urlsFetched++;

    const isHttpGone = resp.status === 404 || resp.status === 410 || /\/404(?:$|[/?#])/i.test(resp.finalUrl);
    if (isHttpGone) {
      state.stats.http404Urls++;
      console.log(`  [404/410 PURGE] (${resp.status}) ${rows[0].productName} (${baseUrl}) [${rows.length} offer(s)]`);
      for (const r of rows) {
        const res = await purgeDiscontinuedOffer(supabase, {
          priceId: r.priceId,
          variantId: r.variantId,
          productId: r.productId,
          storeId: r.storeId,
          reason: 'http_404_410',
          dryRun: DRY_RUN,
        });
        if (res.purged) {
          state.stats.offersPurged++;
          if (res.deletedVariant) state.stats.variantsDeleted++;
          if (res.deletedProduct) state.stats.productsDeleted++;
          else state.stats.multiStorePreserved++;
        }
      }
      processedSet.add(baseUrl);
      return;
    }

    if (resp.status !== 200 || !resp.html) {
      state.stats.fetchErrors++;
      return;
    }

    const pageStatus = inspectPriceOyePageStatus(resp.html);
    if (pageStatus.isDiscontinued) {
      state.stats.discontinuedUrls++;
      console.log(`  [DISCONTINUED PURGE] ${rows[0].productName} (${baseUrl}) [${rows.length} offer(s)]`);
      for (const r of rows) {
        const res = await purgeDiscontinuedOffer(supabase, {
          priceId: r.priceId,
          variantId: r.variantId,
          productId: r.productId,
          storeId: r.storeId,
          reason: 'discontinued',
          dryRun: DRY_RUN,
        });
        if (res.purged) {
          state.stats.offersPurged++;
          if (res.deletedVariant) state.stats.variantsDeleted++;
          if (res.deletedProduct) state.stats.productsDeleted++;
          else state.stats.multiStorePreserved++;
        }
      }
      processedSet.add(baseUrl);
      return;
    }

    // Active non-discontinued PriceOye listing -> verify stock & variant pricing accurately
    const dataOffers = extractPriceOyeVariantsFromDataPrices(resp.html);
    const nowIso = new Date().toISOString();

    for (const r of rows) {
      let targetInStock = pageStatus.inStock;
      let targetPrice = r.price;
      let targetOrig = r.originalPrice;

      if (dataOffers.length >= 2) {
        const matched = matchPriceOyeVariantOffer(dataOffers, {
          ramGb: r.ramGb,
          storageGb: r.storageGb,
          productUrl: r.productUrl,
        });
        if (!matched) continue;
        targetInStock = matched.inStock && !pageStatus.isDiscontinued && !pageStatus.ldOutOfStock;
        targetPrice = matched.price;
        targetOrig = matched.originalPrice;
      } else if (dataOffers.length === 1) {
        targetInStock = dataOffers[0].inStock && pageStatus.inStock;
        targetPrice = dataOffers[0].price;
        targetOrig = dataOffers[0].originalPrice;
      }

      const validation = validatePrice({
        price: targetPrice,
        originalPrice: targetOrig,
        discountPercent: targetOrig && targetOrig > targetPrice ? Math.round(((targetOrig - targetPrice) / targetOrig) * 100) : null,
        shippingFee: r.shippingFee,
        inStock: targetInStock,
        stockCount: null,
        previousPrice: r.price,
        previousOriginalPrice: r.originalPrice,
      });
      if (validation.action === 'rejected') continue;

      const priceChanged = Math.abs(r.price - validation.price) > 0.01;
      const stockChanged = r.inStock !== targetInStock;
      if (stockChanged || priceChanged) {
        if (stockChanged) {
          if (!targetInStock) state.stats.stockFixedToOos++;
          else state.stats.stockFixedToInStock++;
        }
        if (priceChanged) state.stats.pricesUpdated++;

        if (stockChanged && !targetInStock) {
          console.log(`  [FIX FALSE IN-STOCK -> OOS] ${r.productName} (variant ${r.ramGb ?? '-'}GB/${r.storageGb ?? '-'}GB)`);
        }

        if (!DRY_RUN) {
          await supabase
            .from('prices')
            .update({
              price: validation.price,
              original_price: validation.originalPrice,
              discount_percent: validation.discountPercent,
              in_stock: targetInStock,
              last_scraped_at: nowIso,
              updated_at: nowIso,
            })
            .eq('id', r.priceId);

          if (priceChanged && allowHistoryInserts) {
            await supabase.from('price_history').insert({
              variant_id: r.variantId,
              store_id: r.storeId,
              price: validation.price,
              original_price: validation.originalPrice,
              shipping_fee: r.shippingFee,
              in_stock: targetInStock,
              scraped_at: nowIso,
            });
          }
        }
      }
    }

    processedSet.add(baseUrl);
  }

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= pending.length) break;
      const [baseUrl, rows] = pending[idx];
      await processEntry(baseUrl, rows);
      completedSinceFlush++;
      if (completedSinceFlush >= 200) {
        completedSinceFlush = 0;
        saveCheckpoint(state, processedSet);
        console.log(
          `[Progress] ${Math.min(cursor, pending.length)}/${pending.length} PDPs | ` +
            `discontinued=${state.stats.discontinuedUrls} (purgedOffers=${state.stats.offersPurged}, delProds=${state.stats.productsDeleted}) | ` +
            `fixedOOS=${state.stats.stockFixedToOos}`
        );
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, Math.max(1, pending.length)) }, () => worker())
  );
  saveCheckpoint(state, processedSet);

  // Also purge any orphaned zero-offer variants/products (active or inactive) across the catalog
  let inactiveShellsDeleted = 0;
  let orphanVarsDeleted = 0;
  if (!DRY_RUN && !MAX_URLS) {
    console.log('\nChecking for orphaned zero-offer variants and products...');
    async function keysetFetchAll<T extends { id: string }>(table: string, cols: string): Promise<T[]> {
      const rows: T[] = [];
      let cursorId: string | null = null;
      while (true) {
        let q = supabase.from(table).select(cols).order('id', { ascending: true }).limit(1000);
        if (cursorId) q = q.gt('id', cursorId);
        const { data, error } = await q;
        if (error) throw new Error(`keysetFetchAll(${table}) failed: ${error.message}`);
        const batch = (data as unknown as T[]) || [];
        rows.push(...batch);
        if (batch.length < 1000) break;
        cursorId = batch[batch.length - 1].id;
      }
      return rows;
    }

    const [allPricesMeta, allVarsMeta, allProdsMeta] = await Promise.all([
      keysetFetchAll<{ id: string; variant_id: string }>('prices', 'id, variant_id'),
      keysetFetchAll<{ id: string; product_id: string }>('product_variants', 'id, product_id'),
      keysetFetchAll<{ id: string }>('products', 'id'),
    ]);

    const varWithLivePrice = new Set<string>(allPricesMeta.map((p) => p.variant_id));
    const orphanVarIds: string[] = [];
    const prodWithLiveOffer = new Set<string>();
    for (const v of allVarsMeta) {
      if (varWithLivePrice.has(v.id)) {
        prodWithLiveOffer.add(v.product_id);
      } else {
        orphanVarIds.push(v.id);
      }
    }

    for (let i = 0; i < orphanVarIds.length; i += 100) {
      const slice = orphanVarIds.slice(i, i + 100);
      await Promise.all([
        supabase.from('store_product_identifiers').delete().in('variant_id', slice),
        supabase.from('price_alerts').delete().in('variant_id', slice),
        supabase.from('favorites').delete().in('variant_id', slice),
      ]);
      const { error: dvErr } = await supabase.from('product_variants').delete().in('id', slice);
      if (!dvErr) orphanVarsDeleted += slice.length;
    }

    const toDeleteOrphanProds: string[] = [];
    for (const p of allProdsMeta) {
      if (!prodWithLiveOffer.has(p.id)) toDeleteOrphanProds.push(p.id);
    }

    for (let i = 0; i < toDeleteOrphanProds.length; i += 100) {
      const slice = toDeleteOrphanProds.slice(i, i + 100);
      const { error: delErr } = await supabase.from('products').delete().in('id', slice);
      if (!delErr) inactiveShellsDeleted += slice.length;
    }
    console.log(
      `[Orphan Cleanup] Permanently deleted zero-offer variants=${orphanVarsDeleted}, zero-offer products=${inactiveShellsDeleted}`
    );
  }

  if (!DRY_RUN) {
    console.log('\nRefreshing product_search_summary materialized view...');
    const { error: refErr } = await supabase.rpc('refresh_product_search_summary');
    if (refErr) console.warn(`[WARN] refresh_product_search_summary: ${refErr.message}`);
  }

  const afterStats = await measureDbStorage(supabase);
  const finalReport = {
    generatedAt: new Date().toISOString(),
    dryRun: DRY_RUN,
    beforeDbMb: state.initialDbMb,
    afterDbMb: afterStats.databaseMb,
    mbSaved: Number((state.initialDbMb - afterStats.databaseMb).toFixed(2)),
    beforeCounts: beforeStats.tableCounts,
    afterCounts: afterStats.tableCounts,
    inactiveShellsDeleted,
    stats: state.stats,
  };

  console.log('\n=== Increment 10C Phase 3 Final Report ===');
  console.log(JSON.stringify(finalReport, null, 2));
}

main().catch((err) => {
  console.error('[Phase 3 10C Fatal]', err);
  process.exit(1);
});
