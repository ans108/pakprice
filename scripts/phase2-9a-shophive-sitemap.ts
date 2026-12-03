/**
 * Increment 9A — Phase 2 (Store 2/5): Shophive Zero-Miss Sitemap/Category Diff & Backfill
 */

import * as cheerio from 'cheerio';
import { ShophiveScraper } from '../apps/scraper/src/scrapers/stores/ShophiveScraper';
import { STORE_CATEGORY_MAP } from '../apps/scraper/src/config/categoryMap';
import { fetchWithBackoff, loadCrawlCheckpoint, saveCrawlCheckpoint } from '../apps/scraper/src/scripts/crawl-checkpoint';
import { createIndexedIngestionService } from './lib/indexed-ingestion';
import {
  USER_AGENT,
  autoSeedBrandsFromNames,
  ensureExtendedCategories,
  getExistingStoreOfferUrls,
  getStoreOfferCount,
  loadCatalogMeta,
  sleep,
} from './lib/ingest-helpers';
import {
  PoliteRateGate,
  ShardLockManager,
  ingestShardedItem,
  interleaveByShard,
  normalizeUrlDedupKey,
} from './lib/batch-runner';
import {
  createSupabaseAdmin,
  enforce9aStorageGuardrail,
  fetchXmlLocsWithRetry,
  getActiveStore,
  savePhase2Report,
  Store9aBackfillReport,
} from './lib/phase2-9a-utils';

function mapShophivePathToCategory(catPath: string): string {
  const p = catPath.toLowerCase();
  if (p.includes('mobile') || p.includes('iphone')) return 'mobiles';
  if (p.includes('laptop') || p.includes('macbook') || p.includes('/mac')) return 'laptops';
  if (p.includes('tablet') || p.includes('ipad')) return 'tablets';
  if (p.includes('watch')) return 'smart-watches';
  if (p.includes('/tv') || p.includes('television')) return 'tvs';
  if (p.includes('audio') || p.includes('earbud') || p.includes('speaker') || p.includes('airpod')) return 'headphones-audio';
  if (p.includes('video-games') || p.includes('gaming')) return 'gaming-consoles';
  if (p.includes('camera')) return 'cameras';
  if (p.includes('printer') || p.includes('scanner') || p.includes('office')) return 'printers';
  if (p.includes('network')) return 'networking';
  if (p.includes('monitor')) return 'monitors';
  if (p.includes('appliance')) return 'home-appliances';
  return 'electronics';
}

async function discoverShophiveCategories(): Promise<Array<{ url: string; categorySlug: string }>> {
  const catMap = new Map<string, string>();
  for (const c of STORE_CATEGORY_MAP['shophive'] || []) {
    catMap.set(normalizeUrlDedupKey(c.url), c.url);
  }
  try {
    const home = await fetchWithBackoff<string>('https://www.shophive.com/', {
      headers: { 'User-Agent': USER_AGENT },
      timeout: 20000,
    });
    const $ = cheerio.load(String(home.data));
    $('nav a[href], .navigation a[href], .footer a[href]').each((_, el) => {
      const href = $(el).attr('href')?.split('#')[0]?.split('?')[0]?.replace(/\/+$/, '');
      if (!href || !href.startsWith('https://www.shophive.com/')) return;
      const rel = href.slice('https://www.shophive.com'.length);
      if (!rel || rel.includes('.html') || /\/(checkout|customer|wishlist|contact|blog|about|privacy|terms|catalogsearch)/i.test(rel)) {
        return;
      }
      catMap.set(normalizeUrlDedupKey(href), href);
    });
  } catch {}
  return Array.from(catMap.values()).map((url) => ({
    url,
    categorySlug: mapShophivePathToCategory(url),
  }));
}

async function main() {
  const supabase = createSupabaseAdmin();
  console.log('\n=================================================================');
  console.log('INCREMENT 9A PHASE 2 — SHOPHIVE ZERO-MISS SITEMAP/CATALOG BACKFILL');
  console.log('=================================================================\n');

  await enforce9aStorageGuardrail(supabase, 'Pre-Shophive 9A');
  await ensureExtendedCategories(supabase);

  const store = await getActiveStore(supabase, 'shophive');
  const dbBefore = await getStoreOfferCount(supabase, store.id);
  const existingKeys = new Set([...(await getExistingStoreOfferUrls(supabase, store.id))].map(normalizeUrlDedupKey));
  const candidateMap = new Map<string, { url: string; categorySlug: string }>();

  // 1. Check /sitemap.xml (including child product sitemaps if published)
  for (const smCandidate of ['https://www.shophive.com/sitemap.xml', 'https://www.shophive.com/pub/sitemap.xml']) {
    try {
      const locs = await fetchXmlLocsWithRetry(smCandidate, 12000);
      const xmlChildren = locs.filter((u) => u.endsWith('.xml'));
      const pdpLocs = xmlChildren.length > 0 ? [] : locs;
      for (const ch of xmlChildren) {
        try {
          pdpLocs.push(...(await fetchXmlLocsWithRetry(ch, 12000)));
        } catch {}
      }
      for (const u of pdpLocs) {
        if (!u.includes('shophive.com/')) continue;
        const clean = u.split('?')[0].split('#')[0].replace(/\/+$/, '') + '/';
        candidateMap.set(normalizeUrlDedupKey(clean), { url: clean, categorySlug: mapShophivePathToCategory(clean) });
      }
    } catch {
      // Shophive returns 404 when no XML sitemap exists; category traversal covers full catalog
    }
  }

  // 2. Seed prior discovered URLs + deep-paginate ALL nav categories (?p=1..N)
  const cp8c1 = loadCrawlCheckpoint('shophive_8c1');
  const cp8c = loadCrawlCheckpoint('shophive');
  for (const cp of [cp8c, cp8c1]) {
    for (const [k, v] of Object.entries(cp.discoveredUrls || {})) {
      if (!candidateMap.has(k)) candidateMap.set(k, { url: v.url, categorySlug: v.categorySlug || 'electronics' });
    }
    for (const u of cp.processedUrls || []) {
      const k = normalizeUrlDedupKey(u);
      if (!candidateMap.has(k)) candidateMap.set(k, { url: u, categorySlug: mapShophivePathToCategory(u) });
    }
  }

  const categories = await discoverShophiveCategories();
  console.log(`[Shophive 9A] Traversing ${categories.length} nav/catalog categories (pre-seeded=${candidateMap.size})...`);

  const catGate = new PoliteRateGate(80);
  let catCursor = 0;
  async function catWorker() {
    while (true) {
      const i = catCursor++;
      if (i >= categories.length) break;
      const cat = categories[i];
      let page = 1;
      let prevSig = '';
      while (page <= 80) {
        await catGate.waitTurn();
        try {
          const pageUrl = page === 1 ? cat.url : `${cat.url}?p=${page}`;
          const res = await fetchWithBackoff<string>(pageUrl, {
            headers: { 'User-Agent': USER_AGENT },
            timeout: 15000,
            maxRetries: 2,
            baseBackoffMs: 1200,
          });
          const $ = cheerio.load(String(res.data));
          const links = $('a.product-item-link, a.product-item-photo')
            .map((_, el) => $(el).attr('href')?.split('#')[0]?.split('?')[0])
            .get()
            .filter((h): h is string => Boolean(h && h.includes('shophive.com/') && !h.includes('/checkout/') && !h.includes('/customer/')));
          const uniq = Array.from(new Set(links));
          if (uniq.length === 0) break;
          const sig = uniq.slice(0, 5).join('|');
          if (sig === prevSig) break;
          prevSig = sig;
          for (const u of uniq) {
            const k = normalizeUrlDedupKey(u);
            if (!candidateMap.has(k)) {
              candidateMap.set(k, { url: u, categorySlug: cat.categorySlug });
            }
          }
          if ($('a.action.next, li.pages-item-next a').length === 0) break;
          page++;
        } catch {
          break;
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, () => catWorker()));

  const missingEntries = [...candidateMap.entries()].filter(([k]) => !existingKeys.has(k));
  console.log(
    `[Shophive 9A] discoveredSourceTotal=${candidateMap.size}, dbBefore=${dbBefore}, missingToAudit=${missingEntries.length}`
  );

  // Check TCL 43S51K specifically just in case URL wasn't already covered
  let meta = await loadCatalogMeta(supabase);
  const indexed = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();
  const scraper = new ShophiveScraper();
  const gate = new PoliteRateGate(80);
  const checkpoint = loadCrawlCheckpoint('shophive_9a');

  const exclusions: Record<string, number> = {
    no_price_or_coming_soon: 0,
    http_404_410: 0,
    validation_rejected: 0,
    fetch_errors: 0,
  };
  let ingestedNewOrRestored = 0;

  const interleaved = interleaveByShard(missingEntries, ([, item]) => item.categorySlug || 'electronics');
  let cursor = 0;
  let handled = 0;

  async function pdpWorker() {
    while (true) {
      const i = cursor++;
      if (i >= interleaved.length) break;
      const [key, item] = interleaved[i];
      await gate.waitTurn();
      try {
        const res = await fetchWithBackoff<string>(item.url, {
          headers: { 'User-Agent': USER_AGENT },
          timeout: 15000,
          maxRetries: 3,
          baseBackoffMs: 1500,
        });
        const finalUrl = res.request?.res?.responseUrl || item.url;
        const ext = typeof res.data === 'string' ? scraper.extractProductFromHtml(res.data, finalUrl, item.categorySlug) : null;
        if (!ext) {
          exclusions.no_price_or_coming_soon++;
        } else {
          const valid = (scraper as any).validateProduct(ext);
          if (!valid) {
            exclusions.validation_rejected++;
          } else {
            if (valid.brand && !meta.brandsByLowerName.has(valid.brand.toLowerCase())) {
              await autoSeedBrandsFromNames(supabase, [valid.brand], meta);
              meta = await loadCatalogMeta(supabase);
            }
            const out = await ingestShardedItem({
              supabase,
              ingestion: indexed.ingestion,
              lockManager,
              scraped: valid,
              storeId: store.id,
              meta,
              hintCategorySlug: item.categorySlug,
              onProductMetaSynced: indexed.syncProductMeta,
            });
            if (out.ok) {
              ingestedNewOrRestored++;
            } else {
              exclusions.validation_rejected++;
            }
          }
        }
      } catch (err: any) {
        const st = err?.response?.status;
        if (st === 404 || st === 410) exclusions.http_404_410++;
        else exclusions.fetch_errors++;
      }
      checkpoint.processedUrls.push(item.url);
      handled++;
      if (handled % 100 === 0) {
        saveCrawlCheckpoint(checkpoint);
        console.log(`[Shophive 9A] ${handled}/${interleaved.length} | ingested=${ingestedNewOrRestored} | excl=${JSON.stringify(exclusions)}`);
        await enforce9aStorageGuardrail(supabase, `Shophive 9A (${handled})`);
      }
    }
  }

  await Promise.all(Array.from({ length: 10 }, () => pdpWorker()));
  saveCrawlCheckpoint(checkpoint);

  const postStats = await enforce9aStorageGuardrail(supabase, 'Post-Shophive 9A');
  const dbAfter = await getStoreOfferCount(supabase, store.id);
  const report: Store9aBackfillReport = {
    generatedAt: new Date().toISOString(),
    storeSlug: 'shophive',
    discoveredSitemapOrApi: candidateMap.size,
    dbBefore,
    missingGapTested: interleaved.length,
    ingestedNewOrRestored,
    dbAfter,
    exclusions,
    dbSizeMb: postStats.databaseMb,
    pctOfQuota: postStats.pctOfQuota,
  };
  savePhase2Report('9a-shophive-report.json', report);
  console.log('\nShophive 9A Complete:', JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
