/**
 * Live HTTP Image Liveness Audit & Repair Script
 *
 * Verifies product & variant image URLs with HTTP HEAD (falling back to GET
 * with Range: bytes=0-0 when a CDN rejects HEAD), using realistic browser
 * headers and NO Referer header. Requires HTTP 200/206 + Content-Type image/*.
 *
 * Actions on confirmed dead URLs (404/410/non-image/network failure):
 *   - Prunes dead URLs from `product_variants.image_url` (sets NULL)
 *   - Prunes dead URLs from `products.gallery_images` (if column exists)
 *   - Repairs dead/null `products.image_url` by promoting a verified live
 *     sibling-variant image first, else re-fetching the live retailer PDP
 *     (Shopify .js / Naheed Typesense / og:image / store selector) and
 *     verifying the replacement returns HTTP 200/206 image/* before saving.
 *
 * Flags:
 *   --multi-store       Scan all active multi-store products (>= 2 stores)
 *   --all               Scan all active products
 *   --limit N           Cap products scanned in this run
 *   --slug=<slug>       Check a single product slug
 *   --dry-run           Report dead/repaired counts without writing to DB
 *   --apply             Persist repairs/pruning (default when --dry-run omitted)
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/repair-broken-images.ts --multi-store
 *   npx tsx apps/scraper/src/scripts/repair-broken-images.ts --multi-store --limit 500
 *   npx tsx apps/scraper/src/scripts/repair-broken-images.ts --slug=tcl-tcl-43-43t6d-smart-4k-qled-tv-7pto
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import * as cheerio from 'cheerio';
import {
  isDeadOrLegacyImageUrl,
  extractShopifyPrimaryImageUrl,
  sanitizeShopifyImageUrl,
} from '@pakprice/shared';
import { NaheedScraper } from '../scrapers/stores/NaheedScraper';
import {
  BULK_BROWSER_USER_AGENT,
  createBulkSupabaseClient,
  extractAlFatahSlug,
  extractTelemartHandleAndVariant,
  extractNaheedUrlKey,
  finalizeBulkRun,
} from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const PROBE_CONCURRENCY = 16;
const PROBE_TIMEOUT_MS = 7000;

interface ProbeResult {
  url: string;
  ok: boolean;
  status: number | null;
  contentType: string;
  reason?: string;
}

interface CandidateVariant {
  id: string;
  image_url: string | null;
  prices: Array<{ store_slug: string; product_url: string; in_stock: boolean }>;
}

interface CandidateProduct {
  id: string;
  name: string;
  slug: string;
  image_url: string | null;
  gallery_images?: string[] | null;
  variants: CandidateVariant[];
}

const probeCache = new Map<string, ProbeResult>();
const hostFailureStats = new Map<string, { total: number; statuses: Record<string, number> }>();

function recordFailure(url: string, status: number | null, reason: string) {
  let host = 'invalid';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    // keep 'invalid'
  }
  const entry = hostFailureStats.get(host) || { total: 0, statuses: {} };
  entry.total++;
  const key = status !== null ? String(status) : reason;
  entry.statuses[key] = (entry.statuses[key] || 0) + 1;
  hostFailureStats.set(host, entry);
}

function isImageContentType(raw: unknown): boolean {
  return String(raw || '').toLowerCase().trim().startsWith('image/');
}

async function checkImageUrlLive(rawUrl: string): Promise<ProbeResult> {
  const url = (rawUrl || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    return { url, ok: false, status: null, contentType: '', reason: 'invalid_url' };
  }
  const cached = probeCache.get(url);
  if (cached) return cached;

  const baseHeaders: Record<string, string> = {
    'User-Agent': BULK_BROWSER_USER_AGENT,
    Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
  };

  let result: ProbeResult;
  try {
    const headRes = await axios.head(url, {
      headers: baseHeaders,
      timeout: PROBE_TIMEOUT_MS,
      maxRedirects: 5,
      validateStatus: () => true,
    });
    const ct = String(headRes.headers?.['content-type'] || '');
    if ((headRes.status === 200 || headRes.status === 206) && isImageContentType(ct)) {
      result = { url, ok: true, status: headRes.status, contentType: ct };
      probeCache.set(url, result);
      return result;
    }

    // If HEAD succeeded with a non-image 404/410, still verify with Range GET only when status could be a HEAD rejection
    const maybeHeadRejected =
      headRes.status === 400 ||
      headRes.status === 403 ||
      headRes.status === 405 ||
      headRes.status === 406 ||
      headRes.status === 501 ||
      (headRes.status === 200 && !ct);

    if (!maybeHeadRejected) {
      result = {
        url,
        ok: false,
        status: headRes.status,
        contentType: ct,
        reason: headRes.status === 200 ? 'non_image_content_type' : `http_${headRes.status}`,
      };
      probeCache.set(url, result);
      return result;
    }
  } catch {
    // Fall through to Range GET
  }

  try {
    const getRes = await axios.get(url, {
      headers: { ...baseHeaders, Range: 'bytes=0-0' },
      responseType: 'arraybuffer',
      timeout: PROBE_TIMEOUT_MS,
      maxRedirects: 5,
      validateStatus: () => true,
    });
    const ct = String(getRes.headers?.['content-type'] || '');
    if ((getRes.status === 200 || getRes.status === 206) && isImageContentType(ct)) {
      result = { url, ok: true, status: getRes.status, contentType: ct };
    } else {
      result = {
        url,
        ok: false,
        status: getRes.status,
        contentType: ct,
        reason:
          getRes.status === 200 || getRes.status === 206
            ? 'non_image_content_type'
            : `http_${getRes.status}`,
      };
    }
  } catch (err: any) {
    result = {
      url,
      ok: false,
      status: null,
      contentType: '',
      reason: err?.code || 'network_error',
    };
  }

  probeCache.set(url, result);
  return result;
}

async function fetchShopifySingleJsImage(origin: string, handle: string): Promise<string | null> {
  try {
    const res = await axios.get(`${origin}/products/${encodeURIComponent(handle)}.js`, {
      headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/json' },
      timeout: 10000,
    });
    const img = extractShopifyPrimaryImageUrl(res.data);
    return img && !isDeadOrLegacyImageUrl(img) ? img : null;
  } catch {
    return null;
  }
}

async function fetchNaheedTypesenseImage(scraper: NaheedScraper, urlKey: string): Promise<string | null> {
  try {
    const { node, apiKey, collection } = scraper.getTypesenseConfig();
    const qs = new URLSearchParams({
      q: '*',
      query_by: 'name',
      filter_by: `url_key:=\`${urlKey.replace(/`/g, '')}\``,
      exclude_fields: 'vect3',
      per_page: '3',
    });
    const res = await axios.get(`https://${node}/collections/${collection}/documents/search?${qs.toString()}`, {
      headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, 'x-typesense-api-key': apiKey },
      timeout: 10000,
    });
    const doc = res.data?.hits?.[0]?.document;
    const raw = doc?.image_url || doc?.image || doc?.thumbnail_url || null;
    const clean = sanitizeShopifyImageUrl(raw);
    return clean && !isDeadOrLegacyImageUrl(clean) ? clean : null;
  } catch {
    return null;
  }
}

async function fetchOgOrStoreImage(url: string, storeSlug: string): Promise<string | null> {
  try {
    const res = await axios.get(url, {
      headers: {
        'User-Agent': BULK_BROWSER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      timeout: 12000,
      maxRedirects: 5,
    });
    if (res.status !== 200 || typeof res.data !== 'string') return null;
    const $ = cheerio.load(res.data);

    const candidates: Array<string | undefined> = [
      $('meta[property="og:image"]').attr('content'),
      $('meta[property="og:image:secure_url"]').attr('content'),
      $('meta[name="twitter:image"]').attr('content'),
    ];
    if (storeSlug === 'priceoye') {
      candidates.push(
        $('img[src*="images.priceoye.pk"]').first().attr('src'),
        $('.product-image img').first().attr('src')
      );
    } else if (storeSlug === 'shophive') {
      candidates.push(
        $('.gallery-placeholder img').first().attr('src'),
        $('img[src*="/media/catalog/product/"]').first().attr('src')
      );
    } else if (storeSlug === 'naheed') {
      candidates.push($('img[src*="naheed.pk/media/catalog/product/"]').first().attr('src'));
    }

    for (const c of candidates) {
      const clean = sanitizeShopifyImageUrl(c);
      if (clean && !isDeadOrLegacyImageUrl(clean)) return clean;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchReplacementImage(
  offers: Array<{ store_slug: string; product_url: string; in_stock: boolean }>,
  naheedScraper: NaheedScraper
): Promise<string | null> {
  // Prefer in-stock offers and non-hotlink CDNs first
  const ranked = [...offers].sort((a, b) => {
    if (a.in_stock !== b.in_stock) return a.in_stock ? -1 : 1;
    const pref = (s: string) => (s === 'priceoye' ? 0 : s === 'telemart' ? 1 : s === 'al-fatah' ? 2 : s === 'naheed' ? 3 : 4);
    return pref(a.store_slug) - pref(b.store_slug);
  });

  for (const offer of ranked) {
    let candidate: string | null = null;
    if (offer.store_slug === 'al-fatah') {
      const handle = extractAlFatahSlug(offer.product_url);
      if (handle) candidate = await fetchShopifySingleJsImage('https://alfatah.com.pk', handle);
    } else if (offer.store_slug === 'telemart') {
      const parsed = extractTelemartHandleAndVariant(offer.product_url);
      if (parsed?.handle) candidate = await fetchShopifySingleJsImage('https://www.telemart.pk', parsed.handle);
    } else if (offer.store_slug === 'naheed') {
      const uk = extractNaheedUrlKey(offer.product_url);
      if (uk) candidate = await fetchNaheedTypesenseImage(naheedScraper, uk);
    }
    if (!candidate) {
      candidate = await fetchOgOrStoreImage(offer.product_url, offer.store_slug);
    }
    if (candidate) {
      const check = await checkImageUrlLive(candidate);
      if (check.ok) return candidate;
    }
  }
  return null;
}

async function fetchPaged<T>(supabase: any, table: string, cols: string, filter?: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  let lastId: string | null = null;
  while (true) {
    let q = supabase.from(table).select(cols).order('id', { ascending: true }).limit(1000);
    if (filter) q = filter(q);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) throw new Error(`fetchPaged(${table}): ${error.message}`);
    const batch = (data as T[]) || [];
    out.push(...batch);
    if (batch.length < 1000) break;
    lastId = (batch[batch.length - 1] as any).id;
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const multiStoreOnly = args.includes('--multi-store');
  const scanAll = args.includes('--all');
  const slugArg = args.find((a) => a.startsWith('--slug='))?.slice(7).trim() || null;
  const limitIdx = args.indexOf('--limit');
  const limitArg =
    limitIdx >= 0 && args[limitIdx + 1]
      ? Math.max(1, parseInt(args[limitIdx + 1], 10) || 0)
      : (() => {
          const eq = args.find((a) => a.startsWith('--limit='));
          return eq ? Math.max(1, parseInt(eq.slice(8), 10) || 0) : 0;
        })();

  const supabase = createBulkSupabaseClient();
  const naheedScraper = new NaheedScraper();

  console.log(
    `=== Live HTTP Image Liveness Audit & Repair | mode=${dryRun ? 'DRY-RUN' : 'APPLY'} | ` +
      `scope=${slugArg ? `slug:${slugArg}` : multiStoreOnly ? 'multi-store' : scanAll ? 'all' : 'multi-store+missing'}` +
      `${limitArg > 0 ? ` | limit=${limitArg}` : ''} ===\n`
  );

  // Detect optional gallery_images column safely
  const galleryProbe = await supabase.from('products').select('gallery_images').limit(1);
  const hasGalleryColumn = !galleryProbe.error;
  console.log(`Schema check: products.gallery_images column present = ${hasGalleryColumn}`);

  const prodCols = hasGalleryColumn ? 'id, name, slug, image_url, gallery_images' : 'id, name, slug, image_url';
  const [storeRows, rawProducts, rawVariants, rawPrices] = await Promise.all([
    supabase.from('stores').select('id, slug'),
    slugArg
      ? supabase.from('products').select(prodCols).eq('slug', slugArg).then((r: any) => r.data || [])
      : fetchPaged<any>(supabase, 'products', prodCols, (q) => q.eq('is_active', true)),
    slugArg
      ? Promise.resolve([])
      : fetchPaged<any>(supabase, 'product_variants', 'id, product_id, image_url', (q) => q.eq('is_active', true)),
    slugArg ? Promise.resolve([]) : fetchPaged<any>(supabase, 'prices', 'id, variant_id, store_id, product_url, in_stock'),
  ]);

  const storeSlugById = new Map<string, string>((storeRows.data || []).map((s: any) => [s.id, s.slug]));
  const prodById = new Map<string, CandidateProduct>();
  for (const p of rawProducts) {
    prodById.set(p.id, {
      id: p.id,
      name: p.name,
      slug: p.slug,
      image_url: p.image_url ?? null,
      gallery_images: hasGalleryColumn && Array.isArray(p.gallery_images) ? p.gallery_images : undefined,
      variants: [],
    });
  }

  let varList = rawVariants;
  let priceList = rawPrices;
  if (slugArg && rawProducts.length > 0) {
    const pid = rawProducts[0].id;
    const vr = await supabase.from('product_variants').select('id, product_id, image_url').eq('product_id', pid).eq('is_active', true);
    varList = vr.data || [];
    const vids = varList.map((v: any) => v.id);
    if (vids.length > 0) {
      const pr = await supabase.from('prices').select('id, variant_id, store_id, product_url, in_stock').in('variant_id', vids);
      priceList = pr.data || [];
    }
  }

  const varById = new Map<string, CandidateVariant>();
  for (const v of varList) {
    const parent = prodById.get(v.product_id);
    if (!parent) continue;
    const cv: CandidateVariant = { id: v.id, image_url: v.image_url ?? null, prices: [] };
    varById.set(cv.id, cv);
    parent.variants.push(cv);
  }
  for (const pr of priceList) {
    const v = varById.get(pr.variant_id);
    if (!v) continue;
    v.prices.push({
      store_slug: storeSlugById.get(pr.store_id) || 'unknown',
      product_url: pr.product_url || '',
      in_stock: Boolean(pr.in_stock),
    });
  }

  let candidates = Array.from(prodById.values());
  if (!slugArg && !scanAll) {
    candidates = candidates.filter((p) => {
      const stores = new Set<string>();
      for (const v of p.variants) for (const o of v.prices) stores.add(o.store_slug);
      const missingOrLegacy = !p.image_url || isDeadOrLegacyImageUrl(p.image_url);
      if (multiStoreOnly) {
        return stores.size >= 2 || missingOrLegacy;
      }
      return stores.size >= 2 || missingOrLegacy;
    });
  }

  // Prioritize missing/legacy products first when --limit is set
  candidates.sort((a, b) => {
    const aBad = !a.image_url || isDeadOrLegacyImageUrl(a.image_url) ? 0 : 1;
    const bBad = !b.image_url || isDeadOrLegacyImageUrl(b.image_url) ? 0 : 1;
    if (aBad !== bBad) return aBad - bBad;
    const aStores = new Set(a.variants.flatMap((v) => v.prices.map((o) => o.store_slug))).size;
    const bStores = new Set(b.variants.flatMap((v) => v.prices.map((o) => o.store_slug))).size;
    return bStores - aStores;
  });

  if (limitArg > 0 && candidates.length > limitArg) {
    candidates = candidates.slice(0, limitArg);
  }

  console.log(`Candidates selected for HTTP liveness scan: ${candidates.length.toLocaleString()}`);

  // Collect all unique URLs to probe in parallel first (deduplicated!)
  const urlsToProbe = new Set<string>();
  for (const p of candidates) {
    if (p.image_url && /^https?:\/\//i.test(p.image_url)) urlsToProbe.add(p.image_url.trim());
    for (const g of p.gallery_images || []) {
      if (g && /^https?:\/\//i.test(g)) urlsToProbe.add(g.trim());
    }
    for (const v of p.variants) {
      if (v.image_url && /^https?:\/\//i.test(v.image_url)) urlsToProbe.add(v.image_url.trim());
    }
  }

  const urlList = Array.from(urlsToProbe);
  console.log(`Unique image URLs to probe (concurrency=${PROBE_CONCURRENCY}): ${urlList.length.toLocaleString()}`);

  let probed = 0;
  let liveCount = 0;
  let deadCount = 0;
  let idx = 0;

  async function probeWorker() {
    while (true) {
      const i = idx++;
      if (i >= urlList.length) break;
      const u = urlList[i];
      const res = await checkImageUrlLive(u);
      probed++;
      if (res.ok) liveCount++;
      else {
        deadCount++;
        recordFailure(u, res.status, res.reason || 'failed');
      }
      if (probed % 500 === 0 || probed === urlList.length) {
        console.log(`  [Probe] ${probed}/${urlList.length} | live=${liveCount} dead=${deadCount}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, Math.max(1, urlList.length)) }, () => probeWorker()));

  if (slugArg && candidates.length === 1) {
    const p = candidates[0];
    console.log(`\nSingle-slug report for "${p.slug}":`);
    console.log(`  primary image_url: ${p.image_url} -> ${p.image_url ? JSON.stringify(probeCache.get(p.image_url.trim())) : 'NULL'}`);
    for (const v of p.variants) {
      console.log(`  variant ${v.id} image_url: ${v.image_url} -> ${v.image_url ? JSON.stringify(probeCache.get(v.image_url.trim())) : 'NULL'}`);
    }
  }

  // Repair dead primary images & prune dead variant/gallery URLs
  let primaryDead = 0;
  let primaryRepairedFromSibling = 0;
  let primaryRepairedFromStore = 0;
  let primaryUnresolved = 0;
  let deadVariantThumbnailsPruned = 0;
  let deadGalleryEntriesPruned = 0;
  const sampleFailures: Array<{ slug: string; url: string; reason: string }> = [];

  for (const p of candidates) {
    const allOffers = p.variants.flatMap((v) => v.prices);

    // 1. Prune dead variant thumbnails
    const liveVariantUrls: string[] = [];
    for (const v of p.variants) {
      if (!v.image_url) continue;
      const trimUrl = v.image_url.trim();
      const pr = probeCache.get(trimUrl);
      const isBad = isDeadOrLegacyImageUrl(trimUrl) || (pr && !pr.ok);
      if (isBad) {
        deadVariantThumbnailsPruned++;
        if (sampleFailures.length < 20) {
          sampleFailures.push({ slug: p.slug, url: trimUrl, reason: pr?.reason || 'legacy_pattern' });
        }
        if (!dryRun) {
          await supabase.from('product_variants').update({ image_url: null }).eq('id', v.id);
        }
        v.image_url = null;
      } else {
        liveVariantUrls.push(trimUrl);
      }
    }

    // 2. Prune dead gallery_images entries if column exists
    if (hasGalleryColumn && Array.isArray(p.gallery_images) && p.gallery_images.length > 0) {
      const kept = p.gallery_images.filter((g) => {
        if (!g || !/^https?:\/\//i.test(g) || isDeadOrLegacyImageUrl(g)) return false;
        const pr = probeCache.get(g.trim());
        return pr ? pr.ok : true;
      });
      if (kept.length !== p.gallery_images.length) {
        deadGalleryEntriesPruned += p.gallery_images.length - kept.length;
        if (!dryRun) {
          await supabase.from('products').update({ gallery_images: kept }).eq('id', p.id);
        }
      }
    }

    // 3. Check & repair primary product image_url
    const curPrimary = p.image_url?.trim() || '';
    const primaryProbe = curPrimary ? probeCache.get(curPrimary) : undefined;
    const isPrimaryBad = !curPrimary || isDeadOrLegacyImageUrl(curPrimary) || (primaryProbe && !primaryProbe.ok);

    if (isPrimaryBad) {
      primaryDead++;
      if (curPrimary && sampleFailures.length < 20) {
        sampleFailures.push({ slug: p.slug, url: curPrimary, reason: primaryProbe?.reason || 'legacy_or_null' });
      }

      let replacement: string | null = liveVariantUrls[0] || null;
      let source: 'sibling' | 'store' | null = replacement ? 'sibling' : null;

      if (!replacement && allOffers.length > 0) {
        replacement = await fetchReplacementImage(allOffers, naheedScraper);
        if (replacement) source = 'store';
      }

      if (replacement) {
        if (source === 'sibling') primaryRepairedFromSibling++;
        else primaryRepairedFromStore++;
        if (!dryRun) {
          await supabase
            .from('products')
            .update({ image_url: replacement, updated_at: new Date().toISOString() })
            .eq('id', p.id);
        }
      } else {
        primaryUnresolved++;
      }
    }
  }

  const repairedTotal = primaryRepairedFromSibling + primaryRepairedFromStore;
  if (!dryRun && repairedTotal > 0) {
    await finalizeBulkRun(supabase, 'Image Liveness Repair');
  }

  const failureBreakdown = Object.fromEntries(
    Array.from(hostFailureStats.entries()).sort((a, b) => b[1].total - a[1].total)
  );

  console.log('\n=== Image Liveness Audit & Repair Summary ===');
  console.log(
    JSON.stringify(
      {
        mode: dryRun ? 'DRY-RUN' : 'APPLY',
        productsScanned: candidates.length,
        uniqueUrlsProbed: urlList.length,
        liveUrls: liveCount,
        deadUrls: deadCount,
        hasGalleryColumn,
        primaryDeadOrMissing: primaryDead,
        primaryRepairedFromSibling,
        primaryRepairedFromStore,
        primaryRepairedTotal: repairedTotal,
        primaryUnresolved,
        deadVariantThumbnailsPruned,
        deadGalleryEntriesPruned,
        failureBreakdownByHost: failureBreakdown,
        sampleFailures,
      },
      null,
      2
    )
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[repair-broken-images failed]', err);
    process.exit(1);
  });
