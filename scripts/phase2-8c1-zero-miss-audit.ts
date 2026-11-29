/**
 * Increment 8C.1 — Phase 2: Zero-Miss Sitemap + Category Diff Audit & Backfill
 * Targets: PriceOye, Shophive, Telemart (100% Zero-Fabrication, 380 MB Guardrail, Strict Matcher Thresholds)
 *
 * Usage:
 *   npx tsx scripts/phase2-8c1-zero-miss-audit.ts [--store=priceoye|shophive|telemart|all] [--a08-only]
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import * as cheerio from 'cheerio';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { extractRamFromTitle, extractStorageFromTitle } from '@pakprice/shared';
import { PriceOyeScraper } from '../apps/scraper/src/scrapers/stores/PriceOyeScraper';
import { ShophiveScraper } from '../apps/scraper/src/scrapers/stores/ShophiveScraper';
import { TelemartScraper } from '../apps/scraper/src/scrapers/stores/TelemartScraper';
import { createIndexedIngestionService, resolveCanonicalCategorySlug } from './lib/indexed-ingestion';
import {
  enforceDbStorageGuardrail,
  fetchWithBackoff,
  loadCrawlCheckpoint,
  saveCrawlCheckpoint,
} from '../apps/scraper/src/scripts/crawl-checkpoint';
import {
  USER_AGENT,
  getExistingStoreOfferUrls,
  getStoreOfferCount,
  loadCatalogMeta,
  resolveBrandName,
  sleep,
} from './lib/ingest-helpers';
import {
  PoliteRateGate,
  ShardLockManager,
  ingestShardedItem,
  interleaveByShard,
  normalizeUrlDedupKey,
} from './lib/batch-runner';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

interface StoreGapAudit {
  store: string;
  discoveredSourceTotal: number;
  inDbBefore: number;
  missingGapTested: number;
  ingestedNewOrRestored: number;
  inDbAfter: number;
  exclusions: Record<string, number>;
  startedAt: string;
  finishedAt?: string;
}

const REPORT_PATH = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/8c1-gap-report.json');

const PRICEOYE_EXCLUDED_ROOTS = new Set([
  'store', 'sale', 'login', 'orders', 'account', 'search', 'blog', 'psl',
  'daraz', 'goto', 'homeshopping', 'hummart', 'ishopping', 'mega', 'metro',
  'mi', 'mygerrys', 'myshop', 'shophive', 'symbios', 'telemart', 'vmart', 'yayvo',
]);

function mapPriceOyeCategoryHint(catSlug: string): string {
  const s = (catSlug || '').toLowerCase();
  if (s === 'mobiles') return 'mobiles';
  if (s === 'tablets') return 'tablets';
  if (s === 'laptops') return 'laptops';
  if (s === 'smart-watches') return 'smart-watches';
  if (s.includes('earbud') || s.includes('speaker')) return 'headphones-audio';
  if (s.includes('power-bank') || s.includes('charger') || s.includes('cable') || s.includes('accessor')) {
    return 'computer-accessories';
  }
  if (s === 'ac') return 'air-conditioners';
  if (s === 'refrigerators') return 'refrigerators';
  if (s.includes('led-tv')) return 'tvs';
  if (s.includes('bike') || s.includes('motorcycle')) return 'sports-fitness';
  return 'home-appliances';
}

function mapShophivePathToCategory(catPath: string): string {
  const p = catPath.toLowerCase();
  if (p.includes('mobile') || p.includes('iphone')) return 'mobiles';
  if (p.includes('laptop') || p.includes('macbook') || p.includes('/mac')) return 'laptops';
  if (p.includes('tablet') || p.includes('ipad')) return 'tablets';
  if (p.includes('watch')) return 'smart-watches';
  if (p.includes('/tv') || p.includes('television')) return 'tvs';
  if (p.includes('audio') || p.includes('earbud') || p.includes('speaker') || p.includes('airpod')) {
    return 'headphones-audio';
  }
  if (p.includes('video-games') || p.includes('gaming')) return 'gaming-consoles';
  if (p.includes('camera')) return 'cameras';
  if (p.includes('printer') || p.includes('scanner') || p.includes('office')) return 'printers';
  if (p.includes('network')) return 'networking';
  if (p.includes('monitor')) return 'monitors';
  if (p.includes('scooter') || p.includes('fitness')) return 'sports-fitness';
  if (p.includes('appliance')) return 'home-appliances';
  return 'electronics';
}

function extractPhysicalSizeToken(title: string): string | null {
  const m = title.match(/\b(\d{2}(?:\.\d)?\s*(?:mm|inch|inches|in|"))\b/i);
  return m ? m[1].replace(/\s+/g, '').toLowerCase() : null;
}

function extractVariantsFromShopifyProduct(raw: any, scraper: TelemartScraper, activeOrigin: string): any[] {
  const variants: any[] = raw?.variants || [];
  if (variants.length <= 1) {
    const single = scraper.extractFromShopifyProduct(raw, activeOrigin);
    return single ? [single] : [];
  }

  const tierMap = new Map<string, any>();
  const baseRam = extractRamFromTitle(raw.title || '');
  const baseStorage = extractStorageFromTitle(raw.title || '');
  const baseSize = extractPhysicalSizeToken(raw.title || '');

  for (const v of variants) {
    const vTitle = `${v.title || ''} ${v.option1 || ''} ${v.option2 || ''} ${v.option3 || ''}`.trim();
    const ram = extractRamFromTitle(vTitle) ?? baseRam;
    const storage = extractStorageFromTitle(vTitle) ?? baseStorage;
    const size = extractPhysicalSizeToken(vTitle) ?? baseSize;
    const key = `${ram ?? 'null'}:${storage ?? 'null'}:${size ?? 'null'}`;

    const price = typeof v.price === 'string' ? parseFloat(v.price) : v.price;
    if (!price || !Number.isFinite(price) || price <= 0) continue;

    const prev = tierMap.get(key);
    const vAvailable = v.available !== false;
    if (!prev || (!prev.available && vAvailable) || (prev.available === vAvailable && price < prev.priceNum)) {
      tierMap.set(key, { variant: v, ram, storage, size, priceNum: price, available: vAvailable });
    }
  }

  if (tierMap.size <= 1) {
    const single = scraper.extractFromShopifyProduct(raw, activeOrigin);
    return single ? [single] : [];
  }

  const results: any[] = [];
  for (const [, entry] of tierMap.entries()) {
    const cloneRaw = { ...raw, id: entry.variant.id, variants: [entry.variant] };
    const baseItem = scraper.extractFromShopifyProduct(cloneRaw, activeOrigin);
    if (baseItem) {
      baseItem.ramGb = entry.ram;
      baseItem.storageGb = entry.storage;
      baseItem.sourceUrl = `${activeOrigin}/products/${raw.handle}?variant=${entry.variant.id}`;
      results.push(baseItem);
    }
  }
  return results;
}

function saveReport(reports: Record<string, StoreGapAudit>) {
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, JSON.stringify(reports, null, 2), 'utf8');
}

function loadExistingReport(): Record<string, StoreGapAudit> {
  if (fs.existsSync(REPORT_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8'));
    } catch {}
  }
  return {};
}

async function verifyAndIngestSamsungA08(
  supabase: SupabaseClient,
  storeId: string,
  indexed: Awaited<ReturnType<typeof createIndexedIngestionService>>,
  lockManager: ShardLockManager,
  meta: Awaited<ReturnType<typeof loadCatalogMeta>>
) {
  const url = 'https://priceoye.pk/mobiles/samsung/samsung-galaxy-a08';
  const scraper = new PriceOyeScraper();
  const res = await fetchWithBackoff<string>(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
  });
  const finalUrl = res.request?.res?.responseUrl || url;
  const ext = scraper.extractProductFromHtml(String(res.data), finalUrl);
  const val = ext ? (scraper as any).validateProduct(ext) : null;
  if (!val) {
    throw new Error(`Samsung Galaxy A08 extraction/validation failed cleanly for ${url}`);
  }
  const outcome = await ingestShardedItem({
    supabase,
    ingestion: indexed.ingestion,
    lockManager,
    scraped: val,
    storeId,
    meta,
    hintCategorySlug: 'mobiles',
    onProductMetaSynced: indexed.syncProductMeta,
  });

  const { data: verifyPrice } = await supabase
    .from('prices')
    .select('variant_id, store_id, price, in_stock, product_url, product_variants(ram_gb, storage_gb, products(name, slug))')
    .eq('store_id', storeId)
    .eq('product_url', val.sourceUrl)
    .maybeSingle();

  console.log(
    `\n[Priority Samsung A08 Check] extracted={name:"${val.name}", price:${val.price}, ram:${val.ramGb}GB, storage:${val.storageGb}GB, inStock:${val.inStock}}`
  );
  console.log(`[Priority Samsung A08 DB] outcome=${JSON.stringify(outcome)} | saved=${JSON.stringify(verifyPrice)}\n`);
}

async function runPriceOyeZeroMiss(
  supabase: SupabaseClient,
  storeId: string,
  indexed: Awaited<ReturnType<typeof createIndexedIngestionService>>,
  lockManager: ShardLockManager,
  meta: Awaited<ReturnType<typeof loadCatalogMeta>>
): Promise<StoreGapAudit> {
  console.log('\n=================================================================');
  console.log('  8C.1 ZERO-MISS AUDIT & BACKFILL — PRICEOYE');
  console.log('=================================================================\n');

  const inDbBefore = await getStoreOfferCount(supabase, storeId);
  const existingKeys = new Set([...(await getExistingStoreOfferUrls(supabase, storeId))].map(normalizeUrlDedupKey));
  const audit: StoreGapAudit = {
    store: 'priceoye',
    discoveredSourceTotal: 0,
    inDbBefore,
    missingGapTested: 0,
    ingestedNewOrRestored: 0,
    inDbAfter: inDbBefore,
    exclusions: {
      http_404_410: 0,
      no_price_or_unparsed: 0,
      validation_rejected: 0,
      fetch_errors: 0,
    },
    startedAt: new Date().toISOString(),
  };

  // Source A: https://priceoye.pk/sitemap/sitemap-product.xml + Source B: 8C checkpoint category discoveries
  const prevState = loadCrawlCheckpoint('priceoye');
  const candidateMap = new Map<string, { url: string; categorySlug: string }>();

  for (const [k, v] of Object.entries(prevState.discoveredUrls || {})) {
    candidateMap.set(k, { url: v.url, categorySlug: v.categorySlug || 'electronics' });
  }

  const smRes = await fetchWithBackoff<string>('https://priceoye.pk/sitemap/sitemap-product.xml', {
    headers: { 'User-Agent': USER_AGENT },
    timeout: 30000,
  });
  const smUrls = [...String(smRes.data).matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1].trim());
  for (const rawUrl of smUrls) {
    try {
      const parsed = new URL(rawUrl);
      const segs = parsed.pathname.split('/').filter(Boolean);
      if (segs.length >= 2 && !PRICEOYE_EXCLUDED_ROOTS.has(segs[0].toLowerCase())) {
        const cleanUrl = `https://priceoye.pk/${segs.join('/')}`;
        const key = normalizeUrlDedupKey(cleanUrl);
        if (!candidateMap.has(key)) {
          candidateMap.set(key, { url: cleanUrl, categorySlug: mapPriceOyeCategoryHint(segs[0]) });
        }
      }
    } catch {}
  }

  audit.discoveredSourceTotal = candidateMap.size;

  const checkpoint = loadCrawlCheckpoint('priceoye_8c1');
  const checkedSet = new Set(checkpoint.processedUrls.map(normalizeUrlDedupKey));

  const missingEntries = [...candidateMap.entries()].filter(
    ([key]) => !existingKeys.has(key) && !checkedSet.has(key)
  );
  audit.missingGapTested = missingEntries.length;

  console.log(
    `PriceOye Zero-Miss Diff: sourceTotal=${audit.discoveredSourceTotal}, inDbBefore=${inDbBefore}, ` +
      `alreadyChecked8C1=${checkedSet.size}, remainingToAuditAndIngest=${missingEntries.length}`
  );

  const interleaved = interleaveByShard(missingEntries, ([, item]) => {
    const segs = item.url.split('/').filter(Boolean);
    return segs[segs.length - 2] || item.categorySlug || 'misc';
  });

  const scraper = new PriceOyeScraper();
  const gate = new PoliteRateGate(80);
  const CONCURRENCY = 10;
  let cursor = 0;
  let handled = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= interleaved.length) break;
      const [key, item] = interleaved[idx];
      await gate.waitTurn();

      try {
        const res = await fetchWithBackoff<string>(item.url, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
          timeout: 12000,
          maxRetries: 3,
        });
        const finalUrl = res.request?.res?.responseUrl || item.url;
        const extracted = typeof res.data === 'string' ? scraper.extractProductFromHtml(res.data, finalUrl) : null;
        if (!extracted) {
          audit.exclusions.no_price_or_unparsed++;
        } else {
          const valid = (scraper as any).validateProduct(extracted);
          if (!valid) {
            audit.exclusions.validation_rejected++;
          } else {
            const out = await ingestShardedItem({
              supabase,
              ingestion: indexed.ingestion,
              lockManager,
              scraped: valid,
              storeId,
              meta,
              hintCategorySlug: item.categorySlug,
              onProductMetaSynced: indexed.syncProductMeta,
            });
            if (out.ok) {
              audit.ingestedNewOrRestored++;
              if (out.action === 'inserted_product') checkpoint.stats.insertedProducts++;
              else if (out.action === 'inserted_variant') checkpoint.stats.insertedVariants++;
              else checkpoint.stats.updatedPrices++;
            } else {
              audit.exclusions.validation_rejected++;
            }
          }
        }
      } catch (err: any) {
        const st = err?.response?.status;
        if (st === 404 || st === 410) {
          audit.exclusions.http_404_410++;
        } else {
          audit.exclusions.fetch_errors++;
          checkpoint.failedUrls[key] = String(st || err?.message || 'err').slice(0, 120);
        }
      }

      checkpoint.processedUrls.push(item.url);
      checkedSet.add(key);
      checkpoint.stats.processed = checkpoint.processedUrls.length;
      handled++;

      if (handled % 50 === 0) {
        saveCrawlCheckpoint(checkpoint);
        console.log(
          `[PriceOye 8C.1] ${handled}/${interleaved.length} | ingested=${audit.ingestedNewOrRestored}, ` +
            `exclusions=${JSON.stringify(audit.exclusions)}`
        );
      }
      if (handled % 1500 === 0) {
        await enforceDbStorageGuardrail(supabase, `PriceOye 8C.1 (${handled})`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  saveCrawlCheckpoint(checkpoint);
  audit.inDbAfter = await getStoreOfferCount(supabase, storeId);
  audit.finishedAt = new Date().toISOString();
  await enforceDbStorageGuardrail(supabase, 'Post-PriceOye 8C.1');
  return audit;
}

async function runShophiveZeroMiss(
  supabase: SupabaseClient,
  storeId: string,
  indexed: Awaited<ReturnType<typeof createIndexedIngestionService>>,
  lockManager: ShardLockManager,
  meta: Awaited<ReturnType<typeof loadCatalogMeta>>
): Promise<StoreGapAudit> {
  console.log('\n=================================================================');
  console.log('  8C.1 ZERO-MISS AUDIT & BACKFILL — SHOPHIVE');
  console.log('=================================================================\n');

  const inDbBefore = await getStoreOfferCount(supabase, storeId);
  const existingKeys = new Set([...(await getExistingStoreOfferUrls(supabase, storeId))].map(normalizeUrlDedupKey));
  const audit: StoreGapAudit = {
    store: 'shophive',
    discoveredSourceTotal: 0,
    inDbBefore,
    missingGapTested: 0,
    ingestedNewOrRestored: 0,
    inDbAfter: inDbBefore,
    exclusions: {
      http_404_410: 0,
      no_price_or_coming_soon: 0,
      validation_rejected: 0,
      fetch_errors: 0,
    },
    startedAt: new Date().toISOString(),
  };

  // Discover ALL category & subcategory links from Shophive homepage nav (no truncation to segs[0])
  const checkpoint = loadCrawlCheckpoint('shophive_8c1');
  const prevState = loadCrawlCheckpoint('shophive');
  for (const [k, v] of Object.entries(prevState.discoveredUrls || {})) {
    if (!checkpoint.discoveredUrls[k]) {
      checkpoint.discoveredUrls[k] = { url: v.url, categorySlug: v.categorySlug || 'electronics' };
    }
  }

  const catUrlMap = new Map<string, string>();
  try {
    const homeRes = await fetchWithBackoff<string>('https://www.shophive.com/', {
      headers: { 'User-Agent': USER_AGENT },
    });
    const $ = cheerio.load(String(homeRes.data));
    $('nav a[href], .navigation a[href]').each((_, el) => {
      const href = $(el).attr('href')?.split('#')[0]?.split('?')[0]?.replace(/\/+$/, '');
      if (!href || !href.startsWith('https://www.shophive.com/')) return;
      const rel = href.slice('https://www.shophive.com'.length);
      if (
        !rel ||
        rel.includes('.html') ||
        /\/(checkout|customer|wishlist|contact|blog|privacy|terms|about|cart|catalogsearch)/i.test(rel)
      ) {
        return;
      }
      catUrlMap.set(href, mapShophivePathToCategory(rel));
    });
  } catch (err: any) {
    console.warn(`[WARN] Shophive nav fetch failed: ${err.message}`);
  }

  const completedCats = new Set(checkpoint.completedCategories);
  const todoCats = [...catUrlMap.entries()].filter(([u]) => !completedCats.has(u));
  console.log(`Shophive categories+subcategories total=${catUrlMap.size}, remainingToScan=${todoCats.length}`);

  const catGate = new PoliteRateGate(90);
  const CAT_CONCURRENCY = 5;
  let catCursor = 0;

  async function scanCategoryWorker() {
    while (true) {
      const idx = catCursor++;
      if (idx >= todoCats.length) break;
      const [catUrl, catHint] = todoCats[idx];
      const seenInCat = new Set<string>();
      let page = 1;
      while (true) {
        const pageUrl = page === 1 ? catUrl : `${catUrl}?p=${page}`;
        await catGate.waitTurn();
        try {
          const res = await fetchWithBackoff<string>(pageUrl, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
            timeout: 12000,
            maxRetries: 2,
          });
          if (res.status !== 200 || typeof res.data !== 'string') break;
          const $ = cheerio.load(res.data);
          const pageLinks: string[] = [];
          $('a.product-item-link, ol.products li a.product-item-link').each((_, el) => {
            const href = $(el).attr('href')?.split('#')[0]?.split('?')[0]?.replace(/\/+$/, '');
            if (
              href &&
              href.startsWith('https://www.shophive.com/') &&
              !/\/(checkout|customer|wishlist|contact)\//i.test(href)
            ) {
              pageLinks.push(href);
            }
          });
          let newInPage = 0;
          for (const link of new Set(pageLinks)) {
            if (!seenInCat.has(link)) {
              seenInCat.add(link);
              newInPage++;
            }
            const k = normalizeUrlDedupKey(link);
            if (!checkpoint.discoveredUrls[k]) {
              checkpoint.discoveredUrls[k] = { url: link, categorySlug: catHint };
            }
          }
          const hasNext = $('.pages-item-next a, a.action.next, li.item.pages-item-next').length > 0;
          if (pageLinks.length === 0 || (page > 1 && newInPage === 0) || !hasNext || page >= 80) break;
          page++;
        } catch {
          break;
        }
      }
      checkpoint.completedCategories.push(catUrl);
      if (checkpoint.completedCategories.length % 20 === 0) {
        saveCrawlCheckpoint(checkpoint);
        console.log(
          `  [Shophive Cat] ${checkpoint.completedCategories.length}/${catUrlMap.size}, totalDiscovered=${Object.keys(checkpoint.discoveredUrls).length}`
        );
      }
    }
  }

  await Promise.all(Array.from({ length: CAT_CONCURRENCY }, () => scanCategoryWorker()));
  saveCrawlCheckpoint(checkpoint);

  audit.discoveredSourceTotal = Object.keys(checkpoint.discoveredUrls).length;
  const checkedSet = new Set(checkpoint.processedUrls.map(normalizeUrlDedupKey));
  const missingEntries = Object.entries(checkpoint.discoveredUrls).filter(
    ([k]) => !existingKeys.has(k) && !checkedSet.has(k)
  );
  audit.missingGapTested = missingEntries.length;

  console.log(
    `Shophive Zero-Miss Diff: discoveredTotal=${audit.discoveredSourceTotal}, inDbBefore=${inDbBefore}, ` +
      `remainingToTestAndIngest=${missingEntries.length}`
  );

  const interleaved = interleaveByShard(missingEntries, ([, item]) => {
    const slug = item.url.split('/').filter(Boolean).pop() || '';
    return `${item.categorySlug || 'cat'}:${slug.split('-')[0] || 'misc'}`;
  });

  const scraper = new ShophiveScraper();
  const gate = new PoliteRateGate(130);
  const CONCURRENCY = 8;
  let cursor = 0;
  let handled = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= interleaved.length) break;
      const [key, item] = interleaved[idx];
      await gate.waitTurn();

      try {
        const res = await fetchWithBackoff<string>(item.url, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
          timeout: 12000,
          maxRetries: 3,
        });
        const finalUrl = res.request?.res?.responseUrl || item.url;
        const extracted =
          typeof res.data === 'string'
            ? scraper.extractProductFromHtml(res.data, finalUrl, item.categorySlug || 'electronics')
            : null;
        if (!extracted) {
          audit.exclusions.no_price_or_coming_soon++;
        } else {
          const valid = (scraper as any).validateProduct(extracted);
          if (!valid) {
            audit.exclusions.validation_rejected++;
          } else {
            const out = await ingestShardedItem({
              supabase,
              ingestion: indexed.ingestion,
              lockManager,
              scraped: valid,
              storeId,
              meta,
              hintCategorySlug: item.categorySlug,
              onProductMetaSynced: indexed.syncProductMeta,
            });
            if (out.ok) {
              audit.ingestedNewOrRestored++;
              if (out.action === 'inserted_product') checkpoint.stats.insertedProducts++;
              else if (out.action === 'inserted_variant') checkpoint.stats.insertedVariants++;
              else checkpoint.stats.updatedPrices++;
            } else {
              audit.exclusions.validation_rejected++;
            }
          }
        }
      } catch (err: any) {
        const st = err?.response?.status;
        if (st === 404 || st === 410) {
          audit.exclusions.http_404_410++;
        } else {
          audit.exclusions.fetch_errors++;
          checkpoint.failedUrls[key] = String(st || err?.message || 'err').slice(0, 120);
        }
      }

      checkpoint.processedUrls.push(item.url);
      checkedSet.add(key);
      checkpoint.stats.processed = checkpoint.processedUrls.length;
      handled++;

      if (handled % 50 === 0) {
        saveCrawlCheckpoint(checkpoint);
        console.log(
          `[Shophive 8C.1] ${handled}/${interleaved.length} | ingested=${audit.ingestedNewOrRestored}, ` +
            `exclusions=${JSON.stringify(audit.exclusions)}`
        );
      }
      if (handled % 1500 === 0) {
        await enforceDbStorageGuardrail(supabase, `Shophive 8C.1 (${handled})`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  saveCrawlCheckpoint(checkpoint);
  audit.inDbAfter = await getStoreOfferCount(supabase, storeId);
  audit.finishedAt = new Date().toISOString();
  await enforceDbStorageGuardrail(supabase, 'Post-Shophive 8C.1');
  return audit;
}

async function runTelemartZeroMiss(
  supabase: SupabaseClient,
  storeId: string,
  indexed: Awaited<ReturnType<typeof createIndexedIngestionService>>,
  lockManager: ShardLockManager,
  meta: Awaited<ReturnType<typeof loadCatalogMeta>>
): Promise<StoreGapAudit> {
  console.log('\n=================================================================');
  console.log('  8C.1 ZERO-MISS AUDIT & BACKFILL — TELEMART');
  console.log('=================================================================\n');

  const inDbBefore = await getStoreOfferCount(supabase, storeId);
  const existingKeys = new Set([...(await getExistingStoreOfferUrls(supabase, storeId))].map(normalizeUrlDedupKey));
  const existingBasePaths = new Set([...existingKeys].map((k) => k.split('?')[0]));

  const audit: StoreGapAudit = {
    store: 'telemart',
    discoveredSourceTotal: 0,
    inDbBefore,
    missingGapTested: 0,
    ingestedNewOrRestored: 0,
    inDbAfter: inDbBefore,
    exclusions: {
      zero_or_invalid_price: 0,
      http_404_410: 0,
      validation_rejected: 0,
      fetch_errors: 0,
    },
    startedAt: new Date().toISOString(),
  };

  // 1. Collect all sitemap_products_*.xml handles
  const smIndexRes = await fetchWithBackoff<string>('https://www.telemart.pk/sitemap.xml', {
    headers: { 'User-Agent': USER_AGENT },
    maxRetries: 5,
    baseBackoffMs: 3000,
  });
  const smFiles = [...String(smIndexRes.data).matchAll(/<loc>(https:\/\/[^<]*sitemap_products[^<]*)<\/loc>/g)].map(
    (m) => m[1]
  );
  const sitemapHandleToUrl = new Map<string, string>();
  let activeOrigin = 'https://www.telemart.pk';

  const normHandle = (rawH: string) => {
    try {
      return decodeURIComponent(rawH).toLowerCase().trim();
    } catch {
      return rawH.toLowerCase().trim();
    }
  };
  const decodedExistingBasePaths = new Set([...existingBasePaths].map((bp) => normHandle(bp)));

  for (const smUrl of smFiles) {
    await sleep(300);
    const res = await fetchWithBackoff<string>(smUrl, {
      headers: { 'User-Agent': USER_AGENT },
      maxRetries: 5,
      baseBackoffMs: 3000,
    });
    const locs = [...String(res.data).matchAll(/<loc>(https:\/\/[^<]+\/products\/[^<]+)<\/loc>/g)].map((m) => m[1]);
    for (const u of locs) {
      const clean = u.split('?')[0].replace(/\/+$/, '');
      const handle = clean.split('/products/')[1];
      if (handle) sitemapHandleToUrl.set(normHandle(handle), clean);
    }
  }

  // 2. Paginate Shopify bulk /products.json?limit=250&page=1..N cleanly with polite delay
  const rawByHandle = new Map<string, any>();
  let page = 1;
  while (true) {
    await sleep(650);
    const baseHost = page === 1 ? 'https://www.telemart.pk' : activeOrigin;
    const apiUrl = `${baseHost}/products.json?limit=250&page=${page}`;
    const res = await fetchWithBackoff<{ products?: any[] }>(apiUrl, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      maxRetries: 6,
      baseBackoffMs: 4000,
    });
    try {
      const fin = res.request?.res?.responseUrl;
      if (fin) activeOrigin = new URL(fin).origin;
    } catch {}
    const prods = Array.isArray(res.data?.products) ? res.data.products : [];
    if (prods.length === 0) {
      console.log(`[Telemart] /products.json ended cleanly at empty page ${page} (handles=${rawByHandle.size})`);
      break;
    }
    for (const p of prods) {
      if (p?.handle) rawByHandle.set(normHandle(String(p.handle)), p);
    }
    if (page % 10 === 0) {
      console.log(`  [Telemart API] page=${page}, indexed=${rawByHandle.size}`);
    }
    page++;
  }

  const allHandles = new Set<string>([...sitemapHandleToUrl.keys(), ...rawByHandle.keys()]);
  audit.discoveredSourceTotal = allHandles.size;

  const missingHandles = [...allHandles].filter((h) => !decodedExistingBasePaths.has(`telemart.pk/products/${h}`));
  console.log(
    `Telemart Zero-Miss Diff: uniqueHandles=${allHandles.size} (sitemap=${sitemapHandleToUrl.size}, jsonApi=${rawByHandle.size}), ` +
      `dbBasePaths=${decodedExistingBasePaths.size}, missingHandles=${missingHandles.length}`
  );

  const scraper = new TelemartScraper();
  const candidates: Array<{ key: string; scraped: any; categorySlug: string }> = [];

  for (const h of missingHandles) {
    let raw = rawByHandle.get(h);
    if (!raw) {
      // Fallback for any sitemap-only handle genuinely missing from /products.json
      await sleep(1500);
      try {
        const singleRes = await fetchWithBackoff<{ product?: any }>(
          `${activeOrigin}/products/${encodeURIComponent(h)}.json`,
          {
            headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
            maxRetries: 2,
            baseBackoffMs: 5000,
          }
        );
        raw = singleRes.data?.product;
      } catch (err: any) {
        const st = err?.response?.status;
        if (st === 404 || st === 410) audit.exclusions.http_404_410++;
        else audit.exclusions.fetch_errors++;
        continue;
      }
    }

    if (!raw) {
      audit.exclusions.zero_or_invalid_price++;
      continue;
    }

    const extractedList = extractVariantsFromShopifyProduct(raw, scraper, activeOrigin);
    if (extractedList.length === 0) {
      audit.exclusions.zero_or_invalid_price++;
      continue;
    }

    for (const ex of extractedList) {
      const k = normalizeUrlDedupKey(ex.sourceUrl);
      if (existingKeys.has(k)) continue;
      const valid = (scraper as any).validateProduct(ex);
      if (!valid) {
        audit.exclusions.validation_rejected++;
        continue;
      }
      candidates.push({ key: k, scraped: valid, categorySlug: raw.product_type || 'electronics' });
    }
  }

  audit.missingGapTested = missingHandles.length;
  console.log(
    `Telemart candidates ready to ingest: ${candidates.length} | pre-exclusions=${JSON.stringify(audit.exclusions)}`
  );

  const CONCURRENCY = 10;
  let cursor = 0;
  let handled = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= candidates.length) break;
      const item = candidates[idx];
      try {
        const out = await ingestShardedItem({
          supabase,
          ingestion: indexed.ingestion,
          lockManager,
          scraped: item.scraped,
          storeId,
          meta,
          hintCategorySlug: item.categorySlug,
          onProductMetaSynced: indexed.syncProductMeta,
        });
        if (out.ok) audit.ingestedNewOrRestored++;
        else audit.exclusions.validation_rejected++;
      } catch {
        audit.exclusions.fetch_errors++;
      }
      handled++;
      if (handled % 100 === 0) {
        console.log(`[Telemart 8C.1] ${handled}/${candidates.length} | ingested=${audit.ingestedNewOrRestored}`);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  audit.inDbAfter = await getStoreOfferCount(supabase, storeId);
  audit.finishedAt = new Date().toISOString();
  await enforceDbStorageGuardrail(supabase, 'Post-Telemart 8C.1');
  return audit;
}

async function enrichUncategorizedAndBrands(
  supabase: SupabaseClient,
  meta: Awaited<ReturnType<typeof loadCatalogMeta>>
) {
  console.log('\n[Enrichment] Fixing any uncategorized or unbranded active products...');
  const PAGE = 1000;
  let offset = 0;
  const targets: any[] = [];
  while (true) {
    const { data, error } = await supabase
      .from('products')
      .select('id, name, brand_id, category_id')
      .eq('is_active', true)
      .or('category_id.is.null,brand_id.is.null')
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    targets.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }

  let fixedCats = 0;
  let fixedBrands = 0;
  for (const p of targets) {
    const patch: Record<string, any> = {};
    if (!p.category_id) {
      const catSlug = resolveCanonicalCategorySlug(p.name, null, null, meta);
      const c = meta.categoriesBySlug.get(catSlug);
      if (c) {
        patch.category_id = c.id;
        fixedCats++;
      }
    }
    if (!p.brand_id) {
      const bName = resolveBrandName(p.name, null, meta);
      const b = bName ? meta.brandsByLowerName.get(bName.toLowerCase()) : undefined;
      if (b) {
        patch.brand_id = b.id;
        fixedBrands++;
      }
    }
    if (Object.keys(patch).length > 0) {
      await supabase.from('products').update(patch).eq('id', p.id);
    }
  }
  console.log(`[Enrichment] Scanned ${targets.length} rows -> fixed category_id=${fixedCats}, brand_id=${fixedBrands}`);
}

async function main() {
  const args = process.argv.slice(2);
  const storeArg = (args.find((a) => a.startsWith('--store='))?.split('=')[1] || 'all').toLowerCase();
  const a08Only = args.includes('--a08-only');

  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  await enforceDbStorageGuardrail(supabase, 'Pre-8C.1 Zero-Miss Audit');

  const { data: stores, error: sErr } = await supabase
    .from('stores')
    .select('id, slug')
    .in('slug', ['priceoye', 'shophive', 'telemart']);
  if (sErr || !stores) throw new Error(`Stores lookup failed: ${sErr?.message}`);
  const storeIds = new Map<string, string>(stores.map((s) => [s.slug, s.id]));

  const meta = await loadCatalogMeta(supabase);
  const indexed = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();

  // Priority target verification: Samsung Galaxy A08 on PriceOye
  await verifyAndIngestSamsungA08(supabase, storeIds.get('priceoye')!, indexed, lockManager, meta);
  if (a08Only) return;

  const reports = loadExistingReport();

  if (storeArg === 'all' || storeArg === 'priceoye') {
    reports.priceoye = await runPriceOyeZeroMiss(supabase, storeIds.get('priceoye')!, indexed, lockManager, meta);
    saveReport(reports);
  }
  if (storeArg === 'all' || storeArg === 'shophive') {
    reports.shophive = await runShophiveZeroMiss(supabase, storeIds.get('shophive')!, indexed, lockManager, meta);
    saveReport(reports);
  }
  if (storeArg === 'all' || storeArg === 'telemart') {
    reports.telemart = await runTelemartZeroMiss(supabase, storeIds.get('telemart')!, indexed, lockManager, meta);
    saveReport(reports);
  }

  await enrichUncategorizedAndBrands(supabase, meta);

  // Safely attempt materialized view refresh if 012 is deployed
  try {
    const { error: rErr } = await supabase.rpc('refresh_product_search_summary');
    if (rErr) {
      console.log(`[8C.1] refresh_product_search_summary skipped/pending (${rErr.message})`);
    } else {
      console.log('[8C.1] refresh_product_search_summary completed cleanly.');
    }
  } catch (e: any) {
    console.log(`[8C.1] refresh_product_search_summary skipped (${e.message})`);
  }

  console.log('\n==================== 8C.1 ZERO-MISS GAP TABLE ====================');
  for (const r of Object.values(reports)) {
    console.log(JSON.stringify(r));
  }
  console.log('==================================================================\n');
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
