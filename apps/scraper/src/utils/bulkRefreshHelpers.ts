import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { resolveProductImageUpgrade, VALID_TV_SIZES } from '@pakprice/shared';
import { validatePrice } from '../validation/PriceValidator';
import { STORE_BASE_DOMAINS, isValidStoreDomain } from '../validation/DomainValidator';
import { validateStoreRedirect } from '../validation/RedirectValidator';
import { scraperConfig } from '../config/scraperConfig';
import { DbStorageStats, measureDbStorage } from '../scripts/crawl-checkpoint';

export const BULK_HISTORY_STORAGE_ABORT_MB = 440;
export const BULK_BROWSER_USER_AGENT = scraperConfig.userAgent;

export interface PreloadedPriceRow {
  id: string;
  variant_id: string;
  variant_name?: string | null;
  variant_model_number?: string | null;
  product_id?: string;
  product_name?: string | null;
  product_image_url?: string | null;
  store_id: string;
  store_slug: string;
  product_url: string;
  price: number;
  original_price: number | null;
  discount_percent: number | null;
  shipping_fee: number | null;
  in_stock: boolean;
  last_scraped_at: string | null;
}

export interface BulkRefreshCandidateUpdate {
  existing: PreloadedPriceRow;
  newPrice: number;
  newOriginalPrice: number | null;
  newDiscountPercent?: number | null;
  newInStock: boolean;
  verifiedUrl: string;
  scrapedIdentifier?: string | null;
  candidateProductImageUrl?: string | null;
  candidateTvSizeInches?: number | null;
}

export interface BulkRefreshStats {
  matchedRows: number;
  updatedPrices: number;
  productImagesUpdated: number;
  tvVariantSizesEnriched: number;
  priceChanged: number;
  historyInserted: number;
  historySkippedUnchanged: number;
  historyAbortedStorage: boolean;
  rejectedValidation: number;
  updateErrors: number;
}

/**
 * Create a standalone Supabase service-role client for CLI / CI sweep scripts.
 */
export function createBulkSupabaseClient(): SupabaseClient {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables.');
  }
  return createClient(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Normalize a store product URL into a canonical host-and-path lookup key.
 * Strips www., unifies telex.pk -> telemart.pk, lowercases host+path,
 * strips trailing slashes and fragments, and preserves Shopify ?variant=ID.
 */
export function normalizeCanonicalUrlKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    const canonicalHost = host === 'telex.pk' ? 'telemart.pk' : host;
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    const variant = parsed.searchParams.get('variant');
    if (variant) return `${canonicalHost}${pathname}?variant=${variant}`;
    const storage = parsed.searchParams.get('storage');
    if (storage) return `${canonicalHost}${pathname}?storage=${storage.toLowerCase()}`;
    return `${canonicalHost}${pathname}`;
  } catch {
    return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
  }
}

/** Extract Shopify handle + optional ?variant= ID from a Telemart URL. */
export function extractTelemartHandleAndVariant(productUrl: string): {
  handle: string | null;
  variantId: string | null;
} {
  try {
    const u = new URL(productUrl);
    const m = u.pathname.match(/\/products\/([^/?#]+)/i);
    let handle = m ? m[1] : null;
    if (handle) {
      try {
        handle = decodeURIComponent(handle);
      } catch {
        // Keep raw handle when malformed %-encoding appears
      }
      handle = handle.toLowerCase().trim();
    }
    const variantId = u.searchParams.get('variant');
    return { handle: handle || null, variantId };
  } catch {
    return { handle: null, variantId: null };
  }
}

/** Extract product slug/handle from an Al-Fatah URL (supports both Shopify /products/<handle> and Woo /product/<slug>). */
export function extractAlFatahSlug(productUrl: string): string | null {
  try {
    const u = new URL(productUrl);
    const parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
    const idx = parts.findIndex((p) => {
      const low = p.toLowerCase();
      return low === 'products' || low === 'product';
    });
    const rawSeg = idx >= 0 && parts[idx + 1] ? parts[idx + 1] : parts[parts.length - 1];
    if (!rawSeg) return null;
    try {
      return decodeURIComponent(rawSeg).toLowerCase().trim();
    } catch {
      return rawSeg.toLowerCase().trim();
    }
  } catch {
    return null;
  }
}

/** Extract Magento url_key from a Naheed URL. */
export function extractNaheedUrlKey(productUrl: string): string | null {
  try {
    const u = new URL(productUrl);
    const seg = u.pathname.replace(/^\/+|\/+$/g, '').split('/').pop();
    if (!seg) return null;
    try {
      return decodeURIComponent(seg).replace(/\.html?$/i, '').toLowerCase().trim();
    } catch {
      return seg.replace(/\.html?$/i, '').toLowerCase().trim();
    }
  } catch {
    return null;
  }
}

export interface PreloadedStoreIndex {
  storeIdBySlug: Map<string, string>;
  rowsById: Map<string, PreloadedPriceRow>;
  rowsByCanonicalUrl: Map<string, PreloadedPriceRow[]>;
  rowsByHandleOrSlug: Map<string, PreloadedPriceRow[]>;
  totalRowsLoaded: number;
}

function pushToIndex(map: Map<string, PreloadedPriceRow[]>, key: string, row: PreloadedPriceRow): void {
  if (!key) return;
  const arr = map.get(key);
  if (arr) {
    arr.push(row);
  } else {
    map.set(key, [row]);
  }
}

export interface PreloadStorePricesOptions {
  /** Fetch only id, variant_id, store_id, product_url (no product_variants/products join) for fast discovery indexing. */
  minimal?: boolean;
  /** Rows per keyset cursor page (default 1000). */
  pageSize?: number;
}

const PRELOAD_RETRY_BACKOFFS_MS = [500, 1500] as const;

function isTransientPreloadError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err).toLowerCase();
  if (code === '42501') return false; // permission denied
  if (
    code === '57014' || // query_canceled / statement_timeout
    code === '08000' ||
    code === '08003' ||
    code === '08006' ||
    code === '53300' ||
    code.startsWith('PGRST0') ||
    msg.includes('statement timeout') ||
    msg.includes('canceling statement') ||
    msg.includes('timeout') ||
    msg.includes('fetch failed') ||
    msg.includes('econnreset') ||
    msg.includes('socket hang up') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('429') ||
    msg.includes('too many requests')
  ) {
    return true;
  }
  return true; // Default retry on transient PostgREST errors for a fixed read-only query
}

/**
 * Paginate through `prices` using keyset (cursor) pagination ordered by `id` ASC
 * (eliminating slow deep-OFFSET scans on large stores like Naheed) with 3-attempt
 * retry (500ms / 1500ms backoff) per cursor page.
 */
export async function preloadStorePrices(
  supabase: SupabaseClient,
  storeSlugs: string[],
  options: PreloadStorePricesOptions = {}
): Promise<PreloadedStoreIndex> {
  const { data: stores, error: storeErr } = await supabase
    .from('stores')
    .select('id, slug, is_active')
    .in('slug', storeSlugs)
    .eq('is_active', true);

  if (storeErr || !stores || stores.length === 0) {
    throw new Error(`Failed loading active stores (${storeSlugs.join(', ')}): ${storeErr?.message || 'none found'}`);
  }

  const storeSlugById = new Map<string, string>(stores.map((s) => [s.id, s.slug]));
  const storeIdBySlug = new Map<string, string>(stores.map((s) => [s.slug, s.id]));
  const storeIds = stores.map((s) => s.id);

  const rowsById = new Map<string, PreloadedPriceRow>();
  const rowsByCanonicalUrl = new Map<string, PreloadedPriceRow[]>();
  const rowsByHandleOrSlug = new Map<string, PreloadedPriceRow[]>();

  const minimal = Boolean(options.minimal);
  const PAGE_SIZE = options.pageSize && options.pageSize > 0 ? options.pageSize : 1000;
  const selectCols = minimal
    ? 'id, variant_id, store_id, product_url'
    : 'id, variant_id, store_id, price, original_price, discount_percent, shipping_fee, in_stock, product_url, last_scraped_at, product_variants(product_id, name, model_number, products(id, name, image_url))';

  let totalRowsLoaded = 0;
  let lastId: string | null = null;
  let pageNum = 0;

  while (true) {
    let pageData: any[] = [];
    let lastError: any = null;
    let succeeded = false;

    for (let attempt = 0; attempt <= PRELOAD_RETRY_BACKOFFS_MS.length; attempt++) {
      try {
        let query = supabase
          .from('prices')
          .select(selectCols);

        if (storeIds.length === 1) {
          query = query.eq('store_id', storeIds[0]);
        } else {
          query = query.in('store_id', storeIds);
        }

        query = query
          .not('product_url', 'is', null)
          .order('id', { ascending: true })
          .limit(PAGE_SIZE);

        if (lastId !== null) {
          query = query.gt('id', lastId);
        }

        const { data, error } = await query;
        if (error) throw error;
        pageData = data || [];
        succeeded = true;
        break;
      } catch (err: any) {
        lastError = err;
        const canRetry = attempt < PRELOAD_RETRY_BACKOFFS_MS.length && isTransientPreloadError(err);
        if (!canRetry) break;
        const backoffMs = PRELOAD_RETRY_BACKOFFS_MS[attempt];
        console.warn(
          `[preloadStorePrices] Page ${pageNum + 1} (after id=${lastId ?? 'start'}, stores=[${storeSlugs.join(',')}]) failed (attempt ${attempt + 1}/${PRELOAD_RETRY_BACKOFFS_MS.length + 1}): ${err?.code || ''} ${err?.message || err} — retrying in ${backoffMs}ms`
        );
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }

    if (!succeeded) {
      throw new Error(
        `Failed preloading prices page ${pageNum + 1} (after id=${lastId ?? 'start'}): ${lastError?.message || lastError}`
      );
    }

    if (pageData.length === 0) break;
    pageNum++;
    const nextLastId = pageData[pageData.length - 1]?.id;
    if (!nextLastId || nextLastId === lastId) {
      throw new Error(`Cursor did not advance while preloading prices (lastId=${lastId})`);
    }
    lastId = String(nextLastId);

    for (const raw of pageData) {
      const storeSlug = storeSlugById.get(raw.store_id) || '';
      const productUrl = String(raw.product_url || '').trim();
      if (!storeSlug || !productUrl) continue;

      const pv = minimal
        ? undefined
        : Array.isArray(raw.product_variants)
          ? raw.product_variants[0]
          : raw.product_variants;
      const pr = minimal
        ? undefined
        : Array.isArray(pv?.products)
          ? pv.products[0]
          : pv?.products;
      const row: PreloadedPriceRow = {
        id: raw.id,
        variant_id: raw.variant_id,
        variant_name: minimal ? null : pv?.name ?? null,
        variant_model_number: minimal ? null : pv?.model_number ?? null,
        product_id: pv?.product_id || pr?.id || undefined,
        product_name: minimal ? null : pr?.name ?? null,
        product_image_url: pr?.image_url ?? null,
        store_id: raw.store_id,
        store_slug: storeSlug,
        product_url: productUrl,
        price: minimal ? 0 : Number(raw.price),
        original_price:
          !minimal && raw.original_price !== null && raw.original_price !== undefined
            ? Number(raw.original_price)
            : null,
        discount_percent:
          !minimal && raw.discount_percent !== null && raw.discount_percent !== undefined
            ? Number(raw.discount_percent)
            : null,
        shipping_fee:
          !minimal && raw.shipping_fee !== null && raw.shipping_fee !== undefined
            ? Number(raw.shipping_fee)
            : 0,
        in_stock: minimal ? false : Boolean(raw.in_stock),
        last_scraped_at: minimal ? null : raw.last_scraped_at || null,
      };

      rowsById.set(row.id, row);
      totalRowsLoaded++;

      const canonicalKey = normalizeCanonicalUrlKey(productUrl);
      pushToIndex(rowsByCanonicalUrl, `${storeSlug}:${canonicalKey}`, row);

      // Also index .html-agnostic variant so minor storefront suffix differences still resolve cleanly
      const noHtmlKey = canonicalKey.replace(/\.html(?=\?|$)/i, '');
      if (noHtmlKey !== canonicalKey) {
        pushToIndex(rowsByCanonicalUrl, `${storeSlug}:${noHtmlKey}`, row);
      }

      if (storeSlug === 'telemart') {
        const { handle } = extractTelemartHandleAndVariant(productUrl);
        if (handle) pushToIndex(rowsByHandleOrSlug, `telemart:${handle}`, row);
      } else if (storeSlug === 'al-fatah') {
        const slug = extractAlFatahSlug(productUrl);
        if (slug) {
          pushToIndex(rowsByHandleOrSlug, `al-fatah:${slug}`, row);
        }
      } else if (storeSlug === 'naheed') {
        const uk = extractNaheedUrlKey(productUrl);
        if (uk) pushToIndex(rowsByHandleOrSlug, `naheed:${uk}`, row);
      }
    }

    if (pageData.length < PAGE_SIZE) break;
  }

  return {
    storeIdBySlug,
    rowsById,
    rowsByCanonicalUrl,
    rowsByHandleOrSlug,
    totalRowsLoaded,
  };
}

/**
 * Validate candidate updates via PriceValidator + DomainValidator + RedirectValidator,
 * batch-update `prices` in chunks of 300, check `get_db_storage_stats()` (< 440 MB guardrail),
 * and insert change-only `price_history` rows ONLY where price delta > 0.01 PKR.
 */
export async function flushBulkUpdates(
  supabase: SupabaseClient,
  candidates: BulkRefreshCandidateUpdate[],
  logPrefix: string,
  chunkSize = 300
): Promise<BulkRefreshStats> {
  const stats: BulkRefreshStats = {
    matchedRows: candidates.length,
    updatedPrices: 0,
    productImagesUpdated: 0,
    tvVariantSizesEnriched: 0,
    priceChanged: 0,
    historyInserted: 0,
    historySkippedUnchanged: 0,
    historyAbortedStorage: false,
    rejectedValidation: 0,
    updateErrors: 0,
  };

  if (candidates.length === 0) return stats;

  // Deduplicate by price row id (keep latest observed candidate for that row)
  const dedupById = new Map<string, BulkRefreshCandidateUpdate>();
  for (const cand of candidates) {
    dedupById.set(cand.existing.id, cand);
  }
  const uniqueCandidates = Array.from(dedupById.values());
  stats.matchedRows = uniqueCandidates.length;

  const nowIso = new Date().toISOString();
  const validPriceRows: any[] = [];
  const imageUpdatesByProductId = new Map<string, string>();
  const tvSizeUpdatesByVariantId = new Map<string, number>();
  const changedHistoryRows: Array<{
    variant_id: string;
    store_id: string;
    price: number;
    original_price: number | null;
    shipping_fee: number;
    in_stock: boolean;
    scraped_at: string;
  }> = [];

  for (const cand of uniqueCandidates) {
    const { existing } = cand;
    const expectedDomain = STORE_BASE_DOMAINS[existing.store_slug];
    if (!expectedDomain || !isValidStoreDomain(cand.verifiedUrl, expectedDomain)) {
      stats.rejectedValidation++;
      continue;
    }

    const redir = validateStoreRedirect({
      storeSlug: existing.store_slug,
      originalUrl: existing.product_url,
      finalUrl: cand.verifiedUrl,
      scrapedIdentifier: cand.scrapedIdentifier ?? null,
    });
    if (!redir.isValid) {
      stats.rejectedValidation++;
      continue;
    }

    const validation = validatePrice({
      price: cand.newPrice,
      originalPrice: cand.newOriginalPrice,
      discountPercent: cand.newDiscountPercent ?? null,
      shippingFee: existing.shipping_fee ?? 0,
      inStock: cand.newInStock,
      stockCount: null,
      previousPrice: existing.price > 0 ? existing.price : null,
      previousOriginalPrice: existing.original_price,
    });

    if (validation.action === 'rejected') {
      stats.rejectedValidation++;
      continue;
    }

    const finalOrigPrice = validation.originalPrice;
    const finalDiscount =
      validation.discountPercent !== null
        ? validation.discountPercent
        : finalOrigPrice && finalOrigPrice > validation.price
          ? Math.round(((finalOrigPrice - validation.price) / finalOrigPrice) * 100)
          : null;

    validPriceRows.push({
      id: existing.id,
      variant_id: existing.variant_id,
      store_id: existing.store_id,
      price: validation.price,
      original_price: finalOrigPrice,
      discount_percent: finalDiscount,
      shipping_fee: existing.shipping_fee ?? 0,
      in_stock: cand.newInStock,
      product_url: cand.verifiedUrl || existing.product_url,
      last_scraped_at: nowIso,
      updated_at: nowIso,
    });

    const priceDelta = Math.abs(validation.price - existing.price);
    if (priceDelta > 0.01) {
      stats.priceChanged++;
      changedHistoryRows.push({
        variant_id: existing.variant_id,
        store_id: existing.store_id,
        price: validation.price,
        original_price: finalOrigPrice,
        shipping_fee: existing.shipping_fee ?? 0,
        in_stock: cand.newInStock,
        scraped_at: nowIso,
      });
    } else {
      stats.historySkippedUnchanged++;
    }

    if (existing.product_id && cand.candidateProductImageUrl && !imageUpdatesByProductId.has(existing.product_id)) {
      const upgradedImg = resolveProductImageUpgrade(existing.product_image_url, cand.candidateProductImageUrl);
      if (upgradedImg) {
        imageUpdatesByProductId.set(existing.product_id, upgradedImg);
      }
    }

    // Zero-extra-request TV variant screen-size enrichment (only when currently Default/Standard/empty)
    if (
      cand.candidateTvSizeInches &&
      VALID_TV_SIZES.has(cand.candidateTvSizeInches) &&
      !tvSizeUpdatesByVariantId.has(existing.variant_id) &&
      (!existing.variant_name || /^(?:default|standard|null|unspecified)$/i.test(existing.variant_name.trim()))
    ) {
      tvSizeUpdatesByVariantId.set(existing.variant_id, cand.candidateTvSizeInches);
    }
  }

  // Batch update `prices`
  for (let i = 0; i < validPriceRows.length; i += chunkSize) {
    const chunk = validPriceRows.slice(i, i + chunkSize);
    const { error } = await supabase.from('prices').upsert(chunk, { onConflict: 'id' });
    if (error) {
      console.warn(`[${logPrefix}] Price batch upsert error (${chunk.length} rows): ${error.message}`);
      stats.updateErrors += chunk.length;
    } else {
      stats.updatedPrices += chunk.length;
    }
  }

  // Repair missing or legacy `/wp-content/uploads/` product images with verified Shopify CDN images
  if (imageUpdatesByProductId.size > 0) {
    const imageEntries = Array.from(imageUpdatesByProductId.entries());
    const IMG_CONCURRENCY = 15;
    for (let i = 0; i < imageEntries.length; i += IMG_CONCURRENCY) {
      const wave = imageEntries.slice(i, i + IMG_CONCURRENCY);
      const resList = await Promise.all(
        wave.map(([productId, imageUrl]) =>
          supabase
            .from('products')
            .update({ image_url: imageUrl, updated_at: nowIso })
            .eq('id', productId)
        )
      );
      for (const r of resList) {
        if (!r.error) stats.productImagesUpdated++;
      }
    }
  }

  // Enrich previously sizeless TV product_variants from live Shopify variant options (never overwrites sized pills)
  if (tvSizeUpdatesByVariantId.size > 0) {
    const entries = Array.from(tvSizeUpdatesByVariantId.entries());
    const TV_CONCURRENCY = 10;
    for (let i = 0; i < entries.length; i += TV_CONCURRENCY) {
      const wave = entries.slice(i, i + TV_CONCURRENCY);
      const resList = await Promise.all(
        wave.map(([variantId, sizeInches]) =>
          supabase
            .from('product_variants')
            .update({
              name: `${sizeInches}"`,
              normalized_name: `${sizeInches}-inch`,
              updated_at: nowIso,
            })
            .eq('id', variantId)
        )
      );
      for (const r of resList) {
        if (!r.error) stats.tvVariantSizesEnriched++;
        else console.warn(`[${logPrefix}] TV variant size update error: ${r.error.message}`);
      }
    }
    console.log(`[${logPrefix}] Enriched ${stats.tvVariantSizesEnriched} sizeless TV variant(s) with authoritative Shopify screen sizes.`);
  }

  // Change-only `price_history` inserts with Supabase Free Tier 440 MB guardrail
  if (changedHistoryRows.length > 0) {
    try {
      const storage = await measureDbStorage(supabase);
      if (storage.databaseMb >= BULK_HISTORY_STORAGE_ABORT_MB) {
        stats.historyAbortedStorage = true;
        console.warn(
          `[${logPrefix}] ABORTING ${changedHistoryRows.length} price_history inserts: DB size ${storage.databaseMb} MB >= ${BULK_HISTORY_STORAGE_ABORT_MB} MB limit`
        );
        return stats;
      }
    } catch (err: any) {
      console.warn(`[${logPrefix}] Pre-history storage check warning: ${err?.message || err}`);
    }

    for (let i = 0; i < changedHistoryRows.length; i += chunkSize) {
      const chunk = changedHistoryRows.slice(i, i + chunkSize);
      const { error } = await supabase.from('price_history').insert(chunk);
      if (error) {
        console.warn(`[${logPrefix}] price_history batch insert error (${chunk.length} rows): ${error.message}`);
      } else {
        stats.historyInserted += chunk.length;
      }
    }
  }

  return stats;
}

/**
 * Refresh materialized summary RPC once and log final `get_db_storage_stats()` footprint.
 */
export async function finalizeBulkRun(
  supabase: SupabaseClient,
  logPrefix: string
): Promise<DbStorageStats | null> {
  try {
    const { error: refreshErr } = await supabase.rpc('refresh_product_search_summary');
    if (refreshErr) {
      const msg = String(refreshErr.message || '');
      if (refreshErr.code === 'PGRST202' || msg.includes('Could not find the function')) {
        console.log(`[${logPrefix}] refresh_product_search_summary RPC not deployed (skipping).`);
      } else {
        console.warn(`[${logPrefix}] refresh_product_search_summary warning: ${msg}`);
      }
    } else {
      console.log(`[${logPrefix}] Refreshed product_search_summary materialized view.`);
    }
  } catch (err: any) {
    console.warn(`[${logPrefix}] refresh_product_search_summary non-fatal error: ${err?.message || err}`);
  }

  try {
    const storage = await measureDbStorage(supabase);
    console.log(
      `[${logPrefix}] DB Storage (${storage.source}): ${storage.databaseMb} MB / ${storage.quotaMb} MB (${storage.pctOfQuota}%) | ` +
        `prices=${storage.tableCounts.prices}, price_history=${storage.tableCounts.price_history}`
    );
    return storage;
  } catch (err: any) {
    console.warn(`[${logPrefix}] get_db_storage_stats non-fatal warning: ${err?.message || err}`);
    return null;
  }
}

/** Parse optional CLI flags like --stores=a,b and --max-pages=2 */
export function parseCliArgs(argv: string[]): {
  stores: string[] | null;
  maxPages: number | null;
  maxCategories: number | null;
} {
  let stores: string[] | null = null;
  let maxPages: number | null = null;
  let maxCategories: number | null = null;

  for (const arg of argv) {
    if (arg.startsWith('--stores=')) {
      const list = arg
        .slice('--stores='.length)
        .split(/[\s,]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (list.length > 0) stores = [...(stores || []), ...list];
    } else if (arg.startsWith('--max-pages=')) {
      const n = parseInt(arg.slice('--max-pages='.length), 10);
      if (Number.isFinite(n) && n > 0) maxPages = n;
    } else if (arg.startsWith('--max-categories=')) {
      const n = parseInt(arg.slice('--max-categories='.length), 10);
      if (Number.isFinite(n) && n > 0) maxCategories = n;
    }
  }

  return { stores, maxPages, maxCategories };
}
