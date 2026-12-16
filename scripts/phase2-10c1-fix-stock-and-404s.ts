/**
 * Increment 10C.1 — Phase 2: One-Time Live Stock & Dead-404 Cleanup Sweeps Across All 5 Stores
 *
 * Actions performed cleanly with resumable `.crawl-state/` checkpoints:
 *   1. PriceOye: Audits ALL active `in_stock = true` offers via live PDP Add-to-Cart + Color-Swatch DOM rules;
 *      fixes every false `in_stock = true -> false` (e.g., QCY T13 Pro Anc Wireless Earbuds) and purges any 404/DISCONTINUED.
 *   2. Telemart: Full `/products.json` diff + direct live probe on all unseen/stale offers; purges confirmed 404/soft-404s
 *      (including `qcy-t13-anc-true-bluetooth-wireless-earbuds`) & dead `/collections/` redirects; repairs valid redirects.
 *   3. Al-Fatah: Full `/products.json` diff + manual-redirect probe on all ~3,294 unseen/legacy `/product/` URLs;
 *      repairs valid 301 -> `/products/<handle>` URLs & purges confirmed 404/soft-404/dead `/collections/` redirects.
 *   4. Shophive: Audits live Magento PDPs for 404s / soft-404s / false in-stock offers cleanly.
 *   5. Naheed: Full Typesense catalog diff + direct live probe on all unseen URLs; purges confirmed 404/soft-404s.
 *   6. Cleans any orphaned zero-offer variants/products and refreshes `product_search_summary()` once complete.
 *
 * Usage:
 *   npx tsx scripts/phase2-10c1-fix-stock-and-404s.ts
 *   npx tsx scripts/phase2-10c1-fix-stock-and-404s.ts --stores=priceoye,telemart
 *   npx tsx scripts/phase2-10c1-fix-stock-and-404s.ts --reset
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import axios from 'axios';
import {
  extractPriceOyeVariantsFromDataPrices,
  inspectPriceOyePageStatus,
  isSoft404Html,
  matchPriceOyeVariantOffer,
} from '@pakprice/shared';
import { PriceOyeScraper } from '../apps/scraper/src/scrapers/stores/PriceOyeScraper';
import { ShophiveScraper } from '../apps/scraper/src/scrapers/stores/ShophiveScraper';
import { validatePrice } from '../apps/scraper/src/validation/PriceValidator';
import { validateStoreRedirect } from '../apps/scraper/src/validation/RedirectValidator';
import { purgeDiscontinuedOffer } from '../apps/scraper/src/services/purgeDiscontinuedOffers';
import { measureDbStorage } from '../apps/scraper/src/scripts/crawl-checkpoint';
import { delay } from '../apps/scraper/src/utils/scraperUtils';
import {
  BULK_BROWSER_USER_AGENT,
  BULK_HISTORY_STORAGE_ABORT_MB,
  createBulkSupabaseClient,
  finalizeBulkRun,
  flushBulkUpdates,
  parseCliArgs,
  preloadStorePrices,
} from '../apps/scraper/src/utils/bulkRefreshHelpers';
import { reconcileUnseenStoreRows } from '../apps/scraper/src/utils/reconcileUnseenOffers';
import { sweepAlFatah, sweepNaheed, sweepTelemart } from '../apps/scraper/src/scripts/bulk-refresh-apis';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const ALL_STORES = ['priceoye', 'telemart', 'al-fatah', 'naheed', 'shophive'] as const;
const CRAWL_DIR = path.resolve(process.cwd(), 'apps/scraper/.crawl-state');
const RESET = process.argv.includes('--reset');

interface StoreMetrics {
  falseInStockFixed: number;
  purged404OrDisc: number;
  redirectsRepaired: number;
  orphanedVariantsDeleted: number;
  orphanedProductsDeleted: number;
  pricesUpdated: number;
  errors: number;
  extra?: Record<string, any>;
}

const httpClient = axios.create({
  timeout: 20000,
  maxRedirects: 5,
  validateStatus: () => true,
  headers: {
    'User-Agent': BULK_BROWSER_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  },
});

async function fetchHtmlRetry(url: string, delayMs = 0): Promise<{ status: number; finalUrl: string; html: string } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (delayMs > 0) await delay(delayMs);
    try {
      const res = await httpClient.get<string>(url);
      if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
        const ra = Number(res.headers?.['retry-after'] || 0);
        const waitMs = ra > 0 ? Math.min(ra * 1000 + 500, 30000) : 1200 * (attempt + 1);
        await delay(waitMs);
        continue;
      }
      return {
        status: res.status,
        finalUrl: String((res.request as any)?.res?.responseUrl || url),
        html: typeof res.data === 'string' ? res.data : '',
      };
    } catch {
      if (attempt === 2) return null;
      await delay(900 * (attempt + 1));
    }
  }
  return null;
}

function loadSetCheckpoint<TStats extends Record<string, any>>(
  filename: string,
  defaultStats: TStats
): { done: Set<string>; stats: TStats } {
  const filePath = path.join(CRAWL_DIR, filename);
  if (!RESET && fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return {
        done: new Set<string>(Array.isArray(parsed?.done) ? parsed.done : []),
        stats: { ...defaultStats, ...(parsed?.stats || {}) },
      };
    } catch {
      // ignore corrupt file
    }
  }
  return { done: new Set<string>(), stats: defaultStats };
}

function saveSetCheckpoint(filename: string, done: Set<string>, stats: Record<string, any>): void {
  fs.mkdirSync(CRAWL_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(CRAWL_DIR, filename),
    JSON.stringify({ updatedAt: new Date().toISOString(), done: Array.from(done), stats }),
    'utf8'
  );
}

async function getPerStoreStockCounts(supabase: any): Promise<Record<string, { inStockTrue: number; inStockFalse: number; total: number }>> {
  const { data: stores } = await supabase.from('stores').select('id, slug').in('slug', [...ALL_STORES]);
  const out: Record<string, { inStockTrue: number; inStockFalse: number; total: number }> = {};
  for (const s of stores || []) {
    const [{ count: tCnt }, { count: fCnt }] = await Promise.all([
      supabase.from('prices').select('id', { count: 'exact', head: true }).eq('store_id', s.id).eq('in_stock', true),
      supabase.from('prices').select('id', { count: 'exact', head: true }).eq('store_id', s.id).eq('in_stock', false),
    ]);
    const inStockTrue = tCnt ?? 0;
    const inStockFalse = fCnt ?? 0;
    out[s.slug] = { inStockTrue, inStockFalse, total: inStockTrue + inStockFalse };
  }
  return out;
}

async function auditPriceOye(supabase: any, allowHistory: boolean): Promise<StoreMetrics> {
  const metrics: StoreMetrics = {
    falseInStockFixed: 0,
    purged404OrDisc: 0,
    redirectsRepaired: 0,
    orphanedVariantsDeleted: 0,
    orphanedProductsDeleted: 0,
    pricesUpdated: 0,
    errors: 0,
  };

  const { data: poStore } = await supabase.from('stores').select('id').eq('slug', 'priceoye').single();
  if (!poStore) return metrics;

  const PAGE = 1000;
  let lastId: string | null = null;
  const rows: any[] = [];
  while (true) {
    let q = supabase
      .from('prices')
      .select(
        'id, variant_id, store_id, price, original_price, shipping_fee, in_stock, product_url, product_variants!inner(product_id, ram_gb, storage_gb, products!inner(name))'
      )
      .eq('store_id', poStore.id)
      .eq('in_stock', true)
      .order('id', { ascending: true })
      .limit(PAGE);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) throw new Error(`PriceOye load failed: ${error.message}`);
    const batch = data || [];
    for (const r of batch) {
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
        originalPrice: r.original_price !== null ? Number(r.original_price) : null,
        shippingFee: r.shipping_fee !== null ? Number(r.shipping_fee) : 0,
        productUrl: r.product_url,
        ramGb: pv.ram_gb ?? null,
        storageGb: pv.storage_gb ?? null,
      });
    }
    if (batch.length < PAGE) break;
    lastId = batch[batch.length - 1].id;
  }

  const byBaseUrl = new Map<string, any[]>();
  for (const r of rows) {
    const base = String(r.productUrl).split('#')[0].split('?')[0].trim();
    const list = byBaseUrl.get(base);
    if (list) list.push(r);
    else byBaseUrl.set(base, [r]);
  }

  const ck = loadSetCheckpoint('phase2-10c1-priceoye.json', { ...metrics });
  Object.assign(metrics, ck.stats);
  const pending = Array.from(byBaseUrl.entries()).filter(([u]) => !ck.done.has(u));
  console.log(`\n[Phase 2 PriceOye] ${rows.length} in_stock=true offers across ${byBaseUrl.size} PDPs (${ck.done.size} done, ${pending.length} pending)...`);

  let cursor = 0;
  let flushCtr = 0;
  const poParser = new PriceOyeScraper();

  async function processUrl(baseUrl: string, groupRows: any[]) {
    const resp = await fetchHtmlRetry(baseUrl, 40);
    if (!resp) {
      metrics.errors++;
      return;
    }

    const isGone =
      resp.status === 404 ||
      resp.status === 410 ||
      isSoft404Html(resp.html, resp.finalUrl);
    if (isGone) {
      for (const r of groupRows) {
        const pRes = await purgeDiscontinuedOffer(supabase, {
          priceId: r.priceId,
          variantId: r.variantId,
          productId: r.productId,
          storeId: r.storeId,
          reason: 'http_404_410',
        });
        if (pRes.purged) {
          metrics.purged404OrDisc++;
          if (pRes.deletedVariant) metrics.orphanedVariantsDeleted++;
          if (pRes.deletedProduct) metrics.orphanedProductsDeleted++;
        }
      }
      ck.done.add(baseUrl);
      return;
    }

    if (resp.status !== 200 || !resp.html) {
      metrics.errors++;
      return;
    }

    const redir = validateStoreRedirect({
      storeSlug: 'priceoye',
      originalUrl: baseUrl,
      finalUrl: resp.finalUrl,
    });
    if (!redir.isValid) {
      for (const r of groupRows) {
        const pRes = await purgeDiscontinuedOffer(supabase, {
          priceId: r.priceId,
          variantId: r.variantId,
          productId: r.productId,
          storeId: r.storeId,
          reason: 'http_404_410',
        });
        if (pRes.purged) {
          metrics.purged404OrDisc++;
          if (pRes.deletedVariant) metrics.orphanedVariantsDeleted++;
          if (pRes.deletedProduct) metrics.orphanedProductsDeleted++;
        }
      }
      ck.done.add(baseUrl);
      return;
    }

    const pageStatus = inspectPriceOyePageStatus(resp.html);
    if (pageStatus.isDiscontinued) {
      for (const r of groupRows) {
        const pRes = await purgeDiscontinuedOffer(supabase, {
          priceId: r.priceId,
          variantId: r.variantId,
          productId: r.productId,
          storeId: r.storeId,
          reason: 'discontinued',
        });
        if (pRes.purged) {
          metrics.purged404OrDisc++;
          if (pRes.deletedVariant) metrics.orphanedVariantsDeleted++;
          if (pRes.deletedProduct) metrics.orphanedProductsDeleted++;
        }
      }
      ck.done.add(baseUrl);
      return;
    }

    const dataOffers = extractPriceOyeVariantsFromDataPrices(resp.html);
    const singleParsed = dataOffers.length === 0 ? poParser.extractProductFromHtml(resp.html, resp.finalUrl) : null;
    const nowIso = new Date().toISOString();

    for (const r of groupRows) {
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
      } else if (singleParsed) {
        targetInStock = Boolean(singleParsed.inStock) && pageStatus.inStock;
        targetPrice = singleParsed.price;
        targetOrig = singleParsed.originalPrice ?? null;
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
      if (!targetInStock || priceChanged) {
        if (!targetInStock) {
          metrics.falseInStockFixed++;
          if (metrics.falseInStockFixed <= 25) {
            console.log(`  [PriceOye FIX OOS] ${r.productName} (${r.productUrl})`);
          }
        }
        if (priceChanged) metrics.pricesUpdated++;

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

        if (priceChanged && allowHistory) {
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

    ck.done.add(baseUrl);
  }

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= pending.length) break;
      const [u, grp] = pending[idx];
      await processUrl(u, grp);
      flushCtr++;
      if (flushCtr >= 150) {
        flushCtr = 0;
        saveSetCheckpoint('phase2-10c1-priceoye.json', ck.done, metrics);
        console.log(
          `  [PriceOye Progress] ${Math.min(cursor, pending.length)}/${pending.length} PDPs | fixedOOS=${metrics.falseInStockFixed}, purged=${metrics.purged404OrDisc}, errors=${metrics.errors}`
        );
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(8, Math.max(1, pending.length)) }, () => worker()));
  saveSetCheckpoint('phase2-10c1-priceoye.json', ck.done, metrics);
  return metrics;
}

async function auditCatalogDiffStore(
  supabase: any,
  storeSlug: 'telemart' | 'al-fatah' | 'naheed'
): Promise<StoreMetrics> {
  const metrics: StoreMetrics = {
    falseInStockFixed: 0,
    purged404OrDisc: 0,
    redirectsRepaired: 0,
    orphanedVariantsDeleted: 0,
    orphanedProductsDeleted: 0,
    pricesUpdated: 0,
    errors: 0,
  };

  console.log(`\n[Phase 2 ${storeSlug}] Preloading prices & running full catalog sweep...`);
  const index = await preloadStorePrices(supabase, [storeSlug]);
  const sr =
    storeSlug === 'telemart'
      ? await sweepTelemart(index, null)
      : storeSlug === 'al-fatah'
        ? await sweepAlFatah(index, null)
        : await sweepNaheed(index, null);

  // Track false in-stock corrections coming straight from live API/Typesense diffs
  for (const c of sr.candidates) {
    if (c.existing.in_stock && !c.newInStock) metrics.falseInStockFixed++;
  }
  const bulkFlush = await flushBulkUpdates(supabase, sr.candidates, `Phase2 ${storeSlug}`, 300);
  metrics.pricesUpdated += bulkFlush.priceChanged;

  const matchedIds = new Set(sr.candidates.map((c) => c.existing.id));
  const unseenAll = Array.from(index.rowsById.values()).filter((r) => !matchedIds.has(r.id));

  const ckFile = `phase2-10c1-${storeSlug}.json`;
  const ck = loadSetCheckpoint(ckFile, { ...metrics });
  Object.assign(metrics, ck.stats);
  const unseenPending = unseenAll.filter((r) => !ck.done.has(r.id));

  console.log(
    `[Phase 2 ${storeSlug}] Full sweep complete=${sr.completedFullSweep}, liveItems=${sr.fetchedItems}, unseen=${unseenAll.length} (${ck.done.size} checkpointed, ${unseenPending.length} pending)...`
  );

  if (sr.completedFullSweep && unseenPending.length > 0) {
    const chunkSize = storeSlug === 'naheed' ? 500 : 200;
    const conc = storeSlug === 'naheed' ? 6 : 1;
    const waitMs = storeSlug === 'naheed' ? 80 : storeSlug === 'al-fatah' ? 280 : 320;

    for (let i = 0; i < unseenPending.length; i += chunkSize) {
      const slice = unseenPending.slice(i, i + chunkSize);
      const rec = await reconcileUnseenStoreRows({
        supabase,
        rows: slice,
        liveShopifyByHandle: sr.liveByHandle,
        activeOrigin: sr.activeOrigin,
        concurrency: conc,
        delayMs: waitMs,
        maxToCheck: null,
        logPrefix: `Phase2 ${storeSlug}`,
        onRowDone: (id) => ck.done.add(id),
      });

      for (const c of rec.repairCandidates) {
        if (c.existing.in_stock && !c.newInStock) metrics.falseInStockFixed++;
      }
      if (rec.repairCandidates.length > 0) {
        const repFlush = await flushBulkUpdates(supabase, rec.repairCandidates, `Phase2 Repair ${storeSlug}`, 200);
        metrics.pricesUpdated += repFlush.priceChanged;
      }

      metrics.purged404OrDisc += rec.stats.purged404;
      metrics.orphanedVariantsDeleted += rec.stats.deletedVariants;
      metrics.orphanedProductsDeleted += rec.stats.deletedProducts;
      metrics.redirectsRepaired += rec.stats.repairedRedirects;
      metrics.errors += rec.stats.errors;

      saveSetCheckpoint(ckFile, ck.done, metrics);
      console.log(
        `  [Phase2 ${storeSlug} Unseen Chunk ${Math.min(i + chunkSize, unseenPending.length)}/${unseenPending.length}] ` +
          `purged404=${metrics.purged404OrDisc}, repaired=${metrics.redirectsRepaired}, err=${metrics.errors}`
      );
    }
  }

  saveSetCheckpoint(ckFile, ck.done, metrics);
  return metrics;
}

async function auditShophive(supabase: any, allowHistory: boolean): Promise<StoreMetrics> {
  const metrics: StoreMetrics = {
    falseInStockFixed: 0,
    purged404OrDisc: 0,
    redirectsRepaired: 0,
    orphanedVariantsDeleted: 0,
    orphanedProductsDeleted: 0,
    pricesUpdated: 0,
    errors: 0,
  };

  const index = await preloadStorePrices(supabase, ['shophive']);
  const allRows = Array.from(index.rowsById.values());
  const ck = loadSetCheckpoint('phase2-10c1-shophive.json', { ...metrics });
  Object.assign(metrics, ck.stats);
  const pending = allRows.filter((r) => !ck.done.has(r.id));

  console.log(`\n[Phase 2 Shophive] Auditing ${allRows.length} Shophive PDPs (${ck.done.size} done, ${pending.length} pending)...`);

  const scraper = new ShophiveScraper();
  let cursor = 0;
  let flushCtr = 0;

  async function processRow(row: any) {
    const resp = await fetchHtmlRetry(row.product_url, 60);
    if (!resp) {
      metrics.errors++;
      return;
    }

    const redir = validateStoreRedirect({
      storeSlug: 'shophive',
      originalUrl: row.product_url,
      finalUrl: resp.finalUrl,
    });
    const isDeadLanding =
      resp.status === 404 ||
      resp.status === 410 ||
      isSoft404Html(resp.html, resp.finalUrl) ||
      (!redir.isValid && /(?:homepage|404|search|checkout|customer)/i.test(redir.reason || ''));

    if (isDeadLanding) {
      const pRes = await purgeDiscontinuedOffer(supabase, {
        priceId: row.id,
        variantId: row.variant_id,
        storeId: row.store_id,
        reason: 'http_404_410',
      });
      if (pRes.purged) {
        metrics.purged404OrDisc++;
        if (pRes.deletedVariant) metrics.orphanedVariantsDeleted++;
        if (pRes.deletedProduct) metrics.orphanedProductsDeleted++;
      }
      ck.done.add(row.id);
      return;
    }

    if (resp.status !== 200 || !resp.html) {
      metrics.errors++;
      return;
    }

    const ext = scraper.extractProductFromHtml(resp.html, resp.finalUrl, 'electronics');
    if (ext && ext.price > 0) {
      const validation = validatePrice({
        price: ext.price,
        originalPrice: ext.originalPrice ?? null,
        discountPercent: ext.discountPercent ?? null,
        shippingFee: row.shipping_fee ?? 0,
        inStock: Boolean(ext.inStock),
        stockCount: null,
        previousPrice: row.price > 0 ? row.price : null,
        previousOriginalPrice: row.original_price,
      });

      if (validation.action !== 'rejected') {
        const priceChanged = Math.abs(row.price - validation.price) > 0.01;
        const stockChanged = row.in_stock !== Boolean(ext.inStock);
        const urlChanged = resp.finalUrl && resp.finalUrl !== row.product_url && redir.isValid;
        if (row.in_stock && !ext.inStock) metrics.falseInStockFixed++;
        if (priceChanged) metrics.pricesUpdated++;
        if (urlChanged) metrics.redirectsRepaired++;

        if (stockChanged || priceChanged || urlChanged) {
          const nowIso = new Date().toISOString();
          await supabase
            .from('prices')
            .update({
              price: validation.price,
              original_price: validation.originalPrice,
              discount_percent: validation.discountPercent,
              in_stock: Boolean(ext.inStock),
              product_url: urlChanged ? resp.finalUrl : row.product_url,
              last_scraped_at: nowIso,
              updated_at: nowIso,
            })
            .eq('id', row.id);

          if (priceChanged && allowHistory) {
            await supabase.from('price_history').insert({
              variant_id: row.variant_id,
              store_id: row.store_id,
              price: validation.price,
              original_price: validation.originalPrice,
              shipping_fee: row.shipping_fee ?? 0,
              in_stock: Boolean(ext.inStock),
              scraped_at: nowIso,
            });
          }
        }
      }
    }

    ck.done.add(row.id);
  }

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= pending.length) break;
      await processRow(pending[idx]);
      flushCtr++;
      if (flushCtr >= 200) {
        flushCtr = 0;
        saveSetCheckpoint('phase2-10c1-shophive.json', ck.done, metrics);
        console.log(
          `  [Shophive Progress] ${Math.min(cursor, pending.length)}/${pending.length} | fixedOOS=${metrics.falseInStockFixed}, purged=${metrics.purged404OrDisc}, errors=${metrics.errors}`
        );
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(8, Math.max(1, pending.length)) }, () => worker()));
  saveSetCheckpoint('phase2-10c1-shophive.json', ck.done, metrics);
  return metrics;
}

async function reconcileGlobalZeroOfferOrphans(supabase: any): Promise<{ deletedVariants: number; deletedProducts: number }> {
  async function keysetFetchAll<T extends { id: string }>(table: string, cols: string): Promise<T[]> {
    const out: T[] = [];
    let lastId: string | null = null;
    while (true) {
      let q = supabase.from(table).select(cols).order('id', { ascending: true }).limit(1000);
      if (lastId) q = q.gt('id', lastId);
      const { data, error } = await q;
      if (error) throw new Error(`keysetFetchAll(${table}) failed: ${error.message}`);
      const batch = (data as T[]) || [];
      out.push(...batch);
      if (batch.length < 1000) break;
      lastId = batch[batch.length - 1].id;
    }
    return out;
  }

  const [allPricesMeta, allVarsMeta, allProdsMeta] = await Promise.all([
    keysetFetchAll<{ id: string; variant_id: string }>('prices', 'id, variant_id'),
    keysetFetchAll<{ id: string; product_id: string }>('product_variants', 'id, product_id'),
    keysetFetchAll<{ id: string }>('products', 'id'),
  ]);

  const varWithPrice = new Set(allPricesMeta.map((p) => p.variant_id));
  const orphanVarIds: string[] = [];
  const prodWithPrice = new Set<string>();
  for (const v of allVarsMeta) {
    if (varWithPrice.has(v.id)) prodWithPrice.add(v.product_id);
    else orphanVarIds.push(v.id);
  }

  let deletedVariants = 0;
  for (let i = 0; i < orphanVarIds.length; i += 100) {
    const slice = orphanVarIds.slice(i, i + 100);
    await Promise.all([
      supabase.from('store_product_identifiers').delete().in('variant_id', slice),
      supabase.from('price_alerts').delete().in('variant_id', slice),
      supabase.from('favorites').delete().in('variant_id', slice),
    ]);
    const { error } = await supabase.from('product_variants').delete().in('id', slice);
    if (!error) deletedVariants += slice.length;
  }

  const orphanProdIds = allProdsMeta.filter((p) => !prodWithPrice.has(p.id)).map((p) => p.id);
  let deletedProducts = 0;
  for (let i = 0; i < orphanProdIds.length; i += 100) {
    const slice = orphanProdIds.slice(i, i + 100);
    const { error } = await supabase.from('products').delete().in('id', slice);
    if (!error) deletedProducts += slice.length;
  }

  return { deletedVariants, deletedProducts };
}

async function main() {
  const { stores: cliStores } = parseCliArgs(process.argv.slice(2));
  const skipFinalize = process.argv.includes('--skip-finalize');
  const finalizeOnly = process.argv.includes('--finalize-only');
  const initOnly = process.argv.includes('--init-only');
  const selectedStores = finalizeOnly || initOnly
    ? []
    : (cliStores || [...ALL_STORES]).filter((s): s is (typeof ALL_STORES)[number] =>
        (ALL_STORES as readonly string[]).includes(s)
      );

  const supabase = createBulkSupabaseClient();
  const beforePath = path.join(CRAWL_DIR, 'phase2-10c1-before.json');
  fs.mkdirSync(CRAWL_DIR, { recursive: true });

  let beforeDb: { databaseMb: number };
  let beforeCounts: Record<string, { inStockTrue: number; inStockFalse: number; total: number }>;
  if (!finalizeOnly && (initOnly || RESET || !fs.existsSync(beforePath))) {
    const measured = await measureDbStorage(supabase);
    beforeDb = { databaseMb: measured.databaseMb };
    beforeCounts = await getPerStoreStockCounts(supabase);
    fs.writeFileSync(beforePath, JSON.stringify({ databaseMb: beforeDb.databaseMb, perStore: beforeCounts }, null, 2), 'utf8');
  } else if (fs.existsSync(beforePath)) {
    const saved = JSON.parse(fs.readFileSync(beforePath, 'utf8'));
    beforeDb = { databaseMb: saved.databaseMb };
    beforeCounts = saved.perStore;
  } else {
    const measured = await measureDbStorage(supabase);
    beforeDb = { databaseMb: measured.databaseMb };
    beforeCounts = await getPerStoreStockCounts(supabase);
  }

  if (initOnly) {
    console.log('[Phase 2 Before Snapshot Saved]', { databaseMb: beforeDb.databaseMb, perStore: beforeCounts });
    return;
  }

  const allowHistory = beforeDb.databaseMb < BULK_HISTORY_STORAGE_ABORT_MB;
  console.log(`=== Increment 10C.1 Phase 2 Live Cleanup | stores=[${selectedStores.join(',')}] | finalizeOnly=${finalizeOnly} ===`);

  const results: Record<string, StoreMetrics> = {};
  if (selectedStores.includes('priceoye')) {
    results.priceoye = await auditPriceOye(supabase, allowHistory);
  }
  if (selectedStores.includes('telemart')) {
    results.telemart = await auditCatalogDiffStore(supabase, 'telemart');
  }
  if (selectedStores.includes('al-fatah')) {
    results['al-fatah'] = await auditCatalogDiffStore(supabase, 'al-fatah');
  }
  if (selectedStores.includes('naheed')) {
    results.naheed = await auditCatalogDiffStore(supabase, 'naheed');
  }
  if (selectedStores.includes('shophive')) {
    results.shophive = await auditShophive(supabase, allowHistory);
  }

  if (skipFinalize) {
    console.log('[Phase 2 Shard Done — skipping global finalizer]', results);
    return;
  }

  // Merge store metrics from checkpoints when finalizing across shards
  const ckFiles: Record<string, string> = {
    priceoye: 'phase2-10c1-priceoye.json',
    telemart: 'phase2-10c1-telemart.json',
    'al-fatah': 'phase2-10c1-al-fatah.json',
    naheed: 'phase2-10c1-naheed.json',
    shophive: 'phase2-10c1-shophive.json',
  };
  for (const [slug, ckFile] of Object.entries(ckFiles)) {
    const fp = path.join(CRAWL_DIR, ckFile);
    if (!results[slug] && fs.existsSync(fp)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
        if (parsed?.stats) results[slug] = parsed.stats;
      } catch {}
    }
  }

  const orphanSweep = await reconcileGlobalZeroOfferOrphans(supabase);
  console.log('\n[Global Orphan Reconciler]', orphanSweep);

  const afterDb = await finalizeBulkRun(supabase, 'Phase2 10C.1');
  const afterCounts = await getPerStoreStockCounts(supabase);

  const summary = {
    generatedAt: new Date().toISOString(),
    beforeDbMb: beforeDb.databaseMb,
    afterDbMb: afterDb?.databaseMb ?? null,
    perStoreBefore: beforeCounts,
    perStoreAfter: afterCounts,
    storeMetrics: results,
    orphanSweep,
  };

  fs.writeFileSync(path.join(CRAWL_DIR, 'phase2-10c1-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log('\n=== Increment 10C.1 Phase 2 Summary ===');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error('[Phase 2 10C.1 Fatal]', err);
  process.exit(1);
});
