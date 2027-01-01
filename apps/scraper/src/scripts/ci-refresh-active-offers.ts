/**
 * Increment 10A — Phase 3: Production-Safe Priority Multi-Store + Stale Tail Cron Refresh
 *
 * Designed for GitHub Actions cron (0 star/8 * * *):
 * - Priority Queue First: Oldest stale offers (last_scraped_at < NOW() - 24h) on multi-store
 *   comparison products (store_count >= 2)
 * - Stale Tail Second: Oldest stale single-store offers (< 24h excluded) filling remaining capacity
 *   so deep PriceOye/Shophive PDPs not seen on category pages stay fresh
 * - Default REFRESH_BATCH_LIMIT raised from 80 to 200 with polite per-store concurrency (4)
 * - Strict allowCreate = false, PriceValidator, DomainValidator & RedirectValidator
 * - Change-only price_history inserts + 440 MB Supabase storage guardrail + refresh_product_search_summary()
 */

import dotenv from 'dotenv';
import path from 'path';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { PriceOyeScraper } from '../scrapers/stores/PriceOyeScraper';
import { TelemartScraper } from '../scrapers/stores/TelemartScraper';
import { ShophiveScraper } from '../scrapers/stores/ShophiveScraper';
import { NaheedScraper } from '../scrapers/stores/NaheedScraper';
import { AlFatahScraper } from '../scrapers/stores/AlFatahScraper';
import { PriceRepository } from '../repositories/PriceRepository';
import { AlertNotificationDispatcher } from '../services/AlertNotificationDispatcher';
import { validatePrice } from '../validation/PriceValidator';
import { STORE_BASE_DOMAINS, isValidStoreDomain } from '../validation/DomainValidator';
import { validateStoreRedirect } from '../validation/RedirectValidator';
import { scraperConfig } from '../config/scraperConfig';
import { delay } from '../utils/scraperUtils';
import { fetchWithBackoff, measureDbStorage } from './crawl-checkpoint';
import { extractShopifyPrimaryImageUrl, isSoft404Html, resolveProductImageUpgrade } from '@pakprice/shared';
import {
  BULK_HISTORY_STORAGE_ABORT_MB,
  extractAlFatahSlug,
  extractNaheedUrlKey,
  extractTelemartHandleAndVariant,
  finalizeBulkRun,
} from '../utils/bulkRefreshHelpers';
import { purgeDiscontinuedOffer } from '../services/purgeDiscontinuedOffers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const CORE_STORES = ['priceoye', 'telemart', 'shophive', 'naheed', 'al-fatah'] as const;
const DEFAULT_BATCH_LIMIT = 400;
const PER_STORE_CONCURRENCY = 4;
const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;
const PRIORITY_STALE_MS = 48 * 60 * 60 * 1000;
const HIGH_VALUE_CATEGORY_SLUGS = new Set([
  'mobiles',
  'laptops',
  'gaming-laptops',
  'tablets',
  'tvs',
  'air-conditioners',
  'refrigerators',
  'smart-watches',
  'headphones-audio',
]);

interface StaleOfferRow {
  id: string;
  variant_id: string;
  store_id: string;
  store_slug: string;
  product_id: string;
  product_name: string;
  product_image_url?: string | null;
  product_url: string;
  price: number;
  original_price: number | null;
  shipping_fee: number | null;
  last_scraped_at: string | null;
  ram_gb?: number | null;
  storage_gb?: number | null;
  store_count: number;
  category_slug?: string | null;
  in_stock?: boolean;
  queue_tier: 'priority_multistore' | 'stale_high_value' | 'stale_tail';
}

async function fetchShopifyViaSuggest(
  origin: string,
  handle: string
): Promise<{ raw: any; activeOrigin: string } | null> {
  const queryText = handle.replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  if (!queryText) return null;

  const url = `${origin}/search/suggest.json?q=${encodeURIComponent(queryText)}&resources[type]=product&resources[options][unavailable_products]=show`;
  try {
    const res = await fetchWithBackoff<any>(url, {
      headers: { 'User-Agent': scraperConfig.userAgent, Accept: 'application/json' },
      timeout: 12000,
      maxRetries: 1,
      baseBackoffMs: 1500,
    });
    const products: any[] = res.data?.resources?.results?.products || [];
    const targetLow = handle.toLowerCase();

    const match = products.find((p) => String(p?.handle || '').toLowerCase() === targetLow);
    if (!match) return null;

    let activeOrigin = origin;
    try {
      const finUrl = res.request?.res?.responseUrl;
      if (finUrl) activeOrigin = new URL(finUrl).origin;
    } catch {}

    const raw = {
      id: match.id || handle,
      title: match.title || handle,
      handle: match.handle || handle,
      vendor: match.vendor || null,
      body_html: match.body || null,
      variants: [
        {
          id: match.id || handle,
          price: match.price ?? match.price_min,
          compare_at_price: match.compare_at_price_min ?? match.compare_at_price_max ?? null,
          available: match.available === true,
        },
      ],
    };
    return { raw, activeOrigin };
  } catch {
    return null;
  }
}

async function fetchShopifyBulkMatches(
  origin: string,
  targetHandles: Set<string>,
  maxBulkPages: number
): Promise<Map<string, { raw: any; activeOrigin: string }>> {
  const found = new Map<string, { raw: any; activeOrigin: string }>();
  if (targetHandles.size === 0) return found;

  // Small batches use fast /search/suggest.json (<250ms, avoids Shopify per-product /products/*.json 429 throttle)
  if (targetHandles.size <= 15) {
    for (const h of targetHandles) {
      const m = await fetchShopifyViaSuggest(origin, h);
      if (m) {
        found.set(h, m);
        const rh = String(m.raw.handle || '').toLowerCase();
        if (rh && !found.has(rh)) found.set(rh, m);
      }
      await delay(250);
    }
    return found;
  }

  let page = 1;
  let activeOrigin = origin;
  while (found.size < targetHandles.size && page <= maxBulkPages) {
    const apiUrl = `${activeOrigin}/products.json?limit=250&page=${page}`;
    try {
      const res = await fetchWithBackoff<{ products?: any[] }>(apiUrl, {
        headers: { 'User-Agent': scraperConfig.userAgent, Accept: 'application/json' },
        timeout: 15000,
        maxRetries: 3,
        baseBackoffMs: 2500,
      });
      const finalUrl: string = res.request?.res?.responseUrl || apiUrl;
      try {
        activeOrigin = new URL(finalUrl).origin;
      } catch {}

      const products = Array.isArray(res.data?.products) ? res.data.products : [];
      if (products.length === 0) break;

      for (const raw of products) {
        const h = typeof raw?.handle === 'string' ? raw.handle.toLowerCase() : null;
        if (h && targetHandles.has(h) && !found.has(h)) {
          found.set(h, { raw, activeOrigin });
        }
      }

      if (products.length < 250 || found.size >= targetHandles.size) break;
      page++;
      await delay(1200);
    } catch (err: any) {
      console.warn(`[CI Refresh] Bulk ${origin} page ${page} aborted cleanly: ${err.message}`);
      break;
    }
  }

  // Fallback via /search/suggest.json for up to 10 remaining unmatched handles
  const remaining = [...targetHandles].filter((h) => !found.has(h)).slice(0, 10);
  for (const h of remaining) {
    const m = await fetchShopifyViaSuggest(activeOrigin, h);
    if (m) found.set(h, m);
    await delay(200);
  }

  return found;
}

async function fetchTelemartBulkMatches(
  targetHandles: Set<string>
): Promise<Map<string, { raw: any; activeOrigin: string }>> {
  return fetchShopifyBulkMatches('https://www.telemart.pk', targetHandles, 20);
}

async function fetchAlFatahBulkMatches(targetSlugs: Set<string>): Promise<Map<string, any>> {
  const matches = await fetchShopifyBulkMatches('https://alfatah.com.pk', targetSlugs, 20);
  const out = new Map<string, any>();
  for (const [k, v] of matches.entries()) {
    out.set(k, { kind: 'shopify', raw: v.raw });
  }
  return out;
}

async function fetchNaheedBulkMatches(
  targetUrlKeys: Set<string>,
  scraper: NaheedScraper
): Promise<Map<string, any>> {
  const found = new Map<string, any>();
  if (targetUrlKeys.size === 0) return found;

  const { node, apiKey, collection } = scraper.getTypesenseConfig();
  const keys = Array.from(targetUrlKeys);
  const CHUNK_SIZE = 25;

  for (let i = 0; i < keys.length; i += CHUNK_SIZE) {
    const chunk = keys.slice(i, i + CHUNK_SIZE);
    const quoted = chunk.map((k) => `\`${k.replace(/`/g, '')}\``).join(',');
    const filterBy = `url_key:=[${quoted}]`;
    const url =
      `https://${node}/collections/${collection}/documents/search?q=*&filter_by=${encodeURIComponent(filterBy)}` +
      `&per_page=100&exclude_fields=vect3`;

    try {
      const res = await fetchWithBackoff<{ hits?: Array<{ document: any }> }>(url, {
        headers: {
          'User-Agent': scraperConfig.userAgent,
          Accept: 'application/json',
          'x-typesense-api-key': apiKey,
        },
        timeout: 15000,
        maxRetries: 2,
      });
      for (const hit of res.data?.hits || []) {
        const doc = hit?.document;
        const uk = typeof doc?.url_key === 'string' ? doc.url_key.toLowerCase() : null;
        if (uk && targetUrlKeys.has(uk)) {
          found.set(uk, doc);
        }
      }
      if (i + CHUNK_SIZE < keys.length) await delay(200);
    } catch (err: any) {
      console.warn(`[CI Refresh] Naheed Typesense bulk chunk failed cleanly: ${err.message}`);
    }
  }
  return found;
}

async function loadMultiStoreProductCounts(supabase: SupabaseClient): Promise<Map<string, number>> {
  const storeCountByProduct = new Map<string, number>();
  const PAGE = 1000;
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from('product_search_summary')
      .select('product_id, store_count')
      .gte('store_count', 2)
      .order('store_count', { ascending: false })
      .order('product_id', { ascending: true })
      .range(offset, offset + PAGE - 1);

    if (error) {
      console.warn(`[CI Refresh] product_search_summary lookup warning (${error.message}); using candidate counting fallback.`);
      return storeCountByProduct;
    }
    if (!data || data.length === 0) break;

    for (const row of data as any[]) {
      if (row.product_id) {
        storeCountByProduct.set(row.product_id, Number(row.store_count) || 2);
      }
    }
    if (data.length < PAGE) break;
    offset += PAGE;
  }

  return storeCountByProduct;
}

const PRICE_SELECT = `
  id,
  variant_id,
  store_id,
  product_url,
  price,
  original_price,
  shipping_fee,
  in_stock,
  last_scraped_at,
  product_variants!inner (
    id,
    product_id,
    ram_gb,
    storage_gb,
    products!inner (
      id,
      name,
      image_url,
      categories (
        slug
      )
    )
  )
`.trim();

function toOfferRow(
  raw: any,
  storeSlugById: Map<string, string>,
  storeCount: number,
  tier: 'priority_multistore' | 'stale_high_value' | 'stale_tail'
): StaleOfferRow | null {
  const slug = storeSlugById.get(raw.store_id) || '';
  const url = String(raw.product_url || '').trim();
  const prod = raw.product_variants?.products;
  if (!slug || !url || !prod?.id) return null;

  const catObj = Array.isArray(prod.categories) ? prod.categories[0] : prod.categories;

  return {
    id: raw.id,
    variant_id: raw.variant_id,
    store_id: raw.store_id,
    store_slug: slug,
    product_id: prod.id,
    product_name: prod.name || 'Product',
    product_image_url: prod.image_url ?? null,
    product_url: url,
    price: Number(raw.price),
    original_price: raw.original_price !== null && raw.original_price !== undefined ? Number(raw.original_price) : null,
    shipping_fee: raw.shipping_fee !== null && raw.shipping_fee !== undefined ? Number(raw.shipping_fee) : 0,
    last_scraped_at: raw.last_scraped_at || null,
    ram_gb: raw.product_variants?.ram_gb ?? null,
    storage_gb: raw.product_variants?.storage_gb ?? null,
    store_count: storeCount,
    category_slug: catObj?.slug || null,
    in_stock: Boolean(raw.in_stock),
    queue_tier: tier,
  };
}

/**
 * Selects up to `batchLimit` offers ordered strictly:
 *   1. Oldest stale offers (last_scraped_at < NOW() - 24h) on multi-store products (store_count >= 2)
 *   2. Remaining capacity filled by oldest stale offers (stale tail across all stores)
 */
async function buildPriorityAndTailQueue(
  supabase: SupabaseClient,
  storeIds: string[],
  storeSlugById: Map<string, string>,
  batchLimit: number
): Promise<StaleOfferRow[]> {
  const staleCutoffIso = new Date(Date.now() - STALE_THRESHOLD_MS).toISOString();
  const staleFilter = `last_scraped_at.is.null,last_scraped_at.lt.${staleCutoffIso}`;
  const multiStoreCounts = await loadMultiStoreProductCounts(supabase);

  const selectedById = new Map<string, StaleOfferRow>();
  const priorityCandidates: StaleOfferRow[] = [];

  // Phase 3 Step 1: Query stale offers on multi-store products (store_count >= 2)
  if (multiStoreCounts.size > 0) {
    const multiIds = Array.from(multiStoreCounts.keys());
    const PRODUCT_CHUNK = 200;
    const staleVariantsPool: Array<{ variantId: string; productId: string }> = [];

    for (let i = 0; i < multiIds.length; i += PRODUCT_CHUNK) {
      const { data: vRows } = await supabase
        .from('product_variants')
        .select('id, product_id')
        .in('product_id', multiIds.slice(i, i + PRODUCT_CHUNK))
        .eq('is_active', true);
      for (const v of vRows || []) {
        staleVariantsPool.push({ variantId: v.id, productId: v.product_id });
      }
    }

    const VAR_CHUNK = 250;
    const perQueryCap = Math.max(batchLimit, 150);
    for (let i = 0; i < staleVariantsPool.length; i += VAR_CHUNK) {
      const sliceIds = staleVariantsPool.slice(i, i + VAR_CHUNK).map((x) => x.variantId);
      const { data: pRows, error: pErr } = await supabase
        .from('prices')
        .select(PRICE_SELECT)
        .in('store_id', storeIds)
        .in('variant_id', sliceIds)
        .not('product_url', 'is', null)
        .or(staleFilter)
        .order('last_scraped_at', { ascending: true, nullsFirst: true })
        .limit(perQueryCap);

      if (pErr || !pRows) continue;
      for (const raw of pRows as any[]) {
        const pid = raw.product_variants?.product_id;
        const sc = (pid && multiStoreCounts.get(pid)) || 2;
        const mapped = toOfferRow(raw, storeSlugById, sc, 'priority_multistore');
        if (mapped) priorityCandidates.push(mapped);
      }
    }
  }

  priorityCandidates.sort((a, b) => {
    const tA = a.last_scraped_at ? new Date(a.last_scraped_at).getTime() : 0;
    const tB = b.last_scraped_at ? new Date(b.last_scraped_at).getTime() : 0;
    if (tA !== tB) return tA - tB;
    return b.store_count - a.store_count;
  });

  for (const row of priorityCandidates) {
    if (selectedById.size >= batchLimit) break;
    if (!selectedById.has(row.id)) {
      selectedById.set(row.id, row);
    }
  }

  // Phase 3 Step 2: Catch-up queue prioritizing stale in-stock offers (>48h) in high-value categories
  // and high-stale stores (Shophive / PriceOye) so permanently-500 rows cannot starve active phones/laptops.
  if (selectedById.size < batchLimit) {
    const remaining = batchLimit - selectedById.size;
    const priorityStaleCutoffIso = new Date(Date.now() - PRIORITY_STALE_MS).toISOString();
    const highValueQuota = Math.max(1, Math.floor(remaining * 0.8));

    const { data: inStockStaleRows } = await supabase
      .from('prices')
      .select(PRICE_SELECT)
      .in('store_id', storeIds)
      .eq('in_stock', true)
      .not('product_url', 'is', null)
      .lt('last_scraped_at', priorityStaleCutoffIso)
      .order('last_scraped_at', { ascending: false })
      .limit(Math.min(Math.max(highValueQuota * 4, 400), 1500));

    if (Array.isArray(inStockStaleRows)) {
      const scored = inStockStaleRows
        .map((raw: any) => {
          const pid = raw.product_variants?.product_id;
          const sc = (pid && multiStoreCounts.get(pid)) || 1;
          return toOfferRow(raw, storeSlugById, sc, 'stale_high_value');
        })
        .filter((r): r is StaleOfferRow => Boolean(r && !selectedById.has(r.id)))
        .sort((a, b) => {
          const aHighCat = a.category_slug && HIGH_VALUE_CATEGORY_SLUGS.has(a.category_slug) ? 1 : 0;
          const bHighCat = b.category_slug && HIGH_VALUE_CATEGORY_SLUGS.has(b.category_slug) ? 1 : 0;
          if (aHighCat !== bHighCat) return bHighCat - aHighCat;

          const aStoreBoost = a.store_slug === 'shophive' || a.store_slug === 'priceoye' ? 1 : 0;
          const bStoreBoost = b.store_slug === 'shophive' || b.store_slug === 'priceoye' ? 1 : 0;
          if (aStoreBoost !== bStoreBoost) return bStoreBoost - aStoreBoost;

          const tA = a.last_scraped_at ? new Date(a.last_scraped_at).getTime() : 0;
          const tB = b.last_scraped_at ? new Date(b.last_scraped_at).getTime() : 0;
          return tA - tB;
        });

      for (const row of scored) {
        if (selectedById.size >= batchLimit - (remaining - highValueQuota)) break;
        if (!selectedById.has(row.id)) selectedById.set(row.id, row);
      }
    }
  }

  // Phase 3 Step 3: Fill remaining capacity with oldest stale tail offers (> 24h) across all stores
  if (selectedById.size < batchLimit) {
    const remaining = batchLimit - selectedById.size;
    const fetchLimit = Math.min(Math.max(remaining * 2 + selectedById.size, 250), 1000);
    const { data: tailRows, error: tailErr } = await supabase
      .from('prices')
      .select(PRICE_SELECT)
      .in('store_id', storeIds)
      .not('product_url', 'is', null)
      .or(staleFilter)
      .order('last_scraped_at', { ascending: true, nullsFirst: true })
      .limit(fetchLimit);

    if (!tailErr && Array.isArray(tailRows)) {
      for (const raw of tailRows as any[]) {
        if (selectedById.size >= batchLimit) break;
        if (selectedById.has(raw.id)) continue;
        const pid = raw.product_variants?.product_id;
        const sc = (pid && multiStoreCounts.get(pid)) || 1;
        const mapped = toOfferRow(raw, storeSlugById, sc, sc >= 2 ? 'priority_multistore' : 'stale_tail');
        if (mapped) selectedById.set(mapped.id, mapped);
      }
    }
  }

  // Fallback only if zero offers in DB are >24h stale (keeps manual dispatch / smoke tests productive)
  if (selectedById.size === 0) {
    const { data: fallbackRows } = await supabase
      .from('prices')
      .select(PRICE_SELECT)
      .in('store_id', storeIds)
      .not('product_url', 'is', null)
      .order('last_scraped_at', { ascending: true, nullsFirst: true })
      .limit(batchLimit);

    for (const raw of (fallbackRows as any[]) || []) {
      const pid = raw.product_variants?.product_id;
      const sc = (pid && multiStoreCounts.get(pid)) || 1;
      const mapped = toOfferRow(raw, storeSlugById, sc, sc >= 2 ? 'priority_multistore' : 'stale_tail');
      if (mapped && !selectedById.has(mapped.id)) selectedById.set(mapped.id, mapped);
    }
  }

  return Array.from(selectedById.values());
}

export async function runCiRefresh(): Promise<void> {
  const batchLimit = Math.max(
    parseInt(process.env.REFRESH_BATCH_LIMIT || String(DEFAULT_BATCH_LIMIT), 10) || DEFAULT_BATCH_LIMIT,
    1
  );

  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !supabaseKey) {
    console.warn('[CI Refresh] Missing Supabase credentials; skipping cleanly.');
    return;
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  console.log(
    `=== PakPrice CI Active Offer Refresh (limit=${batchLimit}, perStoreConcurrency=${PER_STORE_CONCURRENCY}, allowCreate=false) ===`
  );

  const { data: stores, error: storeErr } = await supabase
    .from('stores')
    .select('id, slug, is_active')
    .in('slug', [...CORE_STORES])
    .eq('is_active', true);

  if (storeErr || !stores || stores.length === 0) {
    console.warn(`[CI Refresh] Failed loading active stores: ${storeErr?.message || 'none'}`);
    return;
  }

  const storeSlugById = new Map<string, string>(stores.map((s) => [s.id, s.slug]));
  const storeIds = stores.map((s) => s.id);

  const queue = await buildPriorityAndTailQueue(supabase, storeIds, storeSlugById, batchLimit);
  if (queue.length === 0) {
    console.log('[CI Refresh] No refresh candidates available.');
    return;
  }

  const priorityCount = queue.filter((r) => r.queue_tier === 'priority_multistore').length;
  const highValueCount = queue.filter((r) => r.queue_tier === 'stale_high_value').length;
  const tailCount = queue.length - priorityCount - highValueCount;

  // Check DB storage up front before inserting change-only price_history rows
  let allowHistoryInserts = true;
  try {
    const preStorage = await measureDbStorage(supabase);
    if (preStorage.databaseMb >= BULK_HISTORY_STORAGE_ABORT_MB) {
      allowHistoryInserts = false;
      console.warn(
        `[CI Refresh] Aborting price_history inserts: DB footprint ${preStorage.databaseMb} MB >= ${BULK_HISTORY_STORAGE_ABORT_MB} MB`
      );
    }
  } catch (err: any) {
    console.warn(`[CI Refresh] Storage check warning: ${err?.message || err}`);
  }

  const summary = {
    batchSelected: queue.length,
    priorityMultiStoreSelected: priorityCount,
    staleHighValueSelected: highValueCount,
    staleTailSelected: tailCount,
    refreshed: 0,
    telemartBulkMatched: 0,
    alFatahBulkMatched: 0,
    naheedBulkMatched: 0,
    productImagesUpdated: 0,
    priceChanged: 0,
    historyInserted: 0,
    historySkippedUnchanged: 0,
    historyAbortedStorage: !allowHistoryInserts,
    rejected: 0,
    failed: 0,
    discontinuedPurged: 0,
    alertsDispatched: 0,
  };

  const priceOyeScraper = new PriceOyeScraper();
  const telemartScraper = new TelemartScraper();
  const shophiveScraper = new ShophiveScraper();
  const naheedScraper = new NaheedScraper();
  const alFatahScraper = new AlFatahScraper();
  const priceRepo = new PriceRepository();
  const dispatcher = new AlertNotificationDispatcher();

  // Pre-fetch Shopify, WooCommerce Store API, and Typesense matches for queued rows
  const telemartHandles = new Set<string>();
  const alFatahSlugs = new Set<string>();
  const naheedUrlKeys = new Set<string>();
  for (const row of queue) {
    if (row.store_slug === 'telemart') {
      const { handle } = extractTelemartHandleAndVariant(row.product_url);
      if (handle) telemartHandles.add(handle);
    } else if (row.store_slug === 'al-fatah') {
      const slug = extractAlFatahSlug(row.product_url);
      if (slug) alFatahSlugs.add(slug);
    } else if (row.store_slug === 'naheed') {
      const uk = extractNaheedUrlKey(row.product_url);
      if (uk) naheedUrlKeys.add(uk);
    }
  }

  const [telemartBulkMap, alFatahBulkMap, naheedBulkMap] = await Promise.all([
    telemartHandles.size > 0 ? fetchTelemartBulkMatches(telemartHandles) : Promise.resolve(new Map()),
    alFatahSlugs.size > 0 ? fetchAlFatahBulkMatches(alFatahSlugs) : Promise.resolve(new Map()),
    naheedUrlKeys.size > 0 ? fetchNaheedBulkMatches(naheedUrlKeys, naheedScraper) : Promise.resolve(new Map()),
  ]);

  const processRow = async (row: StaleOfferRow) => {
    const expectedDomain = STORE_BASE_DOMAINS[row.store_slug];
    if (!expectedDomain || !isValidStoreDomain(row.product_url, expectedDomain)) {
      summary.rejected++;
      return;
    }

    try {
      let scraped: any = null;
      let finalUrl = row.product_url;
      let shopifyImgUrl: string | null = null;

      if (row.store_slug === 'telemart') {
        const { handle, variantId } = extractTelemartHandleAndVariant(row.product_url);
        const match = handle ? telemartBulkMap.get(handle) : null;
        if (match) {
          let targetRaw = match.raw;
          if (variantId && Array.isArray(match.raw?.variants)) {
            const matchedVariant = match.raw.variants.find((v: any) => String(v.id) === String(variantId));
            if (matchedVariant) {
              targetRaw = { ...match.raw, id: matchedVariant.id, variants: [matchedVariant] };
              scraped = telemartScraper.extractFromShopifyProduct(targetRaw, match.activeOrigin);
            }
          } else {
            scraped = telemartScraper.extractFromShopifyProduct(targetRaw, match.activeOrigin);
          }
          if (scraped) {
            finalUrl = variantId
              ? `${match.activeOrigin}/products/${match.raw.handle}?variant=${variantId}`
              : `${match.activeOrigin}/products/${match.raw.handle}`;
            scraped.sourceUrl = finalUrl;
            summary.telemartBulkMatched++;
          }
        }
      } else if (row.store_slug === 'al-fatah') {
        const slug = extractAlFatahSlug(row.product_url);
        const matchObj = slug ? alFatahBulkMap.get(slug) : null;
        if (matchObj) {
          if (matchObj.kind === 'shopify') {
            scraped = telemartScraper.extractFromShopifyProduct(matchObj.raw, 'https://alfatah.com.pk');
            if (scraped) {
              scraped.storeSlug = 'al-fatah';
              finalUrl = scraped.sourceUrl || row.product_url;
              shopifyImgUrl = extractShopifyPrimaryImageUrl(matchObj.raw) || scraped.imageUrl || null;
              summary.alFatahBulkMatched++;
            }
          } else {
            scraped = alFatahScraper.extractProductFromJson(matchObj, 'home-appliances');
            if (scraped) {
              finalUrl = scraped.sourceUrl || row.product_url;
              summary.alFatahBulkMatched++;
            }
          }
        }
      } else if (row.store_slug === 'naheed') {
        const uk = extractNaheedUrlKey(row.product_url);
        const doc = uk ? naheedBulkMap.get(uk) : null;
        if (doc) {
          scraped = naheedScraper.extractProductFromTypesenseDoc(doc);
          if (scraped) {
            finalUrl = scraped.sourceUrl || row.product_url;
            summary.naheedBulkMatched++;
          }
        }
      }

      if (!scraped) {
        await delay(row.store_slug === 'telemart' || row.store_slug === 'al-fatah' ? 1200 : 400 + Math.floor(Math.random() * 250));
        let res: any;
        try {
          res = await fetchWithBackoff<string>(row.product_url, {
            headers: { 'User-Agent': scraperConfig.userAgent, Accept: 'text/html,application/xhtml+xml' },
            timeout: 15000,
            maxRetries: 2,
          });
        } catch (fetchErr: any) {
          const httpStatus = fetchErr?.response?.status;
          if (httpStatus === 404 || httpStatus === 410) {
            const pRes = await purgeDiscontinuedOffer(supabase, {
              priceId: row.id,
              variantId: row.variant_id,
              productId: row.product_id,
              storeId: row.store_id,
              reason: 'http_404_410',
            });
            if (pRes.purged) summary.discontinuedPurged++;
            return;
          }
          throw fetchErr;
        }
        finalUrl = res.request?.res?.responseUrl || row.product_url;

        const preRedir = validateStoreRedirect({
          storeSlug: row.store_slug,
          originalUrl: row.product_url,
          finalUrl,
        });
        const isDeadLanding =
          !preRedir.isValid &&
          /(?:homepage|404|search|collections|collection|category|outside)/i.test(preRedir.reason || '');

        if (isDeadLanding || (typeof res.data === 'string' && isSoft404Html(res.data, finalUrl))) {
          const pRes = await purgeDiscontinuedOffer(supabase, {
            priceId: row.id,
            variantId: row.variant_id,
            productId: row.product_id,
            storeId: row.store_id,
            reason: 'http_404_410',
          });
          if (pRes.purged) summary.discontinuedPurged++;
          return;
        }

        if (typeof res.data !== 'string') {
          summary.failed++;
          return;
        }

        if (row.store_slug === 'priceoye') {
          const ext = priceOyeScraper.extractMatchingVariantFromHtml(res.data, finalUrl, {
            ramGb: row.ram_gb ?? null,
            storageGb: row.storage_gb ?? null,
            productUrl: row.product_url,
          });
          scraped = ext ? (priceOyeScraper as any).validateProduct(ext) : null;
          if (scraped && ext?.sourceUrl) {
            finalUrl = ext.sourceUrl;
          }
        } else if (row.store_slug === 'shophive') {
          const ext = shophiveScraper.extractProductFromHtml(res.data, finalUrl, 'electronics');
          scraped = ext ? (shophiveScraper as any).validateProduct(ext) : null;
        } else if (row.store_slug === 'naheed') {
          const ext = naheedScraper.extractProductFromHtml(res.data, finalUrl, 'electronics');
          scraped = ext ? (naheedScraper as any).validateProduct(ext) : null;
        } else if (row.store_slug === 'al-fatah') {
          const ext = alFatahScraper.extractProductFromHtml(res.data, finalUrl, 'home-appliances');
          scraped = ext ? (alFatahScraper as any).validateProduct(ext) : null;
        } else if (row.store_slug === 'telemart') {
          const ext = telemartScraper.extractFromHtml(res.data, finalUrl);
          scraped = ext ? (telemartScraper as any).validateProduct(ext) : null;
        }
      }

      if (scraped?.isDiscontinued) {
        const pRes = await purgeDiscontinuedOffer(supabase, {
          priceId: row.id,
          variantId: row.variant_id,
          productId: row.product_id,
          storeId: row.store_id,
          reason: 'discontinued',
        });
        if (pRes.purged) summary.discontinuedPurged++;
        return;
      }

      if (!scraped) {
        summary.failed++;
        return;
      }

      const redir = validateStoreRedirect({
        storeSlug: row.store_slug,
        originalUrl: row.product_url,
        finalUrl,
        scrapedIdentifier: scraped.sourceIdentifier,
      });
      if (!redir.isValid) {
        summary.rejected++;
        return;
      }

      const validation = validatePrice({
        price: scraped.price,
        originalPrice: scraped.originalPrice ?? null,
        discountPercent: scraped.discountPercent ?? null,
        shippingFee: scraped.shippingFee ?? 0,
        inStock: scraped.inStock,
        stockCount: scraped.stockCount ?? null,
        previousPrice: row.price,
        previousOriginalPrice: row.original_price,
      });

      if (validation.action === 'rejected') {
        summary.rejected++;
        return;
      }

      const nowIso = new Date().toISOString();
      const { error: updErr } = await supabase
        .from('prices')
        .update({
          price: validation.price,
          original_price: validation.originalPrice,
          discount_percent: validation.discountPercent,
          shipping_fee: validation.shippingFee ?? 0,
          in_stock: scraped.inStock,
          stock_count: validation.stockCount,
          product_url: scraped.sourceUrl || finalUrl,
          last_scraped_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', row.id);

      if (updErr) {
        summary.failed++;
        return;
      }

      summary.refreshed++;

      if (row.store_slug === 'al-fatah' && shopifyImgUrl) {
        const upgradedImg = resolveProductImageUpgrade(row.product_image_url, shopifyImgUrl);
        if (upgradedImg) {
          const { error: imgErr } = await supabase
            .from('products')
            .update({ image_url: upgradedImg, updated_at: nowIso })
            .eq('id', row.product_id);
          if (!imgErr) {
            row.product_image_url = upgradedImg;
            summary.productImagesUpdated++;
          }
        }
      }

      // Strict change-only price_history policy (> 0.01 PKR delta) + 440 MB guardrail
      const priceChanged = Math.abs(row.price - validation.price) > 0.01;
      if (priceChanged) {
        summary.priceChanged++;
        if (allowHistoryInserts) {
          await priceRepo.insertPriceHistory(
            row.variant_id,
            row.store_id,
            validation.price,
            validation.originalPrice,
            validation.shippingFee ?? 0,
            scraped.inStock
          );
          summary.historyInserted++;
        }
      } else {
        summary.historySkippedUnchanged++;
      }

      if (validation.price < row.price) {
        const claimed = await priceRepo.claimMatchingAlerts(row.variant_id, validation.price);
        if (claimed.length > 0) {
          const disp = await dispatcher.dispatchAlerts(
            claimed,
            validation.price,
            row.product_name,
            scraped.sourceUrl || finalUrl
          );
          summary.alertsDispatched += disp.dispatched;
        }
      }
    } catch (err: any) {
      summary.failed++;
      console.warn(`[CI Refresh] Failed item ${row.store_slug} ${row.product_url}: ${err.message}`);
    }
  };

  // Run polite concurrency (4 workers per store queue) so 200+ PDPs complete quickly without hammering any single store
  const rowsByStore = new Map<string, StaleOfferRow[]>();
  for (const row of queue) {
    const list = rowsByStore.get(row.store_slug);
    if (list) list.push(row);
    else rowsByStore.set(row.store_slug, [row]);
  }

  await Promise.all(
    Array.from(rowsByStore.values()).map(async (storeRows) => {
      let idx = 0;
      const workers = Array.from({ length: Math.min(PER_STORE_CONCURRENCY, storeRows.length) }, async () => {
        while (true) {
          const i = idx++;
          if (i >= storeRows.length) break;
          await processRow(storeRows[i]);
        }
      });
      await Promise.all(workers);
    })
  );

  console.log('[CI Refresh Summary]', JSON.stringify(summary));
  await finalizeBulkRun(supabase, 'CI Refresh');
}

if (require.main === module) {
  runCiRefresh()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[CI Refresh] Non-fatal error:', err?.message || err);
      process.exit(0);
    });
}
