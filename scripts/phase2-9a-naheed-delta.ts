/**
 * Increment 9A — Phase 2 (Store 5/5): Naheed Active Typesense Delta & Checkpoint Retry Backfill
 * Retries any failed URLs from 8D checkpoint and diffs live Typesense in-stock active catalog
 * against Naheed offers in PakPrice DB while skipping old OOS archive under 435 MB guardrail.
 */

import { decodeHtmlEntities } from '@pakprice/shared';
import { NaheedScraper } from '../apps/scraper/src/scrapers/stores/NaheedScraper';
import { normalizeWhitespace } from '../apps/scraper/src/utils/scraperUtils';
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
  ShardLockManager,
  computeShardKey,
  ingestShardedItem,
  interleaveByShard,
  normalizeUrlDedupKey,
} from './lib/batch-runner';
import {
  createSupabaseAdmin,
  enforce9aStorageGuardrail,
  getActiveStore,
  savePhase2Report,
  Store9aBackfillReport,
} from './lib/phase2-9a-utils';

async function queryTypesense(node: string, apiKey: string, collection: string, params: Record<string, string | number>) {
  const qs = new URLSearchParams({
    q: '*',
    query_by: 'name',
    exclude_fields: 'vect3',
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
  });
  const res = await fetchWithBackoff<any>(
    `https://${node}/collections/${collection}/documents/search?${qs.toString()}`,
    {
      headers: { 'X-TYPESENSE-API-KEY': apiKey, 'User-Agent': USER_AGENT, Accept: 'application/json' },
      timeout: 20000,
      maxRetries: 4,
      baseBackoffMs: 1500,
    }
  );
  return res.data;
}

async function fetchPartitionedInStock(node: string, apiKey: string, collection: string): Promise<{ expected: number; docs: any[] }> {
  const baseFilter = 'price:>0 && product_status:=1 && stock_status:=true';
  const probe = await queryTypesense(node, apiKey, collection, { filter_by: baseFilter, per_page: 0 });
  const expected = probe.found || 0;
  const collected = new Map<string, any>();

  const collectPages = async (filterBy: string, totalFound: number) => {
    const pages = Math.ceil(Math.min(totalFound, 1000) / 250);
    for (let page = 1; page <= pages; page++) {
      await sleep(100);
      const r = await queryTypesense(node, apiKey, collection, {
        filter_by: filterBy,
        per_page: 250,
        page,
        sort_by: 'price:asc',
      });
      for (const h of r.hits || []) {
        const d = h.document;
        const k = String(d?.id || d?.url_key || d?.sku || '');
        if (k && !collected.has(k)) collected.set(k, d);
      }
    }
  };

  const splitBucket = async (minP: number, maxP: number, depth = 0) => {
    const filter = `${baseFilter} && price:>=${minP} && price:<=${maxP}`;
    const r = await queryTypesense(node, apiKey, collection, { filter_by: filter, per_page: 0, facet_by: 'category', max_facet_values: 250 });
    const found = r.found || 0;
    if (found === 0) return;
    if (found <= 1000) {
      await collectPages(filter, found);
      return;
    }
    if (maxP - minP <= 1 || depth >= 14) {
      const facets: any[] = r.facet_counts?.[0]?.counts || [];
      if (facets.length > 0) {
        for (const f of facets) {
          const cf = `${filter} && category:=\`${String(f.value).replace(/`/g, '')}\``;
          const cr = await queryTypesense(node, apiKey, collection, { filter_by: cf, per_page: 0 });
          await collectPages(cf, cr.found || 0);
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

  for (const [lo, hi] of [[1, 500], [501, 2000], [2001, 10000], [10001, 100000], [100001, 5000000]] as const) {
    await splitBucket(lo, hi, 0);
  }
  return { expected, docs: Array.from(collected.values()) };
}

async function main() {
  const supabase = createSupabaseAdmin();
  console.log('\n=================================================================');
  console.log('INCREMENT 9A PHASE 2 — NAHEED IN-STOCK DELTA & FAILED RETRY');
  console.log('=================================================================\n');

  await enforce9aStorageGuardrail(supabase, 'Pre-Naheed 9A');
  await ensureExtendedCategories(supabase);

  const store = await getActiveStore(supabase, 'naheed');
  const dbBefore = await getStoreOfferCount(supabase, store.id);
  const existingKeys = new Set([...(await getExistingStoreOfferUrls(supabase, store.id))].map(normalizeUrlDedupKey));
  const scraper = new NaheedScraper();
  const { node, apiKey, collection } = scraper.getTypesenseConfig();

  const cp8d = loadCrawlCheckpoint('naheed-8d');
  const priorFailedKeys = Object.keys(cp8d.failedUrls || {});
  console.log(`[Naheed 9A] 8D checkpoint remainingFailedUrls=${priorFailedKeys.length}, dbBefore=${dbBefore}`);

  const { expected, docs } = await fetchPartitionedInStock(node, apiKey, collection);
  const missingDocs: Array<{ scraped: any; categoryHint: string }> = [];
  const brandSet = new Set<string>();
  let parseRejected = 0;

  for (const doc of docs) {
    const val = scraper.extractProductFromTypesenseDoc(doc);
    if (!val) {
      parseRejected++;
      continue;
    }
    const k = normalizeUrlDedupKey(val.sourceUrl);
    if (existingKeys.has(k) && !priorFailedKeys.some((fk) => normalizeUrlDedupKey(fk) === k)) {
      continue;
    }
    if (existingKeys.has(k)) {
      delete cp8d.failedUrls[`naheed.pk/${doc.url_key || ''}`];
      continue;
    }
    if (val.brand) brandSet.add(normalizeWhitespace(decodeHtmlEntities(val.brand)));
    const cats = Array.isArray(doc.category) ? doc.category.map(String) : [];
    missingDocs.push({ scraped: val, categoryHint: [...cats].reverse().join(' ') || 'electronics' });
  }

  console.log(
    `[Naheed 9A] liveInStockTypesense=${expected} (fetched=${docs.length}), missingNewInStock=${missingDocs.length}`
  );

  let meta = await loadCatalogMeta(supabase);
  await autoSeedBrandsFromNames(supabase, brandSet, meta);
  meta = await loadCatalogMeta(supabase);

  const indexed = await createIndexedIngestionService(supabase);
  const lockManager = new ShardLockManager();
  const interleaved = interleaveByShard(missingDocs, (d) => computeShardKey(d.scraped.name, d.scraped.brand, meta));

  let ingestedNewOrRestored = 0;
  const exclusions: Record<string, number> = {
    parse_rejected: parseRejected,
    validation_rejected: 0,
    fetch_errors: 0,
  };

  let cursor = 0;
  let handled = 0;
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= interleaved.length) break;
      const item = interleaved[i];
      try {
        const out = await ingestShardedItem({
          supabase,
          ingestion: indexed.ingestion,
          lockManager,
          scraped: item.scraped,
          storeId: store.id,
          meta,
          hintCategorySlug: item.categoryHint,
          onProductMetaSynced: indexed.syncProductMeta,
        });
        if (out.ok) ingestedNewOrRestored++;
        else exclusions.validation_rejected++;
      } catch {
        exclusions.fetch_errors++;
      }
      handled++;
      if (handled % 100 === 0) {
        await enforce9aStorageGuardrail(supabase, `Naheed 9A (${handled}/${interleaved.length})`);
      }
    }
  }

  await Promise.all(Array.from({ length: 12 }, () => worker()));
  saveCrawlCheckpoint(cp8d);

  const postStats = await enforce9aStorageGuardrail(supabase, 'Post-Naheed 9A');
  const dbAfter = await getStoreOfferCount(supabase, store.id);
  const report: Store9aBackfillReport = {
    generatedAt: new Date().toISOString(),
    storeSlug: 'naheed',
    discoveredSitemapOrApi: expected,
    dbBefore,
    missingGapTested: interleaved.length,
    ingestedNewOrRestored,
    dbAfter,
    exclusions,
    dbSizeMb: postStats.databaseMb,
    pctOfQuota: postStats.pctOfQuota,
  };
  savePhase2Report('9a-naheed-report.json', report);
  console.log('\nNaheed 9A Complete:', JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
