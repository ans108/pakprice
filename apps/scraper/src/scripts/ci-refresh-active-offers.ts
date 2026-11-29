/**
 * Increment 8C — Phase 3: Production-Safe Bounded CI Active Offer Refresh & Bulk Telemart Refresh
 *
 * Designed for GitHub Actions cron (0 star/8 * * *).
 * - Strictly allowCreate = false (zero new products/variants created)
 * - Enforces PriceValidator, DomainValidator (including telex.pk alias) & RedirectValidator
 * - Change-only price_history inserts (zero bloat when prices are unchanged)
 * - Bulk-API optimization for Telemart stale offers using paginated Shopify /products.json?limit=250
 * - Exits cleanly with code 0 even if individual store requests time out
 */

import dotenv from 'dotenv';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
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
import { fetchWithBackoff } from './crawl-checkpoint';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const CORE_STORES = ['priceoye', 'telemart', 'shophive', 'naheed', 'al-fatah'] as const;

interface StaleOfferRow {
  id: string;
  variant_id: string;
  store_id: string;
  store_slug: string;
  product_id: string;
  product_name: string;
  product_url: string;
  price: number;
  original_price: number | null;
  shipping_fee: number | null;
  last_scraped_at: string | null;
  store_count: number;
}

function extractTelemartHandleAndVariant(productUrl: string): { handle: string | null; variantId: string | null } {
  try {
    const u = new URL(productUrl);
    const m = u.pathname.match(/\/products\/([^/?#]+)/i);
    const handle = m ? decodeURIComponent(m[1]).toLowerCase() : null;
    const variantId = u.searchParams.get('variant');
    return { handle, variantId };
  } catch {
    return { handle: null, variantId: null };
  }
}

async function fetchTelemartBulkMatches(
  targetHandles: Set<string>,
  scraper: TelemartScraper
): Promise<Map<string, { raw: any; activeOrigin: string }>> {
  const found = new Map<string, { raw: any; activeOrigin: string }>();
  if (targetHandles.size === 0) return found;

  let page = 1;
  while (found.size < targetHandles.size) {
    const apiUrl = `https://www.telemart.pk/products.json?limit=250&page=${page}`;
    try {
      const res = await fetchWithBackoff<{ products?: any[] }>(apiUrl, {
        headers: { 'User-Agent': scraperConfig.userAgent, Accept: 'application/json' },
        timeout: 15000,
        maxRetries: 3,
      });
      const finalUrl: string = res.request?.res?.responseUrl || apiUrl;
      let activeOrigin = 'https://www.telemart.pk';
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
      await delay(2000);
    } catch (err: any) {
      console.warn(`[CI Refresh] Telemart bulk page ${page} aborted cleanly: ${err.message}`);
      break;
    }
  }

  // Polite single-handle JSON fallback only if a tiny remainder wasn't found in bulk pages
  const missing = [...targetHandles].filter((h) => !found.has(h)).slice(0, 5);
  for (const h of missing) {
    try {
      const url = `https://www.telemart.pk/products/${encodeURIComponent(h)}.json`;
      const res = await fetchWithBackoff<{ product?: any }>(url, {
        headers: { 'User-Agent': scraperConfig.userAgent, Accept: 'application/json' },
        timeout: 12000,
        maxRetries: 2,
      });
      if (res.data?.product) {
        const finalUrl: string = res.request?.res?.responseUrl || url;
        let activeOrigin = 'https://www.telemart.pk';
        try {
          activeOrigin = new URL(finalUrl).origin;
        } catch {}
        found.set(h, { raw: res.data.product, activeOrigin });
      }
      await delay(1500);
    } catch {
      // Non-fatal
    }
  }

  void scraper;
  return found;
}

export async function runCiRefresh(): Promise<void> {
  const batchLimit = Math.max(parseInt(process.env.REFRESH_BATCH_LIMIT || '60', 10) || 60, 1);

  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !supabaseKey) {
    console.warn('[CI Refresh] Missing Supabase credentials; skipping cleanly.');
    return;
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  console.log(`=== PakPrice CI Active Offer Refresh (limit=${batchLimit}, allowCreate=false) ===`);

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

  // Query oldest offers across operational stores
  const poolLimit = Math.min(Math.max(batchLimit * 4, 240), 1000);
  const { data: rawRows, error: rowsErr } = await supabase
    .from('prices')
    .select(`
      id,
      variant_id,
      store_id,
      product_url,
      price,
      original_price,
      shipping_fee,
      last_scraped_at,
      product_variants!inner (
        id,
        product_id,
        products!inner (
          id,
          name
        )
      )
    `)
    .in('store_id', storeIds)
    .not('product_url', 'is', null)
    .order('last_scraped_at', { ascending: true, nullsFirst: true })
    .limit(poolLimit);

  if (rowsErr || !rawRows || rawRows.length === 0) {
    console.log(`[CI Refresh] No refresh candidates available (${rowsErr?.message || 'empty'}).`);
    return;
  }

  // Count distinct stores per variant to prioritize multi-store products first
  const candidateVariantIds = [...new Set(rawRows.map((r: any) => r.variant_id))];
  const { data: storePairs } = await supabase
    .from('prices')
    .select('variant_id, store_id')
    .in('variant_id', candidateVariantIds.slice(0, 500));

  const storeSetByVariant = new Map<string, Set<string>>();
  for (const sp of storePairs || []) {
    if (!storeSetByVariant.has(sp.variant_id)) storeSetByVariant.set(sp.variant_id, new Set());
    storeSetByVariant.get(sp.variant_id)!.add(sp.store_id);
  }

  const queue: StaleOfferRow[] = (rawRows as any[])
    .map((r) => {
      const slug = storeSlugById.get(r.store_id) || '';
      const prod = r.product_variants?.products;
      return {
        id: r.id,
        variant_id: r.variant_id,
        store_id: r.store_id,
        store_slug: slug,
        product_id: prod?.id || '',
        product_name: prod?.name || 'Product',
        product_url: r.product_url,
        price: Number(r.price),
        original_price: r.original_price !== null ? Number(r.original_price) : null,
        shipping_fee: r.shipping_fee !== null ? Number(r.shipping_fee) : 0,
        last_scraped_at: r.last_scraped_at,
        store_count: storeSetByVariant.get(r.variant_id)?.size || 1,
      };
    })
    .filter((r) => Boolean(r.store_slug && r.product_url))
    .sort((a, b) => {
      if (b.store_count !== a.store_count) return b.store_count - a.store_count;
      const tA = a.last_scraped_at ? new Date(a.last_scraped_at).getTime() : 0;
      const tB = b.last_scraped_at ? new Date(b.last_scraped_at).getTime() : 0;
      return tA - tB;
    })
    .slice(0, batchLimit);

  const summary = {
    batchSelected: queue.length,
    refreshed: 0,
    telemartBulkMatched: 0,
    priceChanged: 0,
    historyInserted: 0,
    historySkippedUnchanged: 0,
    rejected: 0,
    failed: 0,
    alertsDispatched: 0,
  };

  const priceOyeScraper = new PriceOyeScraper();
  const telemartScraper = new TelemartScraper();
  const shophiveScraper = new ShophiveScraper();
  const naheedScraper = new NaheedScraper();
  const alFatahScraper = new AlFatahScraper();
  const priceRepo = new PriceRepository();
  const dispatcher = new AlertNotificationDispatcher();

  // Bulk-fetch Shopify catalog once for all queued stale Telemart handles
  const telemartHandles = new Set<string>();
  for (const row of queue) {
    if (row.store_slug === 'telemart') {
      const { handle } = extractTelemartHandleAndVariant(row.product_url);
      if (handle) telemartHandles.add(handle);
    }
  }
  const telemartBulkMap =
    telemartHandles.size > 0
      ? await fetchTelemartBulkMatches(telemartHandles, telemartScraper)
      : new Map<string, { raw: any; activeOrigin: string }>();

  for (const row of queue) {
    const expectedDomain = STORE_BASE_DOMAINS[row.store_slug];
    if (!expectedDomain || !isValidStoreDomain(row.product_url, expectedDomain)) {
      summary.rejected++;
      continue;
    }

    try {
      let scraped: any = null;
      let finalUrl = row.product_url;

      if (row.store_slug === 'telemart') {
        const { handle, variantId } = extractTelemartHandleAndVariant(row.product_url);
        const match = handle ? telemartBulkMap.get(handle) : null;
        if (!match) {
          summary.failed++;
          continue;
        }
        let targetRaw = match.raw;
        if (variantId && Array.isArray(match.raw?.variants)) {
          const matchedVariant = match.raw.variants.find((v: any) => String(v.id) === String(variantId));
          if (matchedVariant) {
            targetRaw = { ...match.raw, id: matchedVariant.id, variants: [matchedVariant] };
          }
        }
        scraped = telemartScraper.extractFromShopifyProduct(targetRaw, match.activeOrigin);
        finalUrl = variantId
          ? `${match.activeOrigin}/products/${match.raw.handle}?variant=${variantId}`
          : `${match.activeOrigin}/products/${match.raw.handle}`;
        if (scraped) {
          scraped.sourceUrl = finalUrl;
          summary.telemartBulkMatched++;
        }
      } else {
        await delay(1500);
        const res = await fetchWithBackoff<string>(row.product_url, {
          headers: { 'User-Agent': scraperConfig.userAgent, Accept: 'text/html,application/xhtml+xml' },
          timeout: 15000,
          maxRetries: 2,
        });
        finalUrl = res.request?.res?.responseUrl || row.product_url;
        if (typeof res.data !== 'string') {
          summary.failed++;
          continue;
        }

        if (row.store_slug === 'priceoye') {
          const ext = priceOyeScraper.extractProductFromHtml(res.data, finalUrl);
          scraped = ext ? (priceOyeScraper as any).validateProduct(ext) : null;
        } else if (row.store_slug === 'shophive') {
          const ext = shophiveScraper.extractProductFromHtml(res.data, finalUrl, 'electronics');
          scraped = ext ? (shophiveScraper as any).validateProduct(ext) : null;
        } else if (row.store_slug === 'naheed') {
          const ext = naheedScraper.extractProductFromHtml(res.data, finalUrl, 'electronics');
          scraped = ext ? (naheedScraper as any).validateProduct(ext) : null;
        } else if (row.store_slug === 'al-fatah') {
          const ext = alFatahScraper.extractProductFromHtml(res.data, finalUrl, 'home-appliances');
          scraped = ext ? (alFatahScraper as any).validateProduct(ext) : null;
        }
      }

      if (!scraped) {
        summary.failed++;
        continue;
      }

      const redir = validateStoreRedirect({
        storeSlug: row.store_slug,
        originalUrl: row.product_url,
        finalUrl,
        scrapedIdentifier: scraped.sourceIdentifier,
      });
      if (!redir.isValid) {
        summary.rejected++;
        continue;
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
        continue;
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
        continue;
      }

      summary.refreshed++;

      // Strict change-only price_history policy
      const latestHistory = await priceRepo.getLatestHistoryEntry(row.variant_id, row.store_id);
      const priceChanged = !latestHistory || Math.abs(Number(latestHistory.price) - validation.price) > 0.01;
      if (priceChanged) {
        summary.priceChanged++;
        await priceRepo.insertPriceHistory(
          row.variant_id,
          row.store_id,
          validation.price,
          validation.originalPrice,
          validation.shippingFee ?? 0,
          scraped.inStock
        );
        summary.historyInserted++;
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
  }

  console.log('[CI Refresh Summary]', JSON.stringify(summary));

  try {
    const { error: refreshErr } = await supabase.rpc('refresh_product_search_summary');
    if (refreshErr) {
      const msg = String(refreshErr.message || '');
      if (refreshErr.code === 'PGRST202' || msg.includes('Could not find the function')) {
        console.log('[CI Refresh] refresh_product_search_summary RPC not yet deployed (skipping).');
      } else {
        console.warn('[CI Refresh] refresh_product_search_summary warning:', msg);
      }
    } else {
      console.log('[CI Refresh] Refreshed product_search_summary materialized view.');
    }
  } catch (err: any) {
    console.warn('[CI Refresh] refresh_product_search_summary non-fatal error:', err?.message || err);
  }
}

if (require.main === module) {
  runCiRefresh()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[CI Refresh] Non-fatal error:', err?.message || err);
      process.exit(0);
    });
}
