/**
 * Increment 10A — Phase 1: Daily Bulk-API Sweep (Al-Fatah, Telemart, Naheed)
 *
 * Refreshes ~50,000 existing DB price offers via high-throughput native store APIs:
 *   - Al-Fatah: WooCommerce Store API (/wp-json/wc/store/v1/products?per_page=100)
 *   - Telemart: Shopify Bulk JSON (/products.json?limit=250) with 1,500ms pacing + telex.pk redirect following
 *   - Naheed:   Partitioned Typesense Cloud sweep (npk_livedefault-products, per_page=250, exclude_fields=vect3)
 *
 * Safety Guarantees:
 *   - Strict Zero-Fabrication: Only updates prices from live HTTP 200 responses with valid PKR > 0 prices
 *   - PriceValidator outlier protection & Domain/Redirect validation
 *   - Change-only price_history inserts (|newPrice - oldPrice| > 0.01) + 440 MB Supabase quota abort check
 *   - Refreshes product_search_summary() once at completion
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/bulk-refresh-apis.ts
 *   npx tsx apps/scraper/src/scripts/bulk-refresh-apis.ts --stores=al-fatah --max-pages=2
 */

import dotenv from 'dotenv';
import path from 'path';
import { AlFatahScraper } from '../scrapers/stores/AlFatahScraper';
import { TelemartScraper } from '../scrapers/stores/TelemartScraper';
import { NaheedScraper } from '../scrapers/stores/NaheedScraper';
import { delay, parsePrice } from '../utils/scraperUtils';
import { fetchWithBackoff } from './crawl-checkpoint';
import {
  BULK_BROWSER_USER_AGENT,
  BulkRefreshCandidateUpdate,
  PreloadedPriceRow,
  PreloadedStoreIndex,
  createBulkSupabaseClient,
  extractAlFatahSlug,
  extractNaheedUrlKey,
  extractTelemartHandleAndVariant,
  finalizeBulkRun,
  flushBulkUpdates,
  normalizeCanonicalUrlKey,
  parseCliArgs,
  preloadStorePrices,
} from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const API_BULK_STORES = ['al-fatah', 'telemart', 'naheed'] as const;

async function sweepAlFatah(
  index: PreloadedStoreIndex,
  maxPages: number | null
): Promise<{ fetchedItems: number; pagesFetched: number; candidates: BulkRefreshCandidateUpdate[] }> {
  const shopifyParser = new TelemartScraper();
  const wooScraper = new AlFatahScraper();
  const candidates: BulkRefreshCandidateUpdate[] = [];
  let fetchedItems = 0;
  let pagesFetched = 0;
  let page = 1;

  console.log('[Bulk APIs] Starting Al-Fatah Shopify /products.json sweep...');
  while (maxPages === null || pagesFetched < maxPages) {
    const apiUrl = `https://alfatah.com.pk/products.json?limit=250&page=${page}`;
    try {
      const res = await fetchWithBackoff<{ products?: any[] }>(apiUrl, {
        headers: {
          'User-Agent': BULK_BROWSER_USER_AGENT,
          Accept: 'application/json',
        },
        timeout: 20000,
        maxRetries: 5,
        baseBackoffMs: 3500,
      });

      pagesFetched++;
      const products = Array.isArray(res.data?.products) ? res.data.products : [];
      if (products.length === 0) break;
      fetchedItems += products.length;

      for (const raw of products) {
        const extracted = shopifyParser.extractFromShopifyProduct(raw, 'https://alfatah.com.pk');
        if (!extracted || !extracted.price || extracted.price <= 0) continue;

        const handle = typeof raw?.handle === 'string' ? raw.handle.toLowerCase().trim() : '';
        const liveUrl = handle ? `https://alfatah.com.pk/products/${handle}` : extracted.sourceUrl;
        const urlKey = liveUrl ? `al-fatah:${normalizeCanonicalUrlKey(liveUrl)}` : '';
        const alnum = handle.replace(/[^a-z0-9]/g, '');

        const origPrice = extracted.originalPrice ?? null;
        const discPct = origPrice && origPrice > extracted.price
          ? Math.round(((origPrice - extracted.price) / origPrice) * 100)
          : null;

        const matchedRows =
          (urlKey && index.rowsByCanonicalUrl.get(urlKey)) ||
          (handle ? index.rowsByHandleOrSlug.get(`al-fatah:${handle}`) : undefined) ||
          (alnum ? index.rowsByHandleOrSlug.get(`al-fatah:alnum:${alnum}`) : undefined) ||
          [];

        for (const existing of matchedRows) {
          candidates.push({
            existing,
            newPrice: extracted.price,
            newOriginalPrice: origPrice,
            newDiscountPercent: discPct,
            newInStock: Boolean(extracted.inStock),
            verifiedUrl: liveUrl || existing.product_url,
            scrapedIdentifier: extracted.sourceIdentifier,
          });
        }
      }

      if (page % 5 === 0) {
        console.log(`  [Al-Fatah] page=${page}, fetched=${fetchedItems}, matched=${candidates.length}`);
      }

      if (products.length < 250) break;
      page++;
      await delay(1200);
    } catch (err: any) {
      // Optional WooCommerce fallback only if Shopify /products.json returns 404
      if (page === 1 && err?.response?.status === 404) {
        console.warn('[Bulk APIs] Al-Fatah Shopify returned 404, falling back to WooCommerce Store API...');
        let wooPage = 1;
        let totalPages = 1;
        while (wooPage <= totalPages && (maxPages === null || pagesFetched < maxPages)) {
          try {
            const wooRes = await fetchWithBackoff<any[]>(
              `https://www.alfatah.com.pk/wp-json/wc/store/v1/products?per_page=100&page=${wooPage}`,
              { headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/json' }, timeout: 20000 }
            );
            pagesFetched++;
            const hdr = parseInt(String(wooRes.headers?.['x-wp-totalpages'] || '0'), 10);
            if (Number.isFinite(hdr) && hdr > totalPages) totalPages = hdr;
            const items = Array.isArray(wooRes.data) ? wooRes.data : [];
            if (items.length === 0) break;
            fetchedItems += items.length;
            for (const item of items) {
              const ex = wooScraper.extractProductFromJson(item);
              if (!ex || ex.price <= 0) continue;
              const slug = extractAlFatahSlug(ex.sourceUrl);
              const rows = (slug && index.rowsByHandleOrSlug.get(`al-fatah:${slug}`)) || [];
              for (const existing of rows) {
                candidates.push({
                  existing,
                  newPrice: ex.price,
                  newOriginalPrice: ex.originalPrice ?? null,
                  newDiscountPercent: ex.discountPercent ?? null,
                  newInStock: Boolean(ex.inStock),
                  verifiedUrl: ex.sourceUrl,
                  scrapedIdentifier: ex.sourceIdentifier,
                });
              }
            }
            if (items.length < 100) break;
            wooPage++;
            await delay(250);
          } catch {
            break;
          }
        }
      } else {
        console.warn(`[Bulk APIs] Al-Fatah page ${page} stopped safely: ${err?.message || err}`);
      }
      break;
    }
  }

  console.log(
    `[Bulk APIs] Al-Fatah finished: pages=${pagesFetched}, liveItems=${fetchedItems}, matchedRows=${candidates.length}`
  );
  return { fetchedItems, pagesFetched, candidates };
}

async function sweepTelemart(
  index: PreloadedStoreIndex,
  maxPages: number | null
): Promise<{ fetchedItems: number; pagesFetched: number; candidates: BulkRefreshCandidateUpdate[] }> {
  const scraper = new TelemartScraper();
  const candidates: BulkRefreshCandidateUpdate[] = [];
  let fetchedItems = 0;
  let pagesFetched = 0;
  let page = 1;
  let activeOrigin = 'https://www.telemart.pk';

  console.log('[Bulk APIs] Starting Telemart Shopify /products.json sweep (1,500ms polite pacing)...');
  while (maxPages === null || pagesFetched < maxPages) {
    const apiUrl = `${activeOrigin}/products.json?limit=250&page=${page}`;
    try {
      const res = await fetchWithBackoff<{ products?: any[] }>(apiUrl, {
        headers: {
          'User-Agent': BULK_BROWSER_USER_AGENT,
          Accept: 'application/json',
        },
        timeout: 20000,
        maxRetries: 6,
        baseBackoffMs: 4000,
      });

      pagesFetched++;
      try {
        const finalResUrl: string = res.request?.res?.responseUrl || '';
        if (finalResUrl) activeOrigin = new URL(finalResUrl).origin;
      } catch {
        // Ignore URL origin inspection errors cleanly
      }

      const rawProducts = Array.isArray(res.data?.products) ? res.data.products : [];
      if (rawProducts.length === 0) break;
      fetchedItems += rawProducts.length;

      for (const raw of rawProducts) {
        const rawHandle = typeof raw?.handle === 'string' ? raw.handle.trim() : '';
        if (!rawHandle) continue;

        let decodedHandle = rawHandle.toLowerCase();
        try {
          decodedHandle = decodeURIComponent(rawHandle).toLowerCase().trim();
        } catch {
          // Keep lowercase raw handle
        }

        const matchedRows = index.rowsByHandleOrSlug.get(`telemart:${decodedHandle}`) || [];
        if (matchedRows.length === 0) continue;

        const variants: any[] = Array.isArray(raw?.variants) ? raw.variants : [];
        const variantById = new Map<string, any>(
          variants.filter((v) => v?.id !== undefined && v?.id !== null).map((v) => [String(v.id), v])
        );
        const defaultExtracted = scraper.extractFromShopifyProduct(raw, activeOrigin);

        for (const existing of matchedRows) {
          const { variantId } = extractTelemartHandleAndVariant(existing.product_url);
          if (variantId && variantById.has(variantId)) {
            const matchedVar = variantById.get(variantId);
            const vPrice = parsePrice(String(matchedVar.price));
            if (!vPrice || vPrice <= 0) continue;
            const vCompare = matchedVar.compare_at_price ? parsePrice(String(matchedVar.compare_at_price)) : null;
            const vOrig = vCompare && vCompare > vPrice ? vCompare : null;
            const vDisc = vOrig ? Math.round(((vOrig - vPrice) / vOrig) * 100) : null;
            const vInStock =
              typeof matchedVar.available === 'boolean'
                ? matchedVar.available === true
                : Number(matchedVar.inventory_quantity) > 0;
            const verifiedUrl = `${activeOrigin}/products/${rawHandle}?variant=${variantId}`;
            candidates.push({
              existing,
              newPrice: vPrice,
              newOriginalPrice: vOrig,
              newDiscountPercent: vDisc,
              newInStock: vInStock,
              verifiedUrl,
              scrapedIdentifier: String(matchedVar.id || raw.id || rawHandle),
            });
          } else if (defaultExtracted && defaultExtracted.price > 0) {
            const verifiedUrl = variantId
              ? `${activeOrigin}/products/${rawHandle}?variant=${variantId}`
              : `${activeOrigin}/products/${rawHandle}`;
            candidates.push({
              existing,
              newPrice: defaultExtracted.price,
              newOriginalPrice: defaultExtracted.originalPrice ?? null,
              newDiscountPercent: defaultExtracted.discountPercent ?? null,
              newInStock: Boolean(defaultExtracted.inStock),
              verifiedUrl,
              scrapedIdentifier: defaultExtracted.sourceIdentifier,
            });
          }
        }
      }

      if (page % 10 === 0) {
        console.log(`  [Telemart] page=${page}, fetched=${fetchedItems}, matched=${candidates.length}`);
      }

      if (rawProducts.length < 250) break;
      page++;
      await delay(1500);
    } catch (err: any) {
      console.warn(`[Bulk APIs] Telemart page ${page} stopped safely: ${err?.message || err}`);
      break;
    }
  }

  console.log(
    `[Bulk APIs] Telemart finished: pages=${pagesFetched}, liveItems=${fetchedItems}, matchedRows=${candidates.length}`
  );
  return { fetchedItems, pagesFetched, candidates };
}

async function sweepNaheed(
  index: PreloadedStoreIndex,
  maxPages: number | null
): Promise<{ fetchedItems: number; pagesFetched: number; candidates: BulkRefreshCandidateUpdate[] }> {
  const scraper = new NaheedScraper();
  const { node, apiKey, collection } = scraper.getTypesenseConfig();
  const baseFilter = 'product_status:=1 && price:>0';

  const seenDocs = new Map<string, any>();
  let docPagesFetched = 0;
  let reachedMaxBudget = false;

  const queryTypesense = async (params: Record<string, string | number>) => {
    const qs = new URLSearchParams({
      q: '*',
      query_by: 'name',
      exclude_fields: 'vect3',
      ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    });
    const url = `https://${node}/collections/${collection}/documents/search?${qs.toString()}`;
    const res = await fetchWithBackoff<any>(url, {
      headers: {
        'X-TYPESENSE-API-KEY': apiKey,
        'User-Agent': BULK_BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
      timeout: 20000,
      maxRetries: 4,
      baseBackoffMs: 1500,
    });
    return res.data;
  };

  const collectPages = async (filterBy: string, totalFound: number) => {
    const pages = Math.ceil(Math.min(totalFound, 1000) / 250);
    for (let page = 1; page <= pages; page++) {
      if (maxPages !== null && docPagesFetched >= maxPages) {
        reachedMaxBudget = true;
        return;
      }
      await delay(100);
      const r = await queryTypesense({
        filter_by: filterBy,
        per_page: 250,
        page,
        sort_by: 'price:asc',
      });
      docPagesFetched++;
      for (const hit of r?.hits || []) {
        const doc = hit?.document;
        const docKey = String(doc?.id || doc?.url_key || doc?.sku || '');
        if (docKey && !seenDocs.has(docKey)) {
          seenDocs.set(docKey, doc);
        }
      }
    }
  };

  const splitBucket = async (minP: number, maxP: number, depth = 0) => {
    if (reachedMaxBudget) return;

    const filter = `${baseFilter} && price:>=${minP} && price:<=${maxP}`;
    const r = await queryTypesense({
      filter_by: filter,
      per_page: 0,
      facet_by: 'category',
      max_facet_values: 250,
    });

    const found = r?.found || 0;
    if (found === 0) return;

    if (found <= 1000) {
      await collectPages(filter, found);
      return;
    }

    if (maxP - minP <= 1 || depth >= 14) {
      const facets: any[] = r?.facet_counts?.[0]?.counts || [];
      if (facets.length > 0) {
        for (const f of facets) {
          if (reachedMaxBudget) break;
          const cf = `${filter} && category:=\`${String(f.value).replace(/`/g, '')}\``;
          const cr = await queryTypesense({ filter_by: cf, per_page: 0 });
          await collectPages(cf, cr?.found || 0);
        }
      } else {
        await collectPages(filter, found);
      }
      return;
    }

    const mid = Math.floor((minP + maxP) / 2);
    await splitBucket(minP, mid, depth + 1);
    await splitBucket(mid + 1, maxP, depth + 1);
  };

  console.log('[Bulk APIs] Starting Naheed partitioned Typesense Cloud sweep...');
  const buckets: ReadonlyArray<[number, number]> = [
    [1, 300],
    [301, 600],
    [601, 1000],
    [1001, 2000],
    [2001, 5000],
    [5001, 15000],
    [15001, 50000],
    [50001, 200000],
    [200001, 5000000],
  ];

  for (const [lo, hi] of buckets) {
    if (reachedMaxBudget) break;
    try {
      await splitBucket(lo, hi, 0);
    } catch (err: any) {
      console.warn(`[Bulk APIs] Naheed bucket [${lo}, ${hi}] warning: ${err?.message || err}`);
    }
  }

  const candidates: BulkRefreshCandidateUpdate[] = [];
  for (const doc of seenDocs.values()) {
    const extracted = scraper.extractProductFromTypesenseDoc(doc);
    if (!extracted || !extracted.price || extracted.price <= 0) continue;

    const liveUrl = extracted.sourceUrl;
    const urlKey = extractNaheedUrlKey(liveUrl) || (doc.url_key ? String(doc.url_key).toLowerCase().trim() : null);
    const canonicalKey = `naheed:${normalizeCanonicalUrlKey(liveUrl)}`;
    const matchedRows: PreloadedPriceRow[] =
      index.rowsByCanonicalUrl.get(canonicalKey) ||
      (urlKey ? index.rowsByHandleOrSlug.get(`naheed:${urlKey}`) : undefined) ||
      [];

    for (const existing of matchedRows) {
      candidates.push({
        existing,
        newPrice: extracted.price,
        newOriginalPrice: extracted.originalPrice ?? null,
        newDiscountPercent: extracted.discountPercent ?? null,
        newInStock: Boolean(extracted.inStock),
        verifiedUrl: liveUrl || existing.product_url,
        scrapedIdentifier: extracted.sourceIdentifier,
      });
    }
  }

  console.log(
    `[Bulk APIs] Naheed finished: docPages=${docPagesFetched}, uniqueDocs=${seenDocs.size}, matchedRows=${candidates.length}`
  );
  return { fetchedItems: seenDocs.size, pagesFetched: docPagesFetched, candidates };
}

export async function runBulkApiRefresh(): Promise<void> {
  const { stores: cliStores, maxPages } = parseCliArgs(process.argv.slice(2));
  const selectedStores = (cliStores || [...API_BULK_STORES]).filter((s): s is (typeof API_BULK_STORES)[number] =>
    (API_BULK_STORES as readonly string[]).includes(s)
  );

  if (selectedStores.length === 0) {
    console.log(`[Bulk APIs] No matching stores requested from [${API_BULK_STORES.join(', ')}].`);
    return;
  }

  const supabase = createBulkSupabaseClient();
  console.log(
    `=== Increment 10A Daily Bulk-API Sweep | stores=[${selectedStores.join(',')}] | maxPages=${maxPages ?? 'ALL'} ===`
  );

  const index = await preloadStorePrices(supabase, selectedStores);
  console.log(`[Bulk APIs] Preloaded ${index.totalRowsLoaded.toLocaleString()} DB price rows into memory Maps.`);

  const allCandidates: BulkRefreshCandidateUpdate[] = [];
  const storeSummaries: Record<string, { fetchedItems: number; pagesFetched: number; matchedRows: number }> = {};

  if (selectedStores.includes('al-fatah')) {
    const r = await sweepAlFatah(index, maxPages);
    storeSummaries['al-fatah'] = { fetchedItems: r.fetchedItems, pagesFetched: r.pagesFetched, matchedRows: r.candidates.length };
    allCandidates.push(...r.candidates);
  }

  if (selectedStores.includes('telemart')) {
    const r = await sweepTelemart(index, maxPages);
    storeSummaries['telemart'] = { fetchedItems: r.fetchedItems, pagesFetched: r.pagesFetched, matchedRows: r.candidates.length };
    allCandidates.push(...r.candidates);
  }

  if (selectedStores.includes('naheed')) {
    const r = await sweepNaheed(index, maxPages);
    storeSummaries['naheed'] = { fetchedItems: r.fetchedItems, pagesFetched: r.pagesFetched, matchedRows: r.candidates.length };
    allCandidates.push(...r.candidates);
  }

  const dbStats = await flushBulkUpdates(supabase, allCandidates, 'Bulk APIs', 300);
  const storageStats = await finalizeBulkRun(supabase, 'Bulk APIs');

  console.log(
    '[Bulk APIs Final Summary]',
    JSON.stringify({
      stores: storeSummaries,
      ...dbStats,
      databaseMb: storageStats?.databaseMb ?? null,
    })
  );
}

if (require.main === module) {
  runBulkApiRefresh()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Bulk APIs] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
