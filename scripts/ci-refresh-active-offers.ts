/**
 * Increment 8A — Bounded Automated Price Refresh & Alert Dispatch Script for CI
 *
 * Queries up to REFRESH_BATCH_LIMIT (default 60) oldest prices rows across
 * fast HTTP/API-accessible operational stores (priceoye, telemart, shophive,
 * naheed, al-fatah, mega-pk), prioritizing multi-store products first.
 *
 * Safety invariants:
 *   - Strictly allowCreate = false (never creates products/variants/offers)
 *   - Zero duplicate (variant_id, store_id) rows (updates existing prices.id only)
 *   - PriceValidator enforced on every extracted price before any DB mutation
 *   - Polite per-store delays (1,500ms default, 4,000ms for Telemart)
 *   - Exits cleanly with 0 even if individual store URLs fail or time out
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import { createClient } from '@supabase/supabase-js';

// Load local env files when running outside GitHub Actions (no-op in CI)
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const OPERATIONAL_STORES = ['priceoye', 'telemart', 'shophive', 'naheed', 'al-fatah', 'mega-pk'] as const;
type OperationalStoreSlug = (typeof OPERATIONAL_STORES)[number];

const STORE_ALLOWED_DOMAINS: Record<OperationalStoreSlug, string> = {
  priceoye: 'priceoye.pk',
  telemart: 'telemart.pk',
  shophive: 'shophive.com',
  naheed: 'naheed.pk',
  'al-fatah': 'alfatah.com.pk',
  'mega-pk': 'mega.pk',
};

const USER_AGENT =
  process.env.SCRAPER_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 (compatible; PakPriceBot/1.0; +https://pakprice.pk)';

const STALE_PRIORITY_WINDOW_MS = 24 * 60 * 60 * 1000;
const HISTORY_SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface CandidateOffer {
  id: string;
  variant_id: string;
  store_id: string;
  store_slug: OperationalStoreSlug;
  price: number;
  original_price: number | null;
  shipping_fee: number;
  in_stock: boolean;
  product_url: string;
  last_scraped_at: string | null;
  product_id: string;
  product_name: string;
  product_slug: string;
  category_slug: string;
  is_multistore: boolean;
}

function isAllowedStoreHost(rawUrl: string, expectedDomain: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase().trim().replace(/\.+$/, '');
    return host === expectedDomain || host.endsWith(`.${expectedDomain}`);
  } catch {
    return false;
  }
}

function getBatchLimit(): number {
  const raw = parseInt(process.env.REFRESH_BATCH_LIMIT || '60', 10);
  if (!Number.isFinite(raw) || raw <= 0) return 60;
  return Math.min(raw, 500);
}

async function main(): Promise<void> {
  const startTime = Date.now();
  const batchLimit = getBatchLimit();

  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

  if (!supabaseUrl || !supabaseServiceKey) {
    console.error('[CI-REFRESH] ERROR: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.');
    process.exit(1);
  }

  // Dynamic imports after dotenv.config so PriceRepository/AlertNotificationDispatcher
  // see loaded environment variables when executed locally as well as in CI.
  const [
    { validatePrice },
    { PriceRepository },
    { alertNotificationDispatcher },
    { PriceOyeScraper },
    { TelemartScraper },
    { ShophiveScraper },
    { NaheedScraper },
    { AlFatahScraper },
    { MegaPkScraper },
  ] = await Promise.all([
    import('../apps/scraper/src/validation/PriceValidator'),
    import('../apps/scraper/src/repositories/PriceRepository'),
    import('../apps/scraper/src/services/AlertNotificationDispatcher'),
    import('../apps/scraper/src/scrapers/stores/PriceOyeScraper'),
    import('../apps/scraper/src/scrapers/stores/TelemartScraper'),
    import('../apps/scraper/src/scrapers/stores/ShophiveScraper'),
    import('../apps/scraper/src/scrapers/stores/NaheedScraper'),
    import('../apps/scraper/src/scrapers/stores/AlFatahScraper'),
    import('../apps/scraper/src/scrapers/stores/MegaPkScraper'),
  ]);

  const supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const priceRepo = new PriceRepository();

  const priceoyeScraper = new PriceOyeScraper();
  const telemartScraper = new TelemartScraper();
  const shophiveScraper = new ShophiveScraper();
  const naheedScraper = new NaheedScraper();
  const alFatahScraper = new AlFatahScraper();
  const megaScraper = new MegaPkScraper();

  console.log('=================================================================');
  console.log('  PAKPRICE CI ACTIVE OFFER REFRESH (INCREMENT 8A)');
  console.log('=================================================================');
  console.log(`Batch Limit        : ${batchLimit}`);
  console.log(`Operational Stores : ${OPERATIONAL_STORES.join(', ')}\n`);

  // 1. Load active stores mapping
  const { data: stores, error: storeErr } = await supabase
    .from('stores')
    .select('id, slug, name')
    .eq('is_active', true);

  if (storeErr || !stores) {
    console.error('[CI-REFRESH] Failed to load active stores:', storeErr?.message || 'unknown error');
    process.exit(0);
  }

  const operationalStoreSet = new Set<string>(OPERATIONAL_STORES);
  const storeIdToSlug = new Map<string, string>();
  for (const s of stores) {
    storeIdToSlug.set(s.id, s.slug);
  }

  // 2. Paginate prices across all active stores so we accurately identify multi-store products
  //    and respect ORDER BY last_scraped_at ASC NULLS FIRST globally.
  const allRows: any[] = [];
  const PAGE_SIZE = 1000;
  let offset = 0;

  while (true) {
    const { data: pageRows, error: pageErr } = await supabase
      .from('prices')
      .select(`
        id,
        variant_id,
        store_id,
        price,
        original_price,
        shipping_fee,
        in_stock,
        product_url,
        last_scraped_at,
        product_variants!inner (
          id,
          product_id,
          is_active,
          products!inner (
            id,
            name,
            slug,
            is_active,
            categories ( slug )
          )
        )
      `)
      .order('last_scraped_at', { ascending: true, nullsFirst: true })
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (pageErr) {
      console.error('[CI-REFRESH] Failed querying prices:', pageErr.message);
      process.exit(0);
    }

    if (!pageRows || pageRows.length === 0) break;
    allRows.push(...pageRows);
    if (pageRows.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  // Compute multi-store product set across all 11 active stores
  const productStoreMap = new Map<string, Set<string>>();
  for (const row of allRows) {
    const prodId = row.product_variants?.products?.id;
    if (!prodId) continue;
    if (!productStoreMap.has(prodId)) productStoreMap.set(prodId, new Set());
    productStoreMap.get(prodId)!.add(row.store_id);
  }

  const multiStoreProducts = new Set<string>();
  for (const [prodId, storeIds] of productStoreMap.entries()) {
    if (storeIds.size > 1) multiStoreProducts.add(prodId);
  }

  // 3. Build candidate list filtered to operational HTTP/API stores & valid PDP URLs
  const candidates: CandidateOffer[] = [];
  for (const row of allRows) {
    const slug = storeIdToSlug.get(row.store_id);
    if (!slug || !operationalStoreSet.has(slug)) continue;
    const storeSlug = slug as OperationalStoreSlug;

    const variant = row.product_variants;
    const product = variant?.products;
    if (!variant?.is_active || !product?.is_active) continue;
    if (!row.product_url || !isAllowedStoreHost(row.product_url, STORE_ALLOWED_DOMAINS[storeSlug])) {
      continue;
    }

    candidates.push({
      id: row.id,
      variant_id: row.variant_id,
      store_id: row.store_id,
      store_slug: storeSlug,
      price: Number(row.price),
      original_price: row.original_price !== null ? Number(row.original_price) : null,
      shipping_fee: row.shipping_fee !== null ? Number(row.shipping_fee) : 0,
      in_stock: Boolean(row.in_stock),
      product_url: row.product_url,
      last_scraped_at: row.last_scraped_at,
      product_id: product.id,
      product_name: product.name,
      product_slug: product.slug,
      category_slug: product.categories?.slug || 'electronics',
      is_multistore: multiStoreProducts.has(product.id),
    });
  }

  // 4. Prioritize stale (>=24h or null) multi-store offers first, then remaining oldest rows
  //    strictly preserving oldest last_scraped_at ASC NULLS FIRST within each tier.
  const nowMs = Date.now();
  const priorityScore = (offer: CandidateOffer): number => {
    const scrapedMs = offer.last_scraped_at ? new Date(offer.last_scraped_at).getTime() : 0;
    const isStale = !offer.last_scraped_at || nowMs - scrapedMs >= STALE_PRIORITY_WINDOW_MS;
    if (offer.is_multistore && isStale) return 0;
    if (isStale) return 1;
    if (offer.is_multistore) return 2;
    return 3;
  };

  candidates.sort((a, b) => {
    const tierDiff = priorityScore(a) - priorityScore(b);
    if (tierDiff !== 0) return tierDiff;
    const timeA = a.last_scraped_at ? new Date(a.last_scraped_at).getTime() : 0;
    const timeB = b.last_scraped_at ? new Date(b.last_scraped_at).getTime() : 0;
    return timeA - timeB;
  });

  const batch = candidates.slice(0, batchLimit);
  console.log(`Total Candidate Pool : ${candidates.length} offers (${multiStoreProducts.size} multi-store products)`);
  console.log(`Selected Batch       : ${batch.length} offers (${batch.filter((b) => b.is_multistore).length} multi-store)\n`);

  const summary = {
    processed: 0,
    refreshed: 0,
    unchanged: 0,
    priceChanged: 0,
    historyInserted: 0,
    outlierRejected: 0,
    alertsClaimed: 0,
    alertsDispatched: 0,
    alertsFailed: 0,
    failedOrSkipped: 0,
    byStore: {} as Record<string, { attempted: number; refreshed: number; failed: number }>,
  };

  for (const s of OPERATIONAL_STORES) {
    summary.byStore[s] = { attempted: 0, refreshed: 0, failed: 0 };
  }

  // 5. Politely fetch, extract, validate, update prices, insert deduplicated history, and dispatch alerts
  for (let i = 0; i < batch.length; i++) {
    const offer = batch[i];
    summary.processed++;
    summary.byStore[offer.store_slug].attempted++;

    const delayMs = offer.store_slug === 'telemart' ? 4000 : 1500;
    if (i > 0) {
      await sleep(delayMs);
    }

    const prefix = `[${String(i + 1).padStart(2, '0')}/${batch.length}] [${offer.store_slug}]`;

    try {
      let extracted: any = null;

      if (offer.store_slug === 'telemart') {
        const handleMatch = offer.product_url.match(/\/products\/([a-zA-Z0-9\-_%]+)/);
        const handle = handleMatch ? handleMatch[1] : null;

        if (handle) {
          try {
            const jsonRes = await axios.get(`https://www.telemart.pk/products/${handle}.json`, {
              headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
              timeout: 12000,
              maxRedirects: 5,
            });
            if (jsonRes.status === 200 && jsonRes.data?.product) {
              extracted = telemartScraper.extractFromShopifyProduct(jsonRes.data.product);
            }
          } catch {
            // Fall through to HTML PDP fetch below
          }
        }

        if (!extracted) {
          const htmlRes = await axios.get(offer.product_url, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
            timeout: 12000,
            maxRedirects: 5,
          });
          if (htmlRes.status === 200 && typeof htmlRes.data === 'string') {
            extracted = telemartScraper.extractFromHtml(htmlRes.data, offer.product_url);
          }
        }
      } else {
        const res = await axios.get(offer.product_url, {
          headers: {
            'User-Agent': USER_AGENT,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          timeout: 15000,
          maxRedirects: 5,
        });

        const html = res.data;
        if (!html || typeof html !== 'string') {
          console.warn(`${prefix} Empty/non-HTML response: ${offer.product_url}`);
          summary.failedOrSkipped++;
          summary.byStore[offer.store_slug].failed++;
          continue;
        }

        switch (offer.store_slug) {
          case 'priceoye':
            extracted = priceoyeScraper.extractProductFromHtml(html, offer.product_url);
            break;
          case 'shophive':
            extracted = shophiveScraper.extractProductFromHtml(html, offer.product_url, offer.category_slug);
            break;
          case 'naheed':
            extracted = naheedScraper.extractProductFromHtml(html, offer.product_url, offer.category_slug);
            break;
          case 'al-fatah':
            extracted = alFatahScraper.extractProductFromHtml(html, offer.product_url, offer.category_slug);
            break;
          case 'mega-pk':
            extracted = megaScraper.extractFromHtml(html, offer.product_url);
            break;
        }
      }

      if (!extracted || !extracted.price || !Number.isFinite(extracted.price) || extracted.price <= 0) {
        console.warn(`${prefix} No valid price extracted (${offer.product_name.slice(0, 40)})`);
        summary.failedOrSkipped++;
        summary.byStore[offer.store_slug].failed++;
        continue;
      }

      // Strict PriceValidator enforcement
      const validation = validatePrice({
        price: extracted.price,
        originalPrice: extracted.originalPrice ?? null,
        discountPercent: extracted.discountPercent ?? null,
        shippingFee: extracted.shippingFee ?? offer.shipping_fee ?? 0,
        inStock: extracted.inStock !== false,
        stockCount: extracted.stockCount ?? null,
        previousPrice: offer.price,
        previousOriginalPrice: offer.original_price,
      });

      if (validation.action === 'rejected') {
        console.warn(`${prefix} PriceValidator rejected (${validation.rejectReason}): ${offer.product_name.slice(0, 40)}`);
        summary.outlierRejected++;
        summary.failedOrSkipped++;
        summary.byStore[offer.store_slug].failed++;
        continue;
      }

      const newPrice = validation.price;
      const newOriginalPrice = validation.originalPrice;
      const newDiscountPercent = validation.discountPercent;
      const newShippingFee = validation.shippingFee ?? offer.shipping_fee ?? 0;
      const newInStock = extracted.inStock !== false;
      const nowIso = new Date().toISOString();

      // Update ONLY the existing prices row by ID (strictly allowCreate=false, 0 duplicate rows)
      const { error: updateErr } = await supabase
        .from('prices')
        .update({
          price: newPrice,
          original_price: newOriginalPrice,
          discount_percent: newDiscountPercent,
          in_stock: newInStock,
          last_scraped_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', offer.id);

      if (updateErr) {
        console.warn(`${prefix} DB update error: ${updateErr.message}`);
        summary.failedOrSkipped++;
        summary.byStore[offer.store_slug].failed++;
        continue;
      }

      summary.refreshed++;
      summary.byStore[offer.store_slug].refreshed++;

      const priceChanged = Math.abs(newPrice - offer.price) > 0.01;
      if (priceChanged) {
        summary.priceChanged++;
        console.log(`${prefix} Price updated: Rs. ${offer.price.toLocaleString()} -> Rs. ${newPrice.toLocaleString()} | ${offer.product_name.slice(0, 42)}`);
      } else {
        summary.unchanged++;
        console.log(`${prefix} Verified @ Rs. ${newPrice.toLocaleString()} | ${offer.product_name.slice(0, 42)}`);
      }

      // Deduplicated price_history insert
      const latestHistory = await priceRepo.getLatestHistoryEntry(offer.variant_id, offer.store_id);
      const shouldInsertHistory = (() => {
        if (!latestHistory) return true;
        if (Math.abs(Number(latestHistory.price) - newPrice) > 0.01) return true;
        const prevOrig = latestHistory.original_price === null ? null : Number(latestHistory.original_price);
        if (prevOrig !== newOriginalPrice) return true;
        if (Boolean(latestHistory.in_stock) !== newInStock) return true;
        const lastHistMs = new Date(latestHistory.scraped_at).getTime();
        if (isNaN(lastHistMs) || Date.now() - lastHistMs >= HISTORY_SNAPSHOT_INTERVAL_MS) return true;
        return false;
      })();

      if (shouldInsertHistory) {
        await priceRepo.insertPriceHistory(
          offer.variant_id,
          offer.store_id,
          newPrice,
          newOriginalPrice,
          newShippingFee,
          newInStock
        );
        summary.historyInserted++;
      }

      // Claim & dispatch alerts when in-stock price drop matches an active user alert
      if (newInStock && newPrice > 0 && newPrice < offer.price) {
        const claimedAlerts = await priceRepo.claimMatchingAlerts(offer.variant_id, newPrice);
        if (claimedAlerts.length > 0) {
          summary.alertsClaimed += claimedAlerts.length;
          const siteBase = (process.env.NEXT_PUBLIC_SITE_URL || 'https://pakprice-lime.vercel.app').replace(/\/+$/, '');
          const productLink = offer.product_slug ? `${siteBase}/products/${offer.product_slug}` : offer.product_url;
          const dispatchRes = await alertNotificationDispatcher.dispatchAlerts(
            claimedAlerts,
            newPrice,
            offer.product_name,
            productLink
          );
          summary.alertsDispatched += dispatchRes.dispatched;
          summary.alertsFailed += dispatchRes.failed;
        }
      }
    } catch (itemErr: any) {
      // Polite, resilient error isolation: never crash batch on individual timeout or 4xx/5xx
      console.warn(`${prefix} Skipped due to fetch/parse error (${itemErr?.message || 'unknown'}): ${offer.product_url}`);
      summary.failedOrSkipped++;
      summary.byStore[offer.store_slug].failed++;
    }
  }

  const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log('\n=================================================================');
  console.log('  CI REFRESH RUN SUMMARY');
  console.log('=================================================================');
  console.log(JSON.stringify({ ...summary, durationSeconds: Number(durationSec) }, null, 2));
  console.log('=================================================================\n');

  process.exit(0);
}

main().catch((err) => {
  console.error('[CI-REFRESH] Non-fatal top-level catch:', err?.message || err);
  process.exit(0);
});
