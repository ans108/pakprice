/**
 * Increment 13 — Part 1: Full-Catalog Live Image Backfill
 *
 * Repairs every active `products` row (and `product_variants` row) whose
 * `image_url` is NULL, empty, or matches a dead/legacy pattern (such as
 * Al-Fatah's old `/wp-content/uploads/` URLs, legacy `telemart.pk/media/`,
 * `data:` URIs, or placeholder SVGs).
 *
 * Sources (strictly live HTTP 200 retailer URLs — zero fabrication):
 *   - Al-Fatah & Telemart: bulk Shopify `/products.json?limit=250` map + `/products/<handle>.js` fallback
 *   - Naheed: Typesense Cloud (`npk_livedefault-products`) + PDP `og:image` fallback
 *   - PriceOye & Shophive: PDP `og:image` / store media main image
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/backfill-missing-images.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/backfill-missing-images.ts --apply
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
import { delay } from '../utils/scraperUtils';
import {
  BULK_BROWSER_USER_AGENT,
  createBulkSupabaseClient,
  extractAlFatahSlug,
  extractTelemartHandleAndVariant,
  extractNaheedUrlKey,
  finalizeBulkRun,
} from '../utils/bulkRefreshHelpers';
import { fetchWithBackoff } from './crawl-checkpoint';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

interface TargetProduct {
  id: string;
  name: string;
  image_url: string | null;
  offers: Array<{ store_slug: string; product_url: string }>;
  badVariantIds: string[];
}

async function fetchShopifyImageMap(
  origin: string,
  label: string
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  let page = 1;
  while (page <= 80) {
    try {
      const res = await fetchWithBackoff<{ products?: any[] }>(
        `${origin}/products.json?limit=250&page=${page}`,
        {
          headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/json' },
          timeout: 20000,
          maxRetries: 4,
          baseBackoffMs: 2000,
        }
      );
      const products = Array.isArray(res.data?.products) ? res.data.products : [];
      if (products.length === 0) break;
      for (const raw of products) {
        const handle = String(raw?.handle || '').toLowerCase().trim();
        if (!handle) continue;
        const img = extractShopifyPrimaryImageUrl(raw);
        if (img && !isDeadOrLegacyImageUrl(img)) {
          map.set(handle, img);
        }
      }
      if (products.length < 250) break;
      page++;
      await delay(500);
    } catch (err: any) {
      console.warn(`[ImageBackfill] ${label} page ${page} stopped: ${err?.message || err}`);
      break;
    }
  }
  console.log(`[ImageBackfill] ${label} bulk Shopify map loaded: ${map.size.toLocaleString()} handles.`);
  return map;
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
      candidates.push(
        $('img[src*="naheed.pk/media/catalog/product/"]').first().attr('src')
      );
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

async function fetchNaheedTypesenseImage(
  scraper: NaheedScraper,
  urlKey: string,
  productName: string
): Promise<string | null> {
  const { node, apiKey, collection } = scraper.getTypesenseConfig();
  const tryQuery = async (params: Record<string, string>) => {
    const qs = new URLSearchParams({
      query_by: 'name',
      exclude_fields: 'vect3',
      per_page: '5',
      ...params,
    });
    const res = await axios.get(`https://${node}/collections/${collection}/documents/search?${qs.toString()}`, {
      headers: { 'X-TYPESENSE-API-KEY': apiKey, 'User-Agent': BULK_BROWSER_USER_AGENT },
      timeout: 10000,
    });
    return (res.data?.hits || []) as any[];
  };

  try {
    // 1. Exact url_key search first
    let hits = await tryQuery({ q: urlKey.replace(/-/g, ' ') });
    let doc = hits.find((h) => String(h?.document?.url_key || '').toLowerCase() === urlKey.toLowerCase())?.document;

    // 2. Fallback: exact product_name search (require strong normalized match so wrong model photos never slip in)
    if (!doc && productName) {
      hits = await tryQuery({ q: productName.slice(0, 100) });
      const targetNorm = productName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      doc = hits.find((h) => {
        const dName = String(h?.document?.name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        return dName === targetNorm || dName.startsWith(targetNorm.slice(0, 32));
      })?.document;
    }

    if (!doc) return null;
    const rawImg = doc.image_url || doc.small_image || scraper.extractProductFromTypesenseDoc(doc)?.imageUrl || null;
    if (rawImg && !isDeadOrLegacyImageUrl(rawImg)) {
      return sanitizeShopifyImageUrl(rawImg);
    }
    return null;
  } catch {
    return null;
  }
}

async function findBrokenProducts(supabase: any): Promise<TargetProduct[]> {
  const { data: stores } = await supabase.from('stores').select('id, slug');
  const storeSlugById = new Map<string, string>((stores || []).map((s: any) => [s.id, s.slug]));

  const PAGE = 1000;
  const targets = new Map<string, TargetProduct>();
  let lastId: string | null = null;
  while (true) {
    let q = supabase
      .from('products')
      .select('id, name, image_url')
      .eq('is_active', true)
      .order('id', { ascending: true })
      .limit(PAGE);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) throw error;
    const batch = data || [];
    for (const p of batch) {
      if (isDeadOrLegacyImageUrl(p.image_url)) {
        targets.set(p.id, {
          id: p.id,
          name: p.name || '',
          image_url: p.image_url ?? null,
          offers: [],
          badVariantIds: [],
        });
      }
    }
    if (batch.length < PAGE) break;
    lastId = batch[batch.length - 1].id;
  }

  if (targets.size === 0) return [];

  // Fetch offers & variants in bounded batches for target products only
  const targetIds = Array.from(targets.keys());
  for (let i = 0; i < targetIds.length; i += 100) {
    const chunk = targetIds.slice(i, i + 100);
    const { data: varRows } = await supabase
      .from('product_variants')
      .select('id, product_id, image_url, prices(store_id, product_url)')
      .in('product_id', chunk)
      .eq('is_active', true);

    for (const v of varRows || []) {
      const target = targets.get(v.product_id);
      if (!target) continue;
      if (isDeadOrLegacyImageUrl(v.image_url)) {
        target.badVariantIds.push(v.id);
      }
      for (const pr of v.prices || []) {
        const slug = storeSlugById.get(pr.store_id) || '';
        if (slug && pr.product_url) {
          target.offers.push({ store_slug: slug, product_url: pr.product_url });
        }
      }
    }
  }

  return Array.from(targets.values());
}

async function main() {
  const apply = process.argv.includes('--apply');
  const supabase = createBulkSupabaseClient();
  console.log(`=== Increment 13 Full-Catalog Live Image Backfill | mode=${apply ? 'APPLY' : 'DRY-RUN'} ===\n`);

  const targets = await findBrokenProducts(supabase);
  console.log(`Found ${targets.length} active products with missing/legacy/dead image_url.`);

  const beforeByStore: Record<string, number> = {};
  const needsAlFatah = targets.some((t) => t.offers.some((o) => o.store_slug === 'al-fatah'));
  const needsTelemart = targets.some((t) => t.offers.some((o) => o.store_slug === 'telemart'));
  for (const t of targets) {
    const primaryStore = t.offers[0]?.store_slug || 'no_offer';
    beforeByStore[primaryStore] = (beforeByStore[primaryStore] || 0) + 1;
  }
  console.log('Before by primary store:', beforeByStore);

  if (targets.length === 0) return;

  const [afMap, tmMap] = await Promise.all([
    needsAlFatah ? fetchShopifyImageMap('https://alfatah.com.pk', 'Al-Fatah') : Promise.resolve(new Map<string, string>()),
    needsTelemart ? fetchShopifyImageMap('https://www.telemart.pk', 'Telemart') : Promise.resolve(new Map<string, string>()),
  ]);
  const naheedScraper = new NaheedScraper();

  const repairedByStore: Record<string, number> = {};
  const unresolved: Array<{ name: string; store: string; url: string }> = [];
  const updates: Array<{ id: string; badVariantIds: string[]; imageUrl: string; store: string; name: string }> = [];

  const CONC = 6;
  for (let i = 0; i < targets.length; i += CONC) {
    const wave = targets.slice(i, i + CONC);
    await Promise.all(
      wave.map(async (t) => {
        let resolvedUrl: string | null = null;
        let resolvedStore = '';

        for (const off of t.offers) {
          if (off.store_slug === 'al-fatah') {
            const slug = extractAlFatahSlug(off.product_url);
            if (slug && afMap.has(slug)) {
              resolvedUrl = afMap.get(slug)!;
              resolvedStore = 'al-fatah';
              break;
            }
            if (slug) {
              resolvedUrl = await fetchShopifySingleJsImage('https://alfatah.com.pk', slug);
              if (resolvedUrl) {
                resolvedStore = 'al-fatah';
                break;
              }
            }
            resolvedUrl = await fetchOgOrStoreImage(off.product_url, 'al-fatah');
            if (resolvedUrl) {
              resolvedStore = 'al-fatah';
              break;
            }
          } else if (off.store_slug === 'telemart') {
            const { handle } = extractTelemartHandleAndVariant(off.product_url);
            if (handle && tmMap.has(handle)) {
              resolvedUrl = tmMap.get(handle)!;
              resolvedStore = 'telemart';
              break;
            }
            if (handle) {
              resolvedUrl = await fetchShopifySingleJsImage('https://www.telemart.pk', handle);
              if (resolvedUrl) {
                resolvedStore = 'telemart';
                break;
              }
            }
            resolvedUrl = await fetchOgOrStoreImage(off.product_url, 'telemart');
            if (resolvedUrl) {
              resolvedStore = 'telemart';
              break;
            }
          } else if (off.store_slug === 'naheed') {
            const uk = extractNaheedUrlKey(off.product_url);
            resolvedUrl = await fetchNaheedTypesenseImage(naheedScraper, uk || '', t.name);
            if (resolvedUrl) {
              resolvedStore = 'naheed';
              break;
            }
            resolvedUrl = await fetchOgOrStoreImage(off.product_url, 'naheed');
            if (resolvedUrl) {
              resolvedStore = 'naheed';
              break;
            }
          } else {
            resolvedUrl = await fetchOgOrStoreImage(off.product_url, off.store_slug);
            if (resolvedUrl) {
              resolvedStore = off.store_slug;
              break;
            }
          }
        }

        if (resolvedUrl) {
          repairedByStore[resolvedStore] = (repairedByStore[resolvedStore] || 0) + 1;
          updates.push({
            id: t.id,
            badVariantIds: t.badVariantIds,
            imageUrl: resolvedUrl,
            store: resolvedStore,
            name: t.name,
          });
        } else {
          unresolved.push({
            name: t.name,
            store: t.offers[0]?.store_slug || 'none',
            url: t.offers[0]?.product_url || '',
          });
        }
      })
    );
  }

  console.log(`\nResolved live images: ${updates.length} / ${targets.length}`);
  console.log('Repaired by store:', repairedByStore);
  console.log(`Unresolved: ${unresolved.length}`);
  if (unresolved.length > 0) {
    console.log('Sample unresolved:', unresolved.slice(0, 10));
  }

  for (const term of ['65C6K', 'HDF 405', 'DW 7200', 'SA 550']) {
    const hits = updates.filter((u) => u.name.toLowerCase().includes(term.toLowerCase()));
    if (hits.length > 0) {
      console.log(`  [Screenshot Check "${term}"]`, hits.map((h) => ({ name: h.name, imageUrl: h.imageUrl })));
    }
  }

  if (!apply) {
    console.log('\n[DRY-RUN] Zero DB writes made.');
    return;
  }

  const nowIso = new Date().toISOString();
  let prodUpdated = 0;
  let varUpdated = 0;
  for (let i = 0; i < updates.length; i += 15) {
    const wave = updates.slice(i, i + 15);
    await Promise.all(
      wave.map(async (u) => {
        const { error } = await supabase
          .from('products')
          .update({ image_url: u.imageUrl, updated_at: nowIso })
          .eq('id', u.id);
        if (!error) prodUpdated++;
        if (u.badVariantIds.length > 0) {
          const { error: ve } = await supabase
            .from('product_variants')
            .update({ image_url: u.imageUrl })
            .in('id', u.badVariantIds);
          if (!ve) varUpdated += u.badVariantIds.length;
        }
      })
    );
  }

  const dbStats = await finalizeBulkRun(supabase, 'Image Backfill 13');
  console.log('\n=== Image Backfill Complete ===');
  console.log(
    JSON.stringify(
      {
        beforeTotal: targets.length,
        beforeByStore,
        productsUpdated: prodUpdated,
        variantsUpdated: varUpdated,
        repairedByStore,
        remainingUnresolved: unresolved.length,
        databaseMb: dbStats?.databaseMb ?? null,
      },
      null,
      2
    )
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Image Backfill Failed]', err);
    process.exit(1);
  });
