/**
 * Increment 11A — Automatic Daily New-Product Discovery (All 5 Core Stores)
 *
 * Discovers brand-new product launches missing from Supabase across:
 *   - PriceOye : High-velocity category page 1 + /sitemap/sitemap-product.xml (sorted newest lastmod first)
 *                Scrapes ALL Storage/RAM variants via PriceOyeScraper.scrapeAllVariants(), skips discontinued,
 *                and accepts live priced Preorder launches (e.g., Xiaomi Redmi Note 17 5G).
 *   - Telemart : Newest pages of Shopify /products.json (following telex.pk redirects cleanly).
 *   - Al-Fatah : Newest pages of Shopify /products.json (with verified cdn.shopify.com image_url).
 *   - Shophive : Newest category listings (?product_list_order=newest; Shophive XML sitemaps return 404).
 *   - Naheed   : Typesense Cloud newest active in-stock items (product_status:=1 && price:>0 && stock_status:=true,
 *                sort_by=created_at:desc).
 *
 * Safety Guarantees:
 *   - Strict Zero-Fabrication & Zero-Discontinued Mandate (HTTP 200, valid PKR price > 0, !isDiscontinued)
 *   - Preserves strict RAM/storage/spec isolation via ProductMatcher + PriceIngestionService (allowCreate: true)
 *   - Supabase Free Tier 500 MB guardrail: aborts new-product creation at 445 MB via get_db_storage_stats()
 *   - Plain-text descriptions capped at <= 500 chars; per-store cap (--max-per-store=150 default)
 *   - Refreshes product_search_summary() once at completion when totalIngested > 0
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/discover-new-products.ts
 *   npx tsx apps/scraper/src/scripts/discover-new-products.ts --stores=priceoye --max-per-store=100
 *   npx tsx apps/scraper/src/scripts/discover-new-products.ts --stores=telemart,shophive,naheed,al-fatah --max-per-store=25
 */

import dotenv from 'dotenv';
import path from 'path';
import * as cheerio from 'cheerio';
import {
  extractShopifyPrimaryImageUrl,
  isSoft404Html,
} from '@pakprice/shared';
import { PriceOyeScraper } from '../scrapers/stores/PriceOyeScraper';
import { TelemartScraper } from '../scrapers/stores/TelemartScraper';
import { ShophiveScraper } from '../scrapers/stores/ShophiveScraper';
import { NaheedScraper } from '../scrapers/stores/NaheedScraper';
import { AlFatahScraper } from '../scrapers/stores/AlFatahScraper';
import { PriceIngestionService } from '../services/PriceIngestionService';
import { STORE_CATEGORY_MAP } from '../config/categoryMap';
import { delay, parsePrice } from '../utils/scraperUtils';
import { fetchWithBackoff, measureDbStorage } from './crawl-checkpoint';
import {
  BULK_BROWSER_USER_AGENT,
  PreloadedStoreIndex,
  createBulkSupabaseClient,
  extractAlFatahSlug,
  extractNaheedUrlKey,
  extractTelemartHandleAndVariant,
  finalizeBulkRun,
  normalizeCanonicalUrlKey,
  preloadStorePrices,
} from '../utils/bulkRefreshHelpers';
import {
  scoreDiscoveryCandidate,
  sortDiscoveryCandidates,
  summarizeDiscoveryTiers,
} from '../utils/discoveryPriority';

export { scoreDiscoveryCandidate, sortDiscoveryCandidates, summarizeDiscoveryTiers };

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const CORE_STORES = ['priceoye', 'telemart', 'shophive', 'naheed', 'al-fatah'] as const;
type CoreStoreSlug = (typeof CORE_STORES)[number];

const DEFAULT_MAX_PER_STORE = 150;
const NEW_PRODUCT_STORAGE_ABORT_MB = 445;
const PER_STORE_MAX_DURATION_MS = 5 * 60 * 1000;

const PRICEOYE_HIGH_VELOCITY_CATEGORIES: ReadonlyArray<{ url: string; categoryHint: string }> = [
  { url: 'https://priceoye.pk/mobiles', categoryHint: 'mobiles' },
  { url: 'https://priceoye.pk/tablets', categoryHint: 'tablets' },
  { url: 'https://priceoye.pk/wireless-earbuds', categoryHint: 'headphones-audio' },
  { url: 'https://priceoye.pk/smart-watches', categoryHint: 'smart-watches' },
  { url: 'https://priceoye.pk/laptops', categoryHint: 'laptops' },
  { url: 'https://priceoye.pk/led-tv', categoryHint: 'tvs' },
  { url: 'https://priceoye.pk/air-conditioners', categoryHint: 'air-conditioners' },
  { url: 'https://priceoye.pk/refrigerators', categoryHint: 'refrigerators' },
  { url: 'https://priceoye.pk/washing-machines', categoryHint: 'washing-machines' },
];

const SHOPHIVE_DISCOVERY_CATEGORIES: ReadonlyArray<{ url: string; categoryHint: string; maxPages: number }> = [
  // Dedicated high-value Apple flagship listings first (Shophive ignores product_list_order=newest and caps at 16/page!)
  { url: 'https://www.shophive.com/apple/iphone', categoryHint: 'mobiles', maxPages: 8 },
  { url: 'https://www.shophive.com/apple/iphone/18-pro', categoryHint: 'mobiles', maxPages: 2 },
  { url: 'https://www.shophive.com/apple/iphone/18-pro-max', categoryHint: 'mobiles', maxPages: 2 },
  { url: 'https://www.shophive.com/apple/iphone/17-pro', categoryHint: 'mobiles', maxPages: 2 },
  { url: 'https://www.shophive.com/apple/iphone/17-pro-max', categoryHint: 'mobiles', maxPages: 2 },
  { url: 'https://www.shophive.com/apple/mac', categoryHint: 'laptops', maxPages: 6 },
  { url: 'https://www.shophive.com/apple/ipad', categoryHint: 'tablets', maxPages: 4 },
  // Core paginated categories (real ?p=1..N pagination; no bogus product_list_order=newest!)
  { url: 'https://www.shophive.com/mobile-phones', categoryHint: 'mobiles', maxPages: 15 },
  { url: 'https://www.shophive.com/tablets', categoryHint: 'tablets', maxPages: 6 },
  { url: 'https://www.shophive.com/laptops-computers', categoryHint: 'laptops', maxPages: 10 },
  { url: 'https://www.shophive.com/smart-watches', categoryHint: 'smart-watches', maxPages: 6 },
  { url: 'https://www.shophive.com/audio', categoryHint: 'headphones-audio', maxPages: 8 },
  { url: 'https://www.shophive.com/appliances', categoryHint: 'home-appliances', maxPages: 10 },
  { url: 'https://www.shophive.com/appliances/air-conditioners', categoryHint: 'air-conditioners', maxPages: 6 },
  { url: 'https://www.shophive.com/appliances/kitchen/refrigerators', categoryHint: 'refrigerators', maxPages: 6 },
  { url: 'https://www.shophive.com/appliances/home/washing-machine', categoryHint: 'washing-machines', maxPages: 4 },
  { url: 'https://www.shophive.com/laptops-computers/computers/computer-monitors', categoryHint: 'monitors', maxPages: 4 },
  { url: 'https://www.shophive.com/laptops-computers/laptops/gaming', categoryHint: 'laptops', maxPages: 4 },
  { url: 'https://www.shophive.com/cameras', categoryHint: 'cameras', maxPages: 4 },
  { url: 'https://www.shophive.com/printers-scanners', categoryHint: 'printers', maxPages: 4 },
];

interface StoreDiscoveryStats {
  existingRowsLoaded: number;
  candidatesDiscovered: number;
  tierCounts: { tier1: number; tier2: number; tier3: number };
  probed: number;
  ingestedOffers: number;
  newProducts: number;
  newVariants: number;
  matchedExisting: number;
  skippedDiscontinued: number;
  skippedUnpricedOrInvalid: number;
  rejected: number;
  errors: number;
}

function createEmptyStats(existingRowsLoaded: number): StoreDiscoveryStats {
  return {
    existingRowsLoaded,
    candidatesDiscovered: 0,
    tierCounts: { tier1: 0, tier2: 0, tier3: 0 },
    probed: 0,
    ingestedOffers: 0,
    newProducts: 0,
    newVariants: 0,
    matchedExisting: 0,
    skippedDiscontinued: 0,
    skippedUnpricedOrInvalid: 0,
    rejected: 0,
    errors: 0,
  };
}

function parseDiscoverArgs(argv: string[]): {
  stores: CoreStoreSlug[];
  maxPerStore: number;
  shophiveMaxPages: number | null;
  shopifyMaxPages: number;
  dryRun: boolean;
  skipRefresh: boolean;
} {
  let requested: string[] | null = null;
  let maxPerStore = DEFAULT_MAX_PER_STORE;
  let shophiveMaxPages: number | null = null;
  let shopifyMaxPages = 10;
  const dryRun = argv.includes('--dry-run');
  const skipRefresh = argv.includes('--skip-refresh');

  for (const arg of argv) {
    if (arg.startsWith('--stores=')) {
      const list = arg
        .slice('--stores='.length)
        .split(/[\s,]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (list.length > 0) requested = [...(requested || []), ...list];
    } else if (arg.startsWith('--max-per-store=')) {
      const n = parseInt(arg.slice('--max-per-store='.length), 10);
      if (Number.isFinite(n) && n > 0) maxPerStore = n;
    } else if (arg.startsWith('--shophive-max-pages=')) {
      const n = parseInt(arg.slice('--shophive-max-pages='.length), 10);
      if (Number.isFinite(n) && n > 0) shophiveMaxPages = n;
    } else if (arg.startsWith('--shopify-max-pages=')) {
      const n = parseInt(arg.slice('--shopify-max-pages='.length), 10);
      if (Number.isFinite(n) && n > 0) shopifyMaxPages = n;
    }
  }

  const stores = (requested || [...CORE_STORES]).filter((s): s is CoreStoreSlug =>
    (CORE_STORES as readonly string[]).includes(s)
  );
  return { stores, maxPerStore, shophiveMaxPages, shopifyMaxPages, dryRun, skipRefresh };
}

function cleanPlainDescription(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const plain = String(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain ? plain.slice(0, 500) : null;
}

function isUrlAlreadyInStoreIndex(storeSlug: CoreStoreSlug, rawUrl: string, index: PreloadedStoreIndex): boolean {
  const canonicalKey = normalizeCanonicalUrlKey(rawUrl);
  if (index.rowsByCanonicalUrl.has(`${storeSlug}:${canonicalKey}`)) return true;
  const noHtmlKey = canonicalKey.replace(/\.html(?=\?|$)/i, '');
  if (noHtmlKey !== canonicalKey && index.rowsByCanonicalUrl.has(`${storeSlug}:${noHtmlKey}`)) return true;

  if (storeSlug === 'telemart') {
    const { handle } = extractTelemartHandleAndVariant(rawUrl);
    if (handle && index.rowsByHandleOrSlug.has(`telemart:${handle}`)) return true;
  } else if (storeSlug === 'al-fatah') {
    const slug = extractAlFatahSlug(rawUrl);
    if (slug && index.rowsByHandleOrSlug.has(`al-fatah:${slug}`)) return true;
  } else if (storeSlug === 'naheed') {
    const uk = extractNaheedUrlKey(rawUrl);
    if (uk && index.rowsByHandleOrSlug.has(`naheed:${uk}`)) return true;
  }
  return false;
}

function isValidPriceOyePdpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (!/(^|\.)priceoye\.pk$/i.test(u.hostname)) return false;
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs.length < 3) return false;
    if (segs.some((s) => /^(compare|search|login|signup|blog|orders|account|sale|store|bnpl)$/i.test(s))) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function priceOyeCategoryHintFromUrl(rawUrl: string): string | null {
  try {
    const root = new URL(rawUrl).pathname.split('/').filter(Boolean)[0]?.toLowerCase() || '';
    if (root === 'mobiles') return 'mobiles';
    if (root === 'tablets') return 'tablets';
    if (root === 'laptops') return 'laptops';
    if (root === 'smart-watches') return 'smart-watches';
    if (root === 'wireless-earbuds' || root === 'bluetooth-speakers' || root === 'headphones') return 'headphones-audio';
    if (root === 'power-banks' || root === 'mobile-chargers' || root === 'mobile-cables') return 'computer-accessories';
    if (root === 'trimmers-shaver' || root === 'hair-dryers' || root === 'hair-straighteners') return 'beauty-personal-care';
    if (root === 'led-tv' || root === 'tv') return 'tvs';
    if (root === 'air-conditioners') return 'air-conditioners';
    if (root === 'refrigerators') return 'refrigerators';
    if (root === 'washing-machines') return 'washing-machines';
    if (root === 'air-fryers' || root === 'microwave-ovens') return 'microwave-ovens';
    return null;
  } catch {
    return null;
  }
}

function naheedCategoryHintFromDoc(doc: any): string | null {
  const cats = Array.isArray(doc?.category) ? doc.category.join(' ').toLowerCase() : String(doc?.category || '').toLowerCase();
  if (!cats) return null;
  if (/mobile|smartphone/.test(cats)) return 'mobiles';
  if (/perfume|fragrance/.test(cats)) return 'fragrances-perfumes';
  if (/beauty|skincare|skin care|hair care|makeup|cosmetic/.test(cats)) return 'beauty-personal-care';
  if (/health|vitamin|supplement|pharmacy|medicine/.test(cats)) return 'health-pharmacy';
  if (/grocer|food|snack|beverage|pantry|dairy|cooking|tea|coffee/.test(cats)) return 'groceries-pantry';
  if (/baby|toy/.test(cats)) return 'baby-toys';
  if (/stationery|book/.test(cats)) return 'stationery-books';
  if (/appliance|kitchen/.test(cats)) return 'home-appliances';
  if (/electronic/.test(cats)) return 'electronics';
  return null;
}

function recordIngestionResult(
  res: any,
  stats: StoreDiscoveryStats,
  createdProductIds: Set<string>
): boolean {
  if (res.action === 'inserted_product') {
    stats.newProducts++;
    stats.ingestedOffers++;
    if (res.productId) createdProductIds.add(res.productId);
    return true;
  }
  if (res.action === 'inserted_variant') {
    stats.newVariants++;
    stats.ingestedOffers++;
    return true;
  }
  if (res.action === 'updated_price' || res.action === 'validation_corrected') {
    stats.matchedExisting++;
    stats.ingestedOffers++;
    return true;
  }
  if (res.action === 'dry_run_new') {
    stats.newProducts++;
    stats.ingestedOffers++;
    return true;
  }
  if (res.action === 'dry_run_matched') {
    stats.matchedExisting++;
    stats.ingestedOffers++;
    return true;
  }
  stats.rejected++;
  return false;
}

async function discoverPriceOye(params: {
  storeId: string;
  index: PreloadedStoreIndex;
  ingestion: PriceIngestionService;
  maxPerStore: number;
  dryRun: boolean;
  createdProductIds: Set<string>;
}): Promise<StoreDiscoveryStats> {
  const { storeId, index, ingestion, maxPerStore, dryRun, createdProductIds } = params;
  const stats = createEmptyStats(index.totalRowsLoaded);
  const scraper = new PriceOyeScraper();
  const seenQueue = new Set<string>();
  const rawCandidates: Array<{ url: string; categoryHint: string | null; lastmodMs: number; extraText?: string }> = [];

  const enqueue = (rawUrl: string, categoryHint: string | null, lastmodMs = 0) => {
    const clean = rawUrl.split('#')[0].split('?')[0].trim().replace(/\/+$/, '');
    if (!isValidPriceOyePdpUrl(clean)) return;
    const key = normalizeCanonicalUrlKey(clean);
    if (seenQueue.has(key)) return;
    if (isUrlAlreadyInStoreIndex('priceoye', clean, index)) return;
    seenQueue.add(key);
    const resolvedHint = categoryHint || priceOyeCategoryHintFromUrl(clean);
    rawCandidates.push({ url: clean, categoryHint: resolvedHint, lastmodMs, extraText: resolvedHint || undefined });
  };

  // 1. High-velocity categories (pages 1..2) FIRST (surfaces fresh launches like Xiaomi Redmi Note 17 5G immediately)
  for (const cat of PRICEOYE_HIGH_VELOCITY_CATEGORIES) {
    for (let page = 1; page <= 2; page++) {
      const pageUrl = page === 1 ? cat.url : `${cat.url}?page=${page}`;
      try {
        const res = await fetchWithBackoff<string>(pageUrl, {
          headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
          timeout: 18000,
          maxRetries: 3,
        });
        const $ = cheerio.load(String(res.data || ''));
        let found = 0;
        $('.productBox a[href], .product-list a[href], .product-card a[href]').each((_, el) => {
          const href = ($(el).attr('href') || '').trim();
          if (!href) return;
          found++;
          const full = href.startsWith('http') ? href : `https://priceoye.pk${href.startsWith('/') ? '' : '/'}${href}`;
          enqueue(full, cat.categoryHint);
        });
        if (found === 0) break;
        await delay(180);
      } catch (err: any) {
        console.warn(`[Discover PriceOye] Category ${pageUrl} warning: ${err?.message || err}`);
        break;
      }
    }
  }

  // 2. Real product sitemap (/sitemap/sitemap-product.xml), sorted newest <lastmod> DESC
  try {
    const smRes = await fetchWithBackoff<string>('https://priceoye.pk/sitemap/sitemap-product.xml', {
      headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/xml,text/xml,*/*' },
      timeout: 30000,
      maxRetries: 3,
    });
    const xml = String(smRes.data || '');
    const entries: Array<{ url: string; lastmodMs: number; order: number }> = [];
    const urlBlockRe = /<url>([\s\S]*?)<\/url>/gi;
    let m: RegExpExecArray | null;
    let order = 0;
    while ((m = urlBlockRe.exec(xml)) !== null) {
      const block = m[1];
      const loc = block.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1]?.trim();
      if (!loc) continue;
      const lmRaw = block.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1]?.trim() || '';
      const lmMs = lmRaw ? Date.parse(lmRaw) : 0;
      entries.push({ url: loc, lastmodMs: Number.isFinite(lmMs) ? lmMs : 0, order: order++ });
    }
    entries.sort((a, b) => b.lastmodMs - a.lastmodMs || b.order - a.order);
    for (const e of entries) {
      enqueue(e.url, null, e.lastmodMs);
    }
    console.log(`[Discover PriceOye] Parsed ${entries.length.toLocaleString()} sitemap URLs; ${rawCandidates.length} unseen candidates queued.`);
  } catch (err: any) {
    console.warn(`[Discover PriceOye] Sitemap warning: ${err?.message || err}`);
  }

  // Tiered priority sort: Tier 1 (100) > Tier 2 (50) > Tier 3 (10), then newest lastmod DESC
  const candidates = sortDiscoveryCandidates(rawCandidates);
  stats.tierCounts = summarizeDiscoveryTiers(candidates);
  stats.candidatesDiscovered = candidates.length;
  console.log(`[Discover PriceOye] Priority tiers: T1=${stats.tierCounts.tier1}, T2=${stats.tierCounts.tier2}, T3=${stats.tierCounts.tier3}`);
  if (dryRun) {
    console.log(`[Discover PriceOye] Top 5 prioritized:`, candidates.slice(0, 5).map((c) => `[T${c.tier}] ${c.url}`));
    return stats;
  }
  const maxProbes = Math.min(candidates.length, Math.max(maxPerStore * 3, 60));
  const deadline = Date.now() + PER_STORE_MAX_DURATION_MS;
  let ingestedProducts = 0;
  let cursor = 0;

  async function worker() {
    while (true) {
      if (ingestedProducts >= maxPerStore || Date.now() > deadline) break;
      const idx = cursor++;
      if (idx >= maxProbes) break;
      const cand = candidates[idx];
      stats.probed++;

      try {
        await delay(180 + Math.floor(Math.random() * 120));
        const variants = await scraper.scrapeAllVariants(cand.url);
        if (variants.length === 0) {
          stats.skippedUnpricedOrInvalid++;
          continue;
        }

        if (variants.every((v) => v.isDiscontinued === true)) {
          stats.skippedDiscontinued++;
          continue;
        }

        let anyIngestedForUrl = false;
        for (const variant of variants) {
          if (variant.isDiscontinued) {
            stats.skippedDiscontinued++;
            continue;
          }
          const validated = (scraper as any).validateProduct(variant);
          if (!validated || !validated.price || validated.price <= 0) {
            stats.skippedUnpricedOrInvalid++;
            continue;
          }
          const ingRes = await ingestion.ingest(validated, storeId, dryRun, {
            allowCreate: true,
            categorySlugHint: cand.categoryHint,
          });
          if (recordIngestionResult(ingRes, stats, createdProductIds)) {
            anyIngestedForUrl = true;
          }
        }
        if (anyIngestedForUrl) {
          ingestedProducts++;
        }
      } catch (err: any) {
        stats.errors++;
        if (stats.errors <= 5) {
          console.warn(`[Discover PriceOye] Error on ${cand.url}: ${err?.message || err}`);
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(3, Math.max(1, maxProbes)) }, () => worker()));
  return stats;
}

async function discoverShopifyStore(params: {
  storeSlug: 'telemart' | 'al-fatah';
  storeId: string;
  startOrigin: string;
  index: PreloadedStoreIndex;
  ingestion: PriceIngestionService;
  maxPerStore: number;
  maxPages: number;
  dryRun: boolean;
  createdProductIds: Set<string>;
}): Promise<StoreDiscoveryStats> {
  const { storeSlug, storeId, startOrigin, index, ingestion, maxPerStore, maxPages, dryRun, createdProductIds } = params;
  const stats = createEmptyStats(index.totalRowsLoaded);
  const shopifyParser = new TelemartScraper();
  const alFatahValidator = new AlFatahScraper();
  const seenHandles = new Set<string>();
  const rawCandidates: Array<{ url: string; lastmodMs: number; extraText: string; raw: any }> = [];
  let activeOrigin = startOrigin;

  const collectShopifyProduct = (raw: any) => {
    if (!raw || raw.published_at === null) return;
    const rawHandle = typeof raw.handle === 'string' ? raw.handle.trim() : '';
    if (!rawHandle) return;
    let decodedHandle = rawHandle.toLowerCase();
    try {
      decodedHandle = decodeURIComponent(rawHandle).toLowerCase().trim();
    } catch {}
    if (seenHandles.has(decodedHandle)) return;
    seenHandles.add(decodedHandle);

    const productUrl = `${activeOrigin}/products/${rawHandle}`;
    if (isUrlAlreadyInStoreIndex(storeSlug, productUrl, index)) return;
    const lm = Date.parse(raw?.updated_at || raw?.published_at || raw?.created_at || '') || 0;
    const extraText = [raw?.title, raw?.product_type].filter(Boolean).join(' ');
    rawCandidates.push({ url: productUrl, lastmodMs: lm, extraText, raw });
  };

  // For Telemart, also sweep core TV & Appliance collections explicitly so older high-value launches
  // (e.g., Haier H50S800UX) are never starved behind newly added accessories/long-tail pages.
  let hit429 = false;
  if (storeSlug === 'telemart') {
    const coreCollections = [
      'tv-video',
      'led-tv',
      'air-conditioners',
      'refrigerators',
      'washing-machines',
      'smart-phones',
      'laptops',
    ];
    for (const col of coreCollections) {
      if (hit429) break;
      for (let page = 1; page <= 2; page++) {
        const colUrl = `${activeOrigin}/collections/${col}/products.json?limit=250&page=${page}`;
        try {
          const res = await fetchWithBackoff<{ products?: any[] }>(colUrl, {
            headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/json' },
            timeout: 20000,
            maxRetries: 1,
            baseBackoffMs: 2500,
          });
          const items = Array.isArray(res.data?.products) ? res.data.products : [];
          if (items.length === 0) break;
          for (const raw of items) collectShopifyProduct(raw);
          if (items.length < 250) break;
          await delay(1500);
        } catch (err: any) {
          const status = err?.response?.status;
          console.warn(`[Discover ${storeSlug}] Collection ${col} p${page} warning: ${status || err?.message || err}`);
          if (status === 429) {
            console.warn(`[Discover ${storeSlug}] Pausing Telemart sweeps cleanly to respect HTTP 429.`);
            hit429 = true;
            break;
          }
          break;
        }
      }
    }
  }

  for (let page = 1; page <= maxPages; page++) {
    if (hit429) break;
    const apiUrl = `${activeOrigin}/products.json?limit=250&page=${page}`;
    try {
      const res = await fetchWithBackoff<{ products?: any[] }>(apiUrl, {
        headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/json' },
        timeout: 20000,
        maxRetries: 1,
        baseBackoffMs: storeSlug === 'telemart' ? 3500 : 2500,
      });
      try {
        const finalResUrl: string = res.request?.res?.responseUrl || '';
        if (finalResUrl) activeOrigin = new URL(finalResUrl).origin;
      } catch {}

      const items = Array.isArray(res.data?.products) ? res.data.products : [];
      if (items.length === 0) break;
      for (const raw of items) collectShopifyProduct(raw);

      if (items.length < 250) break;
      await delay(storeSlug === 'telemart' ? 1500 : 1200);
    } catch (err: any) {
      const status = err?.response?.status;
      console.warn(`[Discover ${storeSlug}] Page ${page} warning: ${status || err?.message || err}`);
      if (status === 429) {
        console.warn(`[Discover ${storeSlug}] Pausing ${storeSlug} sweeps cleanly to respect HTTP 429.`);
      }
      break;
    }
  }

  // Tiered priority sort: Tier 1 (100) > Tier 2 (50) > Tier 3 (10), then newest lastmod DESC
  const candidates = sortDiscoveryCandidates(rawCandidates);
  stats.tierCounts = summarizeDiscoveryTiers(candidates);
  stats.candidatesDiscovered = candidates.length;
  console.log(`[Discover ${storeSlug}] Priority tiers: T1=${stats.tierCounts.tier1}, T2=${stats.tierCounts.tier2}, T3=${stats.tierCounts.tier3}`);
  if (dryRun) {
    console.log(`[Discover ${storeSlug}] Top 5 prioritized:`, candidates.slice(0, 5).map((c) => `[T${c.tier}] ${c.url}`));
    const h50Match = candidates.find((c) => /h50s800ux/i.test(c.url));
    if (h50Match) {
      console.log(`[Discover ${storeSlug}] FOUND H50S800UX: [T${h50Match.tier}, score=${h50Match.tierScore}] ${h50Match.url}`);
    }
    return stats;
  }
  const deadline = Date.now() + PER_STORE_MAX_DURATION_MS;
  let ingestedCount = 0;

  for (const cand of candidates) {
    const raw = cand.raw;
    if (ingestedCount >= maxPerStore || Date.now() > deadline) break;
    stats.probed++;
    try {
      const variantsToIngest =
        storeSlug === 'telemart'
          ? shopifyParser.extractAllVariantsFromShopifyProduct(raw, activeOrigin)
          : (() => {
              const single = shopifyParser.extractFromShopifyProduct(raw, activeOrigin);
              return single ? [single] : [];
            })();

      if (variantsToIngest.length === 0) {
        stats.skippedUnpricedOrInvalid++;
        continue;
      }

      const shopifyImg = extractShopifyPrimaryImageUrl(raw);
      const validator = storeSlug === 'al-fatah' ? alFatahValidator : shopifyParser;
      let anyIngested = false;

      for (const extracted of variantsToIngest) {
        if (!extracted || !extracted.price || extracted.price <= 0) {
          stats.skippedUnpricedOrInvalid++;
          continue;
        }
        extracted.storeSlug = storeSlug;
        extracted.description = cleanPlainDescription(extracted.description);
        if (shopifyImg) {
          extracted.imageUrl = shopifyImg;
        }
        const validated = (validator as any).validateProduct(extracted);
        if (!validated) {
          stats.skippedUnpricedOrInvalid++;
          continue;
        }
        const ingRes = await ingestion.ingest(validated, storeId, dryRun, { allowCreate: true });
        if (recordIngestionResult(ingRes, stats, createdProductIds)) {
          anyIngested = true;
        }
      }
      if (anyIngested) {
        ingestedCount++;
      }
    } catch (err: any) {
      stats.errors++;
      if (stats.errors <= 5) {
        console.warn(`[Discover ${storeSlug}] Error on ${raw?.handle}: ${err?.message || err}`);
      }
    }
  }

  return stats;
}

async function discoverShophive(params: {
  storeId: string;
  index: PreloadedStoreIndex;
  ingestion: PriceIngestionService;
  maxPerStore: number;
  shophiveMaxPages: number | null;
  dryRun: boolean;
  createdProductIds: Set<string>;
}): Promise<StoreDiscoveryStats> {
  const { storeId, index, ingestion, maxPerStore, shophiveMaxPages, dryRun, createdProductIds } = params;
  const stats = createEmptyStats(index.totalRowsLoaded);
  const scraper = new ShophiveScraper();
  const seenQueue = new Set<string>();
  const rawCandidates: Array<{ url: string; categoryHint: string; lastmodMs: number; extraText: string }> = [];

  // Increment 14 fix: Shophive ignores ?product_list_order=newest AND hard-caps page size at 16/page.
  // Paginate cleanly via ?p=1..N and include dedicated flagship brand/model subcategories (e.g. /apple/iphone/18-pro).
  const categoryDefs: Array<{ url: string; categoryHint: string; maxPages: number }> = [
    ...SHOPHIVE_DISCOVERY_CATEGORIES,
    ...(STORE_CATEGORY_MAP.shophive || []).map((c) => ({
      url: c.url.split('#')[0].split('?')[0].replace(/\/+$/, ''),
      categoryHint: c.categorySlug,
      maxPages: 8,
    })),
  ];
  const seenCats = new Set<string>();

  for (const cat of categoryDefs) {
    const cleanCat = cat.url.replace(/\/+$/, '');
    if (seenCats.has(cleanCat)) continue;
    seenCats.add(cleanCat);

    const pagesToCrawl = shophiveMaxPages ? Math.min(cat.maxPages, shophiveMaxPages) : cat.maxPages;
    let prevSig = '';
    for (let page = 1; page <= pagesToCrawl; page++) {
      const pageUrl = page === 1 ? cleanCat : `${cleanCat}?p=${page}`;
      try {
        const res = await fetchWithBackoff<string>(pageUrl, {
          headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
          timeout: 20000,
          maxRetries: 2,
        });
        const $ = cheerio.load(String(res.data || ''));
        const pageHrefs: string[] = [];
        $('li.product-item, .product-item').each((_, el) => {
          const cardText = $(el).text();
          // Skip explicitly unpriced / Coming Soon cards up front
          if (/\bcoming\s*soon\b/i.test(cardText) && !parsePrice($(el).find('.price').first().text())) {
            return;
          }
          const rawHref =
            $(el).find('a.product-item-link').first().attr('href') ||
            $(el).find('a.product-item-photo').first().attr('href') ||
            '';
          if (!rawHref) return;
          const cleanUrl = rawHref.split('#')[0].split('?')[0].trim();
          if (
            !cleanUrl.startsWith('https://www.shophive.com/') ||
            /\/(checkout|customer|wishlist|contact|catalogsearch)\b/i.test(cleanUrl)
          ) {
            return;
          }
          pageHrefs.push(cleanUrl);
          const key = normalizeCanonicalUrlKey(cleanUrl);
          if (seenQueue.has(key)) return;
          if (isUrlAlreadyInStoreIndex('shophive', cleanUrl, index)) return;
          seenQueue.add(key);
          rawCandidates.push({ url: cleanUrl, categoryHint: cat.categoryHint, lastmodMs: 0, extraText: cat.categoryHint });
        });

        if (pageHrefs.length === 0) break;
        const sig = pageHrefs.slice(0, 5).join('|');
        if (sig === prevSig) break;
        prevSig = sig;
        // Stop early when last page had fewer than 16 items (Shophive fixed page size)
        const totalCardsOnPage = $('li.product-item, .product-item').length;
        if (totalCardsOnPage < 16) break;
        await delay(160);
      } catch (err: any) {
        console.warn(`[Discover Shophive] Page ${pageUrl} warning: ${err?.message || err}`);
        break;
      }
    }
  }
  console.log(`[Discover Shophive] Swept ${seenCats.size} paginated categories/subcategories; ${rawCandidates.length} unseen candidates queued.`);

  const candidates = sortDiscoveryCandidates(rawCandidates);
  stats.tierCounts = summarizeDiscoveryTiers(candidates);
  stats.candidatesDiscovered = candidates.length;
  console.log(`[Discover Shophive] Priority tiers: T1=${stats.tierCounts.tier1}, T2=${stats.tierCounts.tier2}, T3=${stats.tierCounts.tier3}`);
  if (dryRun) {
    console.log(`[Discover Shophive] Top 5 prioritized:`, candidates.slice(0, 5).map((c) => `[T${c.tier}] ${c.url}`));
    return stats;
  }
  const maxProbes = Math.min(candidates.length, Math.max(maxPerStore * 3, 60));
  const deadline = Date.now() + PER_STORE_MAX_DURATION_MS;
  let ingestedCount = 0;
  let cursor = 0;

  async function worker() {
    while (true) {
      if (ingestedCount >= maxPerStore || Date.now() > deadline) break;
      const idx = cursor++;
      if (idx >= maxProbes) break;
      const cand = candidates[idx];
      stats.probed++;

      try {
        await delay(200 + Math.floor(Math.random() * 120));
        const res = await fetchWithBackoff<string>(cand.url, {
          headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
          timeout: 18000,
          maxRetries: 2,
        });
        const html = String(res.data || '');
        const finalUrl = res.request?.res?.responseUrl || cand.url;
        if (!html || isSoft404Html(html, finalUrl)) {
          stats.skippedUnpricedOrInvalid++;
          continue;
        }

        const ext = scraper.extractProductFromHtml(html, finalUrl, cand.categoryHint);
        if (!ext || !ext.price || ext.price <= 0) {
          stats.skippedUnpricedOrInvalid++;
          continue;
        }
        const validated = (scraper as any).validateProduct(ext);
        if (!validated) {
          stats.skippedUnpricedOrInvalid++;
          continue;
        }

        const ingRes = await ingestion.ingest(validated, storeId, dryRun, {
          allowCreate: true,
          categorySlugHint: cand.categoryHint,
        });
        if (recordIngestionResult(ingRes, stats, createdProductIds)) {
          ingestedCount++;
        }
      } catch (err: any) {
        stats.errors++;
        if (stats.errors <= 5) {
          console.warn(`[Discover Shophive] Error on ${cand.url}: ${err?.message || err}`);
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(3, Math.max(1, maxProbes)) }, () => worker()));
  return stats;
}

async function discoverNaheed(params: {
  storeId: string;
  index: PreloadedStoreIndex;
  ingestion: PriceIngestionService;
  maxPerStore: number;
  dryRun: boolean;
  createdProductIds: Set<string>;
}): Promise<StoreDiscoveryStats> {
  const { storeId, index, ingestion, maxPerStore, dryRun, createdProductIds } = params;
  const stats = createEmptyStats(index.totalRowsLoaded);
  const scraper = new NaheedScraper();
  const { node, apiKey, collection } = scraper.getTypesenseConfig();
  const seenKeys = new Set<string>();
  const rawCandidates: Array<{ url: string; lastmodMs: number; extraText: string; doc: any }> = [];

  const filterBy = 'product_status:=1 && price:>0 && stock_status:=true';
  for (let page = 1; page <= 6; page++) {
    const qs = new URLSearchParams({
      q: '*',
      query_by: 'name',
      filter_by: filterBy,
      sort_by: 'created_at:desc',
      per_page: '250',
      page: String(page),
      exclude_fields: 'vect3',
    });
    const url = `https://${node}/collections/${collection}/documents/search?${qs.toString()}`;
    try {
      const res = await fetchWithBackoff<any>(url, {
        headers: {
          'X-TYPESENSE-API-KEY': apiKey,
          'User-Agent': BULK_BROWSER_USER_AGENT,
          Accept: 'application/json',
        },
        timeout: 20000,
        maxRetries: 3,
      });
      const hits: any[] = Array.isArray(res.data?.hits) ? res.data.hits : [];
      if (hits.length === 0) break;

      for (const hit of hits) {
        const doc = hit?.document;
        if (!doc) continue;
        const uk = String(doc.url_key || '').toLowerCase().trim();
        const rawUrl = doc.url
          ? String(doc.url).startsWith('http')
            ? String(doc.url)
            : `https://www.naheed.pk/${String(doc.url).replace(/^\/+/, '')}`
          : uk
            ? `https://www.naheed.pk/${uk}`
            : '';
        if (!rawUrl) continue;
        const dedupKey = uk || normalizeCanonicalUrlKey(rawUrl);
        if (seenKeys.has(dedupKey)) continue;
        seenKeys.add(dedupKey);
        if (isUrlAlreadyInStoreIndex('naheed', rawUrl, index)) continue;
        const lmRaw = doc.updated_at ?? doc.created_at ?? 0;
        const lastmodMs = typeof lmRaw === 'number'
          ? (lmRaw < 1e12 ? lmRaw * 1000 : lmRaw)
          : (Date.parse(String(lmRaw)) || 0);
        const catText = Array.isArray(doc.category) ? doc.category.join(' ') : String(doc.category || '');
        rawCandidates.push({
          url: rawUrl,
          lastmodMs,
          extraText: [doc.name, catText].filter(Boolean).join(' '),
          doc,
        });
      }

      if (hits.length < 250) break;
      await delay(150);
    } catch (err: any) {
      console.warn(`[Discover Naheed] Typesense page ${page} warning: ${err?.message || err}`);
      break;
    }
  }

  const candidates = sortDiscoveryCandidates(rawCandidates);
  stats.tierCounts = summarizeDiscoveryTiers(candidates);
  stats.candidatesDiscovered = candidates.length;
  console.log(`[Discover Naheed] Priority tiers: T1=${stats.tierCounts.tier1}, T2=${stats.tierCounts.tier2}, T3=${stats.tierCounts.tier3}`);
  if (dryRun) {
    console.log(`[Discover Naheed] Top 5 prioritized:`, candidates.slice(0, 5).map((c) => `[T${c.tier}] ${c.url}`));
    return stats;
  }
  const deadline = Date.now() + PER_STORE_MAX_DURATION_MS;
  let ingestedCount = 0;

  for (const cand of candidates) {
    const doc = cand.doc;
    if (ingestedCount >= maxPerStore || Date.now() > deadline) break;
    stats.probed++;
    try {
      const prod = scraper.extractProductFromTypesenseDoc(doc);
      if (!prod || !prod.price || prod.price <= 0) {
        stats.skippedUnpricedOrInvalid++;
        continue;
      }
      prod.description = cleanPlainDescription(prod.description);
      const ingRes = await ingestion.ingest(prod, storeId, dryRun, {
        allowCreate: true,
        categorySlugHint: naheedCategoryHintFromDoc(doc),
      });
      if (recordIngestionResult(ingRes, stats, createdProductIds)) {
        ingestedCount++;
      }
    } catch (err: any) {
      stats.errors++;
      if (stats.errors <= 5) {
        console.warn(`[Discover Naheed] Error on ${doc?.url_key || doc?.sku}: ${err?.message || err}`);
      }
    }
  }

  return stats;
}

async function ensureAllCreatedCategorized(supabase: any, productIds: Set<string>): Promise<number> {
  if (productIds.size === 0) return 0;
  const { data: fallbackCat } = await supabase
    .from('categories')
    .select('id')
    .eq('slug', 'electronics')
    .single();
  if (!fallbackCat?.id) return 0;

  let fixed = 0;
  const ids = Array.from(productIds);
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const { data: uncat } = await supabase
      .from('products')
      .select('id')
      .in('id', slice)
      .is('category_id', null);
    if (uncat && uncat.length > 0) {
      const { error } = await supabase
        .from('products')
        .update({ category_id: fallbackCat.id, updated_at: new Date().toISOString() })
        .in('id', uncat.map((u: any) => u.id));
      if (!error) fixed += uncat.length;
    }
  }
  return fixed;
}

async function main() {
  const { stores, maxPerStore, shophiveMaxPages, shopifyMaxPages, dryRun, skipRefresh } = parseDiscoverArgs(process.argv.slice(2));
  if (stores.length === 0) {
    console.log(`[Discover New Products] No valid stores requested from [${CORE_STORES.join(', ')}].`);
    return;
  }

  const supabase = createBulkSupabaseClient();
  console.log(
    `=== Increment 11A Daily New-Product Discovery | stores=[${stores.join(',')}] | maxPerStore=${maxPerStore} | dryRun=${dryRun} ===`
  );

  // Pre-flight Supabase Free Tier 500 MB guardrail (abort new creation at 445 MB)
  const preStorage = await measureDbStorage(supabase);
  console.log(
    `[Discover New Products] Pre-flight DB Storage (${preStorage.source}): ${preStorage.databaseMb} MB / ${preStorage.quotaMb} MB (${preStorage.pctOfQuota}%)`
  );
  if (preStorage.databaseMb >= NEW_PRODUCT_STORAGE_ABORT_MB) {
    console.warn(
      `[Discover New Products] ABORTING new-product creation: DB size ${preStorage.databaseMb} MB >= ${NEW_PRODUCT_STORAGE_ABORT_MB} MB guardrail.`
    );
    return;
  }

  const { data: storeRows, error: storeErr } = await supabase
    .from('stores')
    .select('id, slug')
    .in('slug', stores)
    .eq('is_active', true);
  if (storeErr || !storeRows || storeRows.length === 0) {
    throw new Error(`Failed loading active stores: ${storeErr?.message || 'none'}`);
  }
  const storeIdBySlug = new Map<string, string>(storeRows.map((s: any) => [s.slug, s.id]));

  const ingestion = new PriceIngestionService();
  const createdProductIds = new Set<string>();
  const summaryByStore: Record<string, StoreDiscoveryStats> = {};
  const failedStores: Array<{ store: string; error: string }> = [];
  let totalIngested = 0;
  let totalNewProducts = 0;
  let totalNewVariants = 0;

  for (const storeSlug of stores) {
    const storeId = storeIdBySlug.get(storeSlug);
    if (!storeId) continue;

    try {
      // Re-check DB storage guardrail between stores
      const midStorage = await measureDbStorage(supabase);
      if (midStorage.databaseMb >= NEW_PRODUCT_STORAGE_ABORT_MB) {
        console.warn(
          `[Discover New Products] Stopping before ${storeSlug}: DB size ${midStorage.databaseMb} MB >= ${NEW_PRODUCT_STORAGE_ABORT_MB} MB guardrail.`
        );
        break;
      }

      console.log(`\n[Discover ${storeSlug}] Preloading existing prices index...`);
      const index = await preloadStorePrices(supabase, [storeSlug], { minimal: true });

      let stats: StoreDiscoveryStats;
      if (storeSlug === 'priceoye') {
        stats = await discoverPriceOye({ storeId, index, ingestion, maxPerStore, dryRun, createdProductIds });
      } else if (storeSlug === 'telemart') {
        stats = await discoverShopifyStore({
          storeSlug: 'telemart',
          storeId,
          startOrigin: 'https://www.telemart.pk',
          index,
          ingestion,
          maxPerStore,
          maxPages: shopifyMaxPages,
          dryRun,
          createdProductIds,
        });
      } else if (storeSlug === 'al-fatah') {
        stats = await discoverShopifyStore({
          storeSlug: 'al-fatah',
          storeId,
          startOrigin: 'https://alfatah.com.pk',
          index,
          ingestion,
          maxPerStore,
          maxPages: shopifyMaxPages,
          dryRun,
          createdProductIds,
        });
      } else if (storeSlug === 'shophive') {
        stats = await discoverShophive({ storeId, index, ingestion, maxPerStore, shophiveMaxPages, dryRun, createdProductIds });
      } else {
        stats = await discoverNaheed({ storeId, index, ingestion, maxPerStore, dryRun, createdProductIds });
      }

      summaryByStore[storeSlug] = stats;
      totalIngested += stats.ingestedOffers;
      totalNewProducts += stats.newProducts;
      totalNewVariants += stats.newVariants;
      console.log(`[Discover ${storeSlug} Done]`, JSON.stringify(stats));
    } catch (err: any) {
      const msg = err?.message || String(err);
      failedStores.push({ store: storeSlug, error: msg });
      console.error(`[Discover ${storeSlug}] Store failed — continuing with remaining stores:`, msg);
    }
  }

  let uncategorizedFixed = 0;
  if (!dryRun && createdProductIds.size > 0) {
    uncategorizedFixed = await ensureAllCreatedCategorized(supabase, createdProductIds);
  }

  let postStorage = null;
  if (!dryRun && !skipRefresh && totalIngested > 0) {
    postStorage = await finalizeBulkRun(supabase, 'Discover New Products');
  } else {
    postStorage = await measureDbStorage(supabase);
  }

  console.log(
    '\n[Discover New Products Final Summary]',
    JSON.stringify({
      dryRun,
      totalIngested,
      totalNewProducts,
      totalNewVariants,
      uncategorizedFixed,
      failedStores,
      stores: summaryByStore,
      databaseMb: postStorage?.databaseMb ?? null,
    }, null, 2)
  );

  if (failedStores.length === stores.length && stores.length > 0) {
    throw new Error(`All requested stores failed discovery: ${failedStores.map((f) => `${f.store} (${f.error})`).join('; ')}`);
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Discover New Products] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
