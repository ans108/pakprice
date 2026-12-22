/**
 * Increment 10A — Phase 2: Daily Category-Listing Bulk Sweep (PriceOye & Shophive)
 *
 * Parses 16–40 product cards per HTTP request directly from paginated category listing HTML
 * (~20x faster than individual PDP fetches) for PriceOye (~17,550 offers) and Shophive (~7,367 offers).
 *
 * Safety Guarantees:
 *   - Strict Zero-Fabrication: Only updates prices when card HTML contains a genuine positive PKR price
 *   - PriceValidator outlier protection & Domain/Redirect validation
 *   - Change-only price_history inserts (|newPrice - oldPrice| > 0.01) + 440 MB Supabase quota abort check
 *   - Refreshes product_search_summary() once at completion
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/bulk-refresh-categories.ts
 *   npx tsx apps/scraper/src/scripts/bulk-refresh-categories.ts --stores=priceoye,shophive --max-categories=2
 */

import dotenv from 'dotenv';
import path from 'path';
import * as cheerio from 'cheerio';
import { STORE_CATEGORY_MAP } from '../config/categoryMap';
import { delay, parsePrice } from '../utils/scraperUtils';
import { fetchWithBackoff } from './crawl-checkpoint';
import { purgeDiscontinuedOffer } from '../services/purgeDiscontinuedOffers';
import {
  BULK_BROWSER_USER_AGENT,
  BulkRefreshCandidateUpdate,
  PreloadedPriceRow,
  PreloadedStoreIndex,
  createBulkSupabaseClient,
  finalizeBulkRun,
  flushBulkUpdates,
  normalizeCanonicalUrlKey,
  parseCliArgs,
  preloadStorePrices,
} from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const CATEGORY_BULK_STORES = ['priceoye', 'shophive'] as const;
const POLITE_CONCURRENCY = 4;

const PRICEOYE_NON_CATEGORY_ROOTS = new Set([
  'store',
  'sale',
  'login',
  'signup',
  'orders',
  'account',
  'search',
  'blog',
  'psl',
  'daraz',
  'goto',
  'homeshopping',
  'hummart',
  'ishopping',
  'mega',
  'metro',
  'mi',
  'mygerrys',
  'myshop',
  'shophive',
  'symbios',
  'telemart',
  'vmart',
  'yayvo',
  'order-packaging',
  'parcel-policy',
  'asli-warranty-challange',
  'extended-warranty-terms-condition',
  'bnpl',
  'bnpl-mcb',
  'bnpl-alfalah',
  'bnpl-faysal',
  'bnpl-scb',
  'compare',
]);

interface ParsedCategoryCard {
  url: string;
  price: number;
  originalPrice: number | null;
  explicitOos: boolean;
  hasExplicitInStock: boolean;
  isDiscontinued?: boolean;
}

function parsePriceOyeCategoryCards(html: string): ParsedCategoryCard[] {
  const $ = cheerio.load(html);
  const cards: ParsedCategoryCard[] = [];

  $('.productBox').each((_, el) => {
    const rawHref = $(el).find('a').first().attr('href') || '';
    if (!rawHref) return;

    const cleanHref = rawHref.split('#')[0].split('?')[0].trim();
    const fullUrl = cleanHref.startsWith('http') ? cleanHref : `https://priceoye.pk${cleanHref.startsWith('/') ? '' : '/'}${cleanHref}`;
    if (!fullUrl.startsWith('https://priceoye.pk/') || /\/(search|login|signup|compare)\b/i.test(fullUrl)) return;

    const cardText = $(el).text();
    const isDiscontinued =
      $(el).hasClass('discontinued') ||
      $(el).find('.ribbon_discontinued, .discontinued, .po-discontinued').length > 0 ||
      /\bdiscontinued\b/i.test(cardText);

    const priceText =
      $(el).find('.price-box').first().text().trim() ||
      $(el).find('.price').first().text().trim();
    const price = parsePrice(priceText);
    if (!price || price <= 0) return;

    const oldText = $(el).find('.price-diff-retail').first().text().trim();
    const oldParsed = parsePrice(oldText);
    const originalPrice = oldParsed && oldParsed > price ? oldParsed : null;

    const explicitOos =
      isDiscontinued ||
      $(el).hasClass('out-of-stock') ||
      $(el).hasClass('sold-out') ||
      $(el).find('.out-of-stock, .sold-out, .sold-out-tag, a[href*="request_mobile"]').length > 0 ||
      /\b(?:out\s*of\s*stock|sold\s*out|notify\s*me|request\s+(?:mobiles?|products?|items?|stock)|discontinued|coming\s*soon)\b/i.test(cardText);

    const hasExplicitInStock =
      !explicitOos &&
      ($(el).find('.in-stock, .stock.available, .add-to-cart:not([disabled]), .btn-add-to-cart:not([disabled])').length > 0 ||
        /\b(?:in\s*stock|add\s*to\s*cart)\b/i.test(cardText));

    cards.push({ url: fullUrl, price, originalPrice, explicitOos, hasExplicitInStock, isDiscontinued });
  });

  return cards;
}

function parseShophiveCategoryCards(html: string): ParsedCategoryCard[] {
  const $ = cheerio.load(html);
  const cards: ParsedCategoryCard[] = [];

  $('li.product-item, .product-item').each((_, el) => {
    const rawHref =
      $(el).find('a.product-item-link').first().attr('href') ||
      $(el).find('a.product-item-photo').first().attr('href') ||
      '';
    if (!rawHref) return;

    const fullUrl = rawHref.split('#')[0].split('?')[0].trim();
    if (
      !fullUrl.startsWith('https://www.shophive.com/') ||
      /\/(checkout|customer|wishlist|contact|catalogsearch)\b/i.test(fullUrl)
    ) {
      return;
    }

    const finalAttr = $(el).find('[data-price-type="finalPrice"]').first().attr('data-price-amount') || '';
    const finalText = $(el).find('[data-price-type="finalPrice"] .price').first().text().trim();
    const specialText = $(el).find('.special-price .price').first().text().trim();
    const regularText = $(el).find('.regular-price .price').first().text().trim();
    const fallbackText = $(el).find('.price-box .price-wrapper .price').first().text().trim();

    let price: number | null = null;
    for (const candidate of [finalAttr, finalText, specialText, regularText, fallbackText]) {
      if (!candidate) continue;
      const p = parsePrice(candidate);
      if (p && p > 0) {
        price = p;
        break;
      }
    }
    if (!price || price <= 0) return;

    const oldAttr = $(el).find('[data-price-type="oldPrice"]').first().attr('data-price-amount') || '';
    const oldText = $(el).find('[data-price-type="oldPrice"] .price, .old-price .price').first().text().trim();
    let originalPrice: number | null = null;
    for (const oldCandidate of [oldAttr, oldText]) {
      if (!oldCandidate) continue;
      const p = parsePrice(oldCandidate);
      if (p && p > price) {
        originalPrice = p;
        break;
      }
    }

    const cardText = $(el).text();
    const explicitOos =
      $(el).find('.stock.unavailable, .out-of-stock, .sold-out').length > 0 ||
      /\b(?:out\s*of\s*stock|sold\s*out)\b/i.test(cardText);

    const hasExplicitInStock =
      !explicitOos &&
      ($(el).find('.stock.available, button.tocart:not([disabled]), .action.tocart:not([disabled])').length > 0 ||
        /\b(?:in\s*stock|add\s*to\s*cart)\b/i.test(cardText));

    cards.push({ url: fullUrl, price, originalPrice, explicitOos, hasExplicitInStock });
  });

  return cards;
}

async function discoverPriceOyeCategoryUrls(index: PreloadedStoreIndex): Promise<string[]> {
  const catMap = new Map<string, string>();

  // 1. Seed root categories from preloaded DB product URLs (e.g. https://priceoye.pk/<rootCat>)
  for (const row of index.rowsById.values()) {
    if (row.store_slug !== 'priceoye') continue;
    try {
      const segs = new URL(row.product_url).pathname.split('/').filter(Boolean);
      const root = segs[0]?.toLowerCase();
      if (root && !PRICEOYE_NON_CATEGORY_ROOTS.has(root)) {
        const u = `https://priceoye.pk/${root}`;
        catMap.set(normalizeCanonicalUrlKey(u), u);
      }
    } catch {
      // Skip invalid URL cleanly
    }
  }

  // 2. Supplement from homepage navigation root links
  try {
    const home = await fetchWithBackoff<string>('https://priceoye.pk/', {
      headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
      timeout: 15000,
      maxRetries: 3,
    });
    const $ = cheerio.load(String(home.data || ''));
    $('a[href]').each((_, el) => {
      const href = ($(el).attr('href') || '').split('#')[0].split('?')[0].trim();
      const m = href.match(/^https:\/\/priceoye\.pk\/([a-z0-9-]+)\/?$/i) || href.match(/^\/([a-z0-9-]+)\/?$/i);
      if (!m) return;
      const root = m[1].toLowerCase();
      if (PRICEOYE_NON_CATEGORY_ROOTS.has(root)) return;
      const full = `https://priceoye.pk/${root}`;
      catMap.set(normalizeCanonicalUrlKey(full), full);
    });
  } catch (err: any) {
    console.warn(`[Bulk Categories] PriceOye homepage category discovery warning: ${err?.message || err}`);
  }

  // 3. Ensure static priority categories from STORE_CATEGORY_MAP are present (prioritize main root pages first)
  const prioritizedRootFirst = Array.from(catMap.values());
  for (const entry of STORE_CATEGORY_MAP.priceoye || []) {
    const k = normalizeCanonicalUrlKey(entry.url);
    if (!catMap.has(k)) {
      catMap.set(k, entry.url);
      prioritizedRootFirst.push(entry.url);
    }
  }

  return prioritizedRootFirst;
}

async function discoverShophiveCategoryUrls(): Promise<string[]> {
  const catMap = new Map<string, string>();
  const seedDefaults = [
    'https://www.shophive.com/mobile-phones',
    'https://www.shophive.com/laptops-computers',
    'https://www.shophive.com/appliances',
    'https://www.shophive.com/smart-watches',
    'https://www.shophive.com/tablets',
    'https://www.shophive.com/audio',
    'https://www.shophive.com/cameras',
    'https://www.shophive.com/printers-scanners',
    'https://www.shophive.com/networking',
    'https://www.shophive.com/tv-video',
    'https://www.shophive.com/gaming',
    'https://www.shophive.com/accessories',
  ];

  for (const u of seedDefaults) {
    catMap.set(normalizeCanonicalUrlKey(u), u);
  }
  for (const entry of STORE_CATEGORY_MAP.shophive || []) {
    const clean = entry.url.split('#')[0].split('?')[0].replace(/\/+$/, '');
    catMap.set(normalizeCanonicalUrlKey(clean), clean);
  }

  // Keep only top-level 1-segment root categories (avoids 300+ redundant sub-menu leaves)
  try {
    const home = await fetchWithBackoff<string>('https://www.shophive.com/', {
      headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
      timeout: 20000,
      maxRetries: 3,
    });
    const $ = cheerio.load(String(home.data || ''));
    $('nav li.level0 > a[href], .navigation a.level-top[href]').each((_, el) => {
      const href = ($(el).attr('href') || '').split('#')[0].split('?')[0].replace(/\/+$/, '').trim();
      if (!href || !href.startsWith('https://www.shophive.com/')) return;
      const rel = href.slice('https://www.shophive.com'.length);
      const segs = rel.split('/').filter(Boolean);
      if (
        segs.length !== 1 ||
        segs[0].includes('.html') ||
        /^(checkout|customer|wishlist|contact|blog|about|privacy|terms|catalogsearch|brands|careers|store|stores|faqs?)$/i.test(segs[0])
      ) {
        return;
      }
      catMap.set(normalizeCanonicalUrlKey(href), href);
    });
  } catch (err: any) {
    console.warn(`[Bulk Categories] Shophive top-level category discovery warning: ${err?.message || err}`);
  }

  return Array.from(catMap.values());
}

async function sweepStoreCategories(params: {
  storeSlug: 'priceoye' | 'shophive';
  categoryUrls: string[];
  index: PreloadedStoreIndex;
  maxCategories: number | null;
  maxPagesPerCat: number;
  maxDurationMs?: number;
}): Promise<{
  categoriesSwept: number;
  pagesFetched: number;
  cardsParsed: number;
  candidates: BulkRefreshCandidateUpdate[];
  discontinuedRows: PreloadedPriceRow[];
}> {
  const { storeSlug, categoryUrls, index, maxCategories, maxPagesPerCat, maxDurationMs = 15 * 60 * 1000 } = params;
  const targets = maxCategories !== null ? categoryUrls.slice(0, maxCategories) : categoryUrls;
  const candidates: BulkRefreshCandidateUpdate[] = [];
  const discontinuedRows: PreloadedPriceRow[] = [];
  let pagesFetched = 0;
  let cardsParsed = 0;
  const deadlineMs = Date.now() + maxDurationMs;

  console.log(
    `[Bulk Categories] Sweeping ${targets.length}/${categoryUrls.length} ${storeSlug} categories (concurrency=${POLITE_CONCURRENCY})...`
  );

  let cursor = 0;
  async function worker() {
    while (true) {
      if (Date.now() > deadlineMs) break;
      const idx = cursor++;
      if (idx >= targets.length) break;
      const baseCatUrl = targets[idx];
      let prevSig = '';

      for (let page = 1; page <= maxPagesPerCat; page++) {
        if (Date.now() > deadlineMs) break;
        const pageUrl =
          storeSlug === 'priceoye'
            ? page === 1
              ? baseCatUrl
              : `${baseCatUrl}?page=${page}`
            : page === 1
              ? baseCatUrl
              : `${baseCatUrl}?p=${page}`;

        try {
          await delay(150 + Math.floor(Math.random() * 120));
          const res = await fetchWithBackoff<string>(pageUrl, {
            headers: {
              'User-Agent': BULK_BROWSER_USER_AGENT,
              Accept: 'text/html,application/xhtml+xml',
            },
            timeout: 18000,
            maxRetries: 3,
            baseBackoffMs: 1200,
          });
          pagesFetched++;

          if (typeof res.data !== 'string') break;
          const cards =
            storeSlug === 'priceoye'
              ? parsePriceOyeCategoryCards(res.data)
              : parseShophiveCategoryCards(res.data);

          if (cards.length === 0) break;

          const sig = cards
            .slice(0, 5)
            .map((c) => `${c.url}:${c.price}`)
            .join('|');
          if (sig === prevSig) break;
          prevSig = sig;

          cardsParsed += cards.length;
          for (const card of cards) {
            const cKey = normalizeCanonicalUrlKey(card.url);
            const noHtmlKey = cKey.replace(/\.html(?=\?|$)/i, '');
            const matchedRows =
              index.rowsByCanonicalUrl.get(`${storeSlug}:${cKey}`) ||
              index.rowsByCanonicalUrl.get(`${storeSlug}:${noHtmlKey}`) ||
              [];

            // Category listing cards show only 1 default price; never overwrite ambiguous multi-variant rows sharing the base URL.
            if (!cKey.includes('?') && matchedRows.length > 1) {
              continue;
            }

            for (const existing of matchedRows) {
              if (card.isDiscontinued) {
                discontinuedRows.push(existing);
                continue;
              }
              // PriceOye category listing cards hide per-chip Sold Out and Request Mobiles buttons,
              // so NEVER blindly flip an in_stock=false PriceOye offer back to true from a category card alone.
              const resolvedInStock =
                storeSlug === 'priceoye'
                  ? card.explicitOos
                    ? false
                    : existing.in_stock
                  : card.explicitOos
                    ? false
                    : card.hasExplicitInStock
                      ? true
                      : existing.in_stock;
              candidates.push({
                existing,
                newPrice: card.price,
                newOriginalPrice: card.originalPrice,
                newDiscountPercent:
                  card.originalPrice && card.originalPrice > card.price
                    ? Math.round(((card.originalPrice - card.price) / card.originalPrice) * 100)
                    : null,
                newInStock: resolvedInStock,
                verifiedUrl: card.url,
              });
            }
          }
        } catch (err: any) {
          console.warn(`[Bulk Categories] ${storeSlug} ${pageUrl} stopped cleanly: ${err?.message || err}`);
          break;
        }
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(POLITE_CONCURRENCY, Math.max(1, targets.length)) }, () => worker())
  );

  console.log(
    `[Bulk Categories] ${storeSlug} finished: categories=${targets.length}, pages=${pagesFetched}, cardsParsed=${cardsParsed}, matchedRows=${candidates.length}, discontinued=${discontinuedRows.length}`
  );
  return { categoriesSwept: targets.length, pagesFetched, cardsParsed, candidates, discontinuedRows };
}

export async function runBulkCategoryRefresh(): Promise<void> {
  const { stores: cliStores, maxCategories } = parseCliArgs(process.argv.slice(2));
  const selectedStores = (cliStores || [...CATEGORY_BULK_STORES]).filter((s): s is (typeof CATEGORY_BULK_STORES)[number] =>
    (CATEGORY_BULK_STORES as readonly string[]).includes(s)
  );

  if (selectedStores.length === 0) {
    console.log(`[Bulk Categories] No matching stores requested from [${CATEGORY_BULK_STORES.join(', ')}].`);
    return;
  }

  const supabase = createBulkSupabaseClient();
  console.log(
    `=== Increment 10A Daily Category-Listing Bulk Sweep | stores=[${selectedStores.join(',')}] | maxCategories=${maxCategories ?? 'ALL'} ===`
  );

  const index = await preloadStorePrices(supabase, selectedStores);
  console.log(`[Bulk Categories] Preloaded ${index.totalRowsLoaded.toLocaleString()} DB price rows into memory Maps.`);

  const allCandidates: BulkRefreshCandidateUpdate[] = [];
  const allDiscontinuedRows: PreloadedPriceRow[] = [];
  const storeSummaries: Record<string, any> = {};

  if (selectedStores.includes('priceoye')) {
    const poCats = await discoverPriceOyeCategoryUrls(index);
    const r = await sweepStoreCategories({
      storeSlug: 'priceoye',
      categoryUrls: poCats,
      index,
      maxCategories,
      maxPagesPerCat: 45,
    });
    storeSummaries.priceoye = {
      categoriesSwept: r.categoriesSwept,
      pagesFetched: r.pagesFetched,
      cardsParsed: r.cardsParsed,
      matchedRows: r.candidates.length,
      discontinuedDetected: r.discontinuedRows.length,
    };
    allCandidates.push(...r.candidates);
    allDiscontinuedRows.push(...r.discontinuedRows);
  }

  if (selectedStores.includes('shophive')) {
    const shCats = await discoverShophiveCategoryUrls();
    const r = await sweepStoreCategories({
      storeSlug: 'shophive',
      categoryUrls: shCats,
      index,
      maxCategories,
      maxPagesPerCat: 100,
    });
    storeSummaries.shophive = {
      categoriesSwept: r.categoriesSwept,
      pagesFetched: r.pagesFetched,
      cardsParsed: r.cardsParsed,
      matchedRows: r.candidates.length,
      discontinuedDetected: r.discontinuedRows.length,
    };
    allCandidates.push(...r.candidates);
    allDiscontinuedRows.push(...r.discontinuedRows);
  }

  const dbStats = await flushBulkUpdates(supabase, allCandidates, 'Bulk Categories', 300);

  let discontinuedPurged = 0;
  for (const dRow of allDiscontinuedRows) {
    const pRes = await purgeDiscontinuedOffer(supabase, {
      priceId: dRow.id,
      variantId: dRow.variant_id,
      storeId: dRow.store_id,
      reason: 'discontinued',
    });
    if (pRes.purged) discontinuedPurged++;
  }

  const storageStats = await finalizeBulkRun(supabase, 'Bulk Categories');

  console.log(
    '[Bulk Categories Final Summary]',
    JSON.stringify({
      stores: storeSummaries,
      ...dbStats,
      discontinuedPurged,
      databaseMb: storageStats?.databaseMb ?? null,
    })
  );
}

if (require.main === module) {
  runBulkCategoryRefresh()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Bulk Categories] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
