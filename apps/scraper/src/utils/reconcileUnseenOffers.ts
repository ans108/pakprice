import axios from 'axios';
import { SupabaseClient } from '@supabase/supabase-js';
import { extractShopifyPrimaryImageUrl, isSoft404Html } from '@pakprice/shared';
import { AlFatahScraper } from '../scrapers/stores/AlFatahScraper';
import { NaheedScraper } from '../scrapers/stores/NaheedScraper';
import { TelemartScraper } from '../scrapers/stores/TelemartScraper';
import { purgeDiscontinuedOffer } from '../services/purgeDiscontinuedOffers';
import { delay } from './scraperUtils';
import { validateStoreRedirect } from '../validation/RedirectValidator';
import { isValidStoreDomain, STORE_BASE_DOMAINS } from '../validation/DomainValidator';
import {
  BULK_BROWSER_USER_AGENT,
  BulkRefreshCandidateUpdate,
  PreloadedPriceRow,
} from './bulkRefreshHelpers';

export interface UnseenReconcileStats {
  checked: number;
  purged404: number;
  deletedVariants: number;
  deletedProducts: number;
  repairedRedirects: number;
  liveUpdated: number;
  errors: number;
}

export interface UnseenReconcileOptions {
  supabase: SupabaseClient;
  rows: PreloadedPriceRow[];
  liveShopifyByHandle?: Map<string, any>;
  activeOrigin?: string;
  concurrency?: number;
  delayMs?: number;
  maxToCheck?: number | null;
  logPrefix?: string;
  onRowDone?: (rowId: string) => void;
}

const alFatahHtmlParser = new AlFatahScraper();
const telemartHtmlParser = new TelemartScraper();
const naheedHtmlParser = new NaheedScraper();

async function fetchManualRedirectWithBackoff(
  url: string,
  method: 'head' | 'get' = 'get',
  maxAttempts = 4
): Promise<{ status: number; location: string | null; html: string } | null> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const reqConfig = {
        headers: {
          'User-Agent': BULK_BROWSER_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        },
        maxRedirects: 0,
        timeout: 18000,
        validateStatus: () => true,
      };
      const res =
        method === 'head' ? await axios.head<string>(url, reqConfig) : await axios.get<string>(url, reqConfig);

      if (method === 'head' && (res.status === 405 || res.status === 501)) {
        return fetchManualRedirectWithBackoff(url, 'get', maxAttempts);
      }

      if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
        const retryAfterRaw = Number(res.headers?.['retry-after'] || 0);
        const waitMs =
          res.status === 429 && Number.isFinite(retryAfterRaw) && retryAfterRaw > 0
            ? Math.min(retryAfterRaw * 1000 + 1000, 65000)
            : Math.min(2500 * Math.pow(2, attempt), 25000);
        if (attempt + 1 < maxAttempts) {
          await delay(waitMs);
          continue;
        }
        return null;
      }

      const rawLoc = res.headers?.location;
      const location = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc ? String(rawLoc) : null;
      return {
        status: res.status,
        location,
        html: typeof res.data === 'string' ? res.data : '',
      };
    } catch {
      if (attempt + 1 >= maxAttempts) return null;
      await delay(1500 * (attempt + 1));
    }
  }
  return null;
}

function isDeadRedirectTarget(storeSlug: string, originalUrl: string, resolvedLocation: string): boolean {
  const redir = validateStoreRedirect({
    storeSlug,
    originalUrl,
    finalUrl: resolvedLocation,
  });
  if (redir.isValid) return false;
  return /(?:homepage|404|search|collections|collection|category|outside|checkout|customer)/i.test(
    redir.reason || ''
  );
}

function buildShopifyRedirectRepairCandidate(
  row: PreloadedPriceRow,
  resolvedUrl: string,
  liveShopifyByHandle?: Map<string, any>,
  activeOrigin?: string
): BulkRefreshCandidateUpdate | null {
  if (!liveShopifyByHandle || (row.store_slug !== 'al-fatah' && row.store_slug !== 'telemart')) {
    return null;
  }
  const hm = resolvedUrl.match(/\/products\/([^/?#]+)/i);
  let newHandle = hm ? hm[1] : '';
  try {
    newHandle = decodeURIComponent(newHandle).toLowerCase().trim();
  } catch {
    newHandle = newHandle.toLowerCase().trim();
  }
  const rawLive = newHandle ? liveShopifyByHandle.get(newHandle) : null;
  if (!rawLive) return null;

  const baseOrigin = activeOrigin || new URL(resolvedUrl).origin;
  const shopifyExt = telemartHtmlParser.extractFromShopifyProduct(rawLive, baseOrigin);
  if (!shopifyExt || shopifyExt.price <= 0) return null;

  const orig = shopifyExt.originalPrice ?? null;
  const disc = orig && orig > shopifyExt.price ? Math.round(((orig - shopifyExt.price) / orig) * 100) : null;
  const shopifyImg =
    row.store_slug === 'al-fatah'
      ? extractShopifyPrimaryImageUrl(rawLive) || shopifyExt.imageUrl || null
      : null;
  return {
    existing: row,
    newPrice: shopifyExt.price,
    newOriginalPrice: orig,
    newDiscountPercent: disc,
    newInStock: Boolean(shopifyExt.inStock),
    verifiedUrl: `${baseOrigin}/products/${rawLive.handle || newHandle}`,
    scrapedIdentifier: shopifyExt.sourceIdentifier,
    ...(shopifyImg ? { candidateProductImageUrl: shopifyImg } : {}),
  };
}

function extractCandidateFromHtml(
  storeSlug: string,
  html: string,
  verifiedUrl: string,
  existing: PreloadedPriceRow
): BulkRefreshCandidateUpdate | null {
  let ext: any = null;
  if (storeSlug === 'al-fatah') {
    ext = verifiedUrl.includes('/products/')
      ? telemartHtmlParser.extractFromHtml(html, verifiedUrl) || alFatahHtmlParser.extractProductFromHtml(html, verifiedUrl)
      : alFatahHtmlParser.extractProductFromHtml(html, verifiedUrl) || telemartHtmlParser.extractFromHtml(html, verifiedUrl);
  } else if (storeSlug === 'telemart') {
    ext = telemartHtmlParser.extractFromHtml(html, verifiedUrl);
  } else if (storeSlug === 'naheed') {
    ext = naheedHtmlParser.extractProductFromHtml(html, verifiedUrl);
  }

  if (!ext || !ext.price || ext.price <= 0) return null;
  const orig = ext.originalPrice ?? null;
  const disc = orig && orig > ext.price ? Math.round(((orig - ext.price) / orig) * 100) : null;
  return {
    existing,
    newPrice: ext.price,
    newOriginalPrice: orig,
    newDiscountPercent: disc,
    newInStock: Boolean(ext.inStock),
    verifiedUrl,
    scrapedIdentifier: ext.sourceIdentifier,
  };
}

/**
 * Verify unseen DB price rows missing from full catalog/API sweeps:
 * - Purges confirmed HTTP 404/410, Soft-404s, and dead /collections/ or homepage redirects via purgeDiscontinuedOffer()
 * - Repairs valid product 301/302 redirects (e.g., Al-Fatah legacy /product/ -> Shopify /products/<handle>)
 * - Never purges on HTTP 429 or transient 5xx/network errors
 */
export async function reconcileUnseenStoreRows(
  opts: UnseenReconcileOptions
): Promise<{ stats: UnseenReconcileStats; repairCandidates: BulkRefreshCandidateUpdate[] }> {
  const {
    supabase,
    rows,
    liveShopifyByHandle,
    activeOrigin,
    concurrency = 2,
    delayMs = 800,
    maxToCheck = null,
    logPrefix = 'Unseen Reconcile',
    onRowDone,
  } = opts;

  const stats: UnseenReconcileStats = {
    checked: 0,
    purged404: 0,
    deletedVariants: 0,
    deletedProducts: 0,
    repairedRedirects: 0,
    liveUpdated: 0,
    errors: 0,
  };
  const repairCandidates: BulkRefreshCandidateUpdate[] = [];

  if (rows.length === 0) return { stats, repairCandidates };

  const ordered = [...rows].sort((a, b) => {
    const tA = a.last_scraped_at ? new Date(a.last_scraped_at).getTime() : 0;
    const tB = b.last_scraped_at ? new Date(b.last_scraped_at).getTime() : 0;
    return tA - tB;
  });
  const targets = maxToCheck !== null && maxToCheck > 0 ? ordered.slice(0, maxToCheck) : ordered;

  let cursor = 0;

  async function purgeRow(row: PreloadedPriceRow) {
    const pRes = await purgeDiscontinuedOffer(supabase, {
      priceId: row.id,
      variantId: row.variant_id,
      storeId: row.store_id,
      reason: 'http_404_410',
    });
    if (pRes.purged) {
      stats.purged404++;
      if (pRes.deletedVariant) stats.deletedVariants++;
      if (pRes.deletedProduct) stats.deletedProducts++;
    } else {
      stats.errors++;
    }
  }

  // Fast browser-session verification for same-origin Shopify stores (bypasses Cloudflare 429 walls cleanly)
  // Cross-subdomain legacy `/product/` URLs (www.alfatah.com.pk) go directly to Node HEAD redirect resolver to avoid CORS/stalls
  const storeSlug = targets[0]?.store_slug;
  let activeTargets = targets;
  if (storeSlug === 'telemart' || storeSlug === 'al-fatah') {
    const originUrl = storeSlug === 'telemart' ? 'https://www.telex.pk' : 'https://alfatah.com.pk';
    const browserTargets =
      storeSlug === 'al-fatah'
        ? targets.filter((r) => /^https?:\/\/alfatah\.com\.pk\/products\//i.test(r.product_url))
        : targets;
    const fallbackRows: PreloadedPriceRow[] =
      storeSlug === 'al-fatah'
        ? targets.filter((r) => !/^https?:\/\/alfatah\.com\.pk\/products\//i.test(r.product_url))
        : [];
    let browser: any = null;
    try {
      if (browserTargets.length > 0) {
        const pw = await import('playwright');
        browser = await pw.chromium.launch({ headless: true });
        const ctx = await browser.newContext({ userAgent: BULK_BROWSER_USER_AGENT });
        const page = await ctx.newPage();
        await page.route('**/*', (r: any) =>
          ['image', 'stylesheet', 'font', 'media', 'script'].includes(r.request().resourceType())
            ? r.abort()
            : r.continue()
        );
        await page.goto(`${originUrl}/robots.txt`, { waitUntil: 'domcontentloaded', timeout: 25000 });

        const browserDelayMs = Math.min(delayMs, 320);
        const BATCH = 40;
        for (let i = 0; i < browserTargets.length; i += BATCH) {
          const chunk = browserTargets.slice(i, i + BATCH);
          const relPaths = chunk.map((r) => {
            try {
              const u = new URL(r.product_url);
              return `${u.pathname}${u.search}`;
            } catch {
              return r.product_url;
            }
          });

          const probeResults: Array<{ status: number; url: string; html?: string }> = await page.evaluate(
            async ({ paths, waitMs }: { paths: string[]; waitMs: number }) => {
              const out: Array<{ status: number; url: string; html?: string }> = [];
              for (const p of paths) {
                if (waitMs > 0) await new Promise((res) => setTimeout(res, waitMs));
                try {
                  const sig = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                    ? AbortSignal.timeout(12000)
                    : undefined;
                  let r = await fetch(p, { method: 'HEAD', redirect: 'follow', signal: sig });
                  if (r.status === 405 || r.status === 501) {
                    const sig2 = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                      ? AbortSignal.timeout(12000)
                      : undefined;
                    r = await fetch(p, { method: 'GET', redirect: 'follow', signal: sig2 });
                  }
                  if (r.status === 429) {
                    await new Promise((res) => setTimeout(res, 5000));
                    const sig3 = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                      ? AbortSignal.timeout(12000)
                      : undefined;
                    r = await fetch(p, { method: 'HEAD', redirect: 'follow', signal: sig3 });
                  }
                  out.push({ status: r.status, url: r.url || p });
                } catch {
                  out.push({ status: 0, url: p });
                }
              }
              return out;
            },
            { paths: relPaths, waitMs: browserDelayMs }
          );

          for (let k = 0; k < chunk.length; k++) {
            const row = chunk[k];
            const pr = probeResults[k];
            if (!pr || pr.status === 0) {
              fallbackRows.push(row);
              continue;
            }
            if (pr.status === 429 || pr.status >= 500) {
              stats.errors++;
              continue;
            }
            stats.checked++;

            if (pr.status === 404 || pr.status === 410) {
              await purgeRow(row);
              onRowDone?.(row.id);
              continue;
            }

            if (pr.status === 200) {
              const finalUrl = pr.url.startsWith('http') ? pr.url : `${originUrl}${pr.url}`;
              if (isDeadRedirectTarget(row.store_slug, row.product_url, finalUrl)) {
                await purgeRow(row);
                onRowDone?.(row.id);
                continue;
              }

              const fastRepair = buildShopifyRedirectRepairCandidate(row, finalUrl, liveShopifyByHandle, activeOrigin);
              if (fastRepair) {
                repairCandidates.push(fastRepair);
                stats.repairedRedirects++;
                onRowDone?.(row.id);
                continue;
              }

              const getPath = (() => {
                try {
                  const u = new URL(finalUrl);
                  return `${u.pathname}${u.search}`;
                } catch {
                  return relPaths[k];
                }
              })();
              const getRes: { status: number; url: string; html: string } = await page.evaluate(async (gp: string) => {
                try {
                  const sig = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                    ? AbortSignal.timeout(12000)
                    : undefined;
                  const r = await fetch(gp, { method: 'GET', redirect: 'follow', signal: sig });
                  return { status: r.status, url: r.url || gp, html: await r.text() };
                } catch {
                  return { status: 0, url: gp, html: '' };
                }
              }, getPath);

              if (getRes.status === 404 || getRes.status === 410 || isSoft404Html(getRes.html, getRes.url)) {
                await purgeRow(row);
                onRowDone?.(row.id);
                continue;
              }
              if (getRes.status === 200 && getRes.html) {
                const verifiedFinal = getRes.url.startsWith('http') ? getRes.url : `${originUrl}${getRes.url}`;
                const cand = extractCandidateFromHtml(row.store_slug, getRes.html, verifiedFinal, row);
                if (cand) {
                  repairCandidates.push(cand);
                  if (verifiedFinal !== row.product_url) stats.repairedRedirects++;
                  else stats.liveUpdated++;
                }
                onRowDone?.(row.id);
                continue;
              }
              fallbackRows.push(row);
            }
          }

          if ((i + chunk.length) % 120 === 0 || i + chunk.length >= browserTargets.length) {
            console.log(
              `  [${logPrefix}] ${Math.min(i + chunk.length, browserTargets.length)}/${browserTargets.length} | purged404=${stats.purged404}, repaired=${stats.repairedRedirects}, live=${stats.liveUpdated}, errors=${stats.errors}`
            );
          }
        }
        await browser.close();
      }
      if (fallbackRows.length === 0) {
        return { stats, repairCandidates };
      }
      console.log(`  [${logPrefix}] Running Node redirect fallback on ${fallbackRows.length} CORS/legacy rows...`);
      activeTargets = fallbackRows;
    } catch (pwErr: any) {
      if (browser) await browser.close().catch(() => {});
      console.warn(`[${logPrefix}] Playwright browser session unavailable (${pwErr?.message || pwErr}), using HTTP HEAD fallback.`);
    }
  }

  async function processSingleRow(row: PreloadedPriceRow) {
    // Follow safe redirects (up to 4 hops) using lightweight HEAD first so dead /collections/ redirects never download full HTML
    let currentUrl =
      row.store_slug === 'telemart'
        ? row.product_url.replace(/^https?:\/\/(?:www\.)?telemart\.pk/i, 'https://www.telex.pk')
        : row.product_url;
    for (let hop = 0; hop < 4; hop++) {
      if (delayMs > 0) await delay(delayMs + Math.floor(Math.random() * 150));

      const probe = await fetchManualRedirectWithBackoff(currentUrl, 'head');
      if (!probe) {
        stats.errors++;
        return;
      }
      if (hop === 0) stats.checked++;

      if (probe.status === 404 || probe.status === 410) {
        await purgeRow(row);
        onRowDone?.(row.id);
        return;
      }

      if (probe.status >= 300 && probe.status < 400 && probe.location) {
        let resolvedUrl = '';
        try {
          resolvedUrl = new URL(probe.location, currentUrl).toString();
        } catch {
          await purgeRow(row);
          onRowDone?.(row.id);
          return;
        }

        const expectedDomain = STORE_BASE_DOMAINS[row.store_slug];
        if (!expectedDomain || !isValidStoreDomain(resolvedUrl, expectedDomain)) {
          stats.errors++;
          return;
        }

        if (isDeadRedirectTarget(row.store_slug, row.product_url, resolvedUrl)) {
          await purgeRow(row);
          onRowDone?.(row.id);
          return;
        }

        // Fast-path: check Shopify handle in pre-fetched live /products.json map if handle changed cleanly
        const fastRepair = buildShopifyRedirectRepairCandidate(row, resolvedUrl, liveShopifyByHandle, activeOrigin);
        if (fastRepair) {
          repairCandidates.push(fastRepair);
          stats.repairedRedirects++;
          onRowDone?.(row.id);
          return;
        }

        currentUrl = resolvedUrl;
        continue;
      }

      if (probe.status === 200) {
        if (delayMs > 0) await delay(delayMs);
        const fullGet = await fetchManualRedirectWithBackoff(currentUrl, 'get');
        if (!fullGet) {
          stats.errors++;
          return;
        }
        if (fullGet.status === 404 || fullGet.status === 410 || isSoft404Html(fullGet.html, currentUrl)) {
          await purgeRow(row);
          onRowDone?.(row.id);
          return;
        }

        const cand = fullGet.status === 200 ? extractCandidateFromHtml(row.store_slug, fullGet.html, currentUrl, row) : null;
        if (cand) {
          repairCandidates.push(cand);
          if (hop > 0 || currentUrl !== row.product_url) stats.repairedRedirects++;
          else stats.liveUpdated++;
        }
        onRowDone?.(row.id);
        return;
      }

      stats.errors++;
      return;
    }

    stats.errors++;
  }

  let completed = 0;
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= activeTargets.length) break;
      await processSingleRow(activeTargets[idx]);
      completed++;
      if (completed % 100 === 0) {
        console.log(
          `  [${logPrefix}] ${completed}/${activeTargets.length} | purged404=${stats.purged404}, repaired=${stats.repairedRedirects}, live=${stats.liveUpdated}, errors=${stats.errors}`
        );
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, activeTargets.length)) }, () => worker())
  );

  return { stats, repairCandidates };
}
