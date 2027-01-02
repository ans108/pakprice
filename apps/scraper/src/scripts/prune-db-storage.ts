/**
 * Safe Batched Supabase PostgreSQL Storage Auto-Pruning Script.
 *
 * Defaults strictly to `--dry-run` (ZERO database writes). Pass `--apply` only
 * after reviewing the dry-run audit.
 *
 * Strict Safety Guardrails:
 *   - NEVER deletes active `products`, active `product_variants`, active `prices`,
 *     `product_slug_redirects`, `price_alerts`, `favorites`, or user records.
 *   - Keeps 100% of `price_history` rows from the last 90 days untouched.
 *   - For `price_history` older than 90 days, prunes ONLY redundant consecutive unchanged
 *     rows (same variant_id, store_id, price, in_stock as previous row), always preserving
 *     earliest, latest, pre-cutoff anchor, and every real price/stock transition.
 *   - Prunes `price_history` and leftover `prices` for retired stores (`is_active = false`)
 *     older than 30 days ONLY if unreferenced by active `price_alerts` or `favorites`.
 *   - Prunes `scrape_logs` and `scrape_jobs` older than 30 days.
 *   - Deletes in small ID-batched chunks (default 1,000 rows/batch) with retry/backoff
 *     so Postgres never hits statement_timeout (57014). Never runs VACUUM FULL.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/prune-db-storage.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/prune-db-storage.ts --apply
 */

import dotenv from 'dotenv';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createBulkSupabaseClient } from '../utils/bulkRefreshHelpers';
import {
  selectRedundantOlderPriceHistoryIds,
  type PriceHistoryPoint,
} from '../utils/priceHistoryRetention';

export { selectRedundantOlderPriceHistoryIds, type PriceHistoryPoint };

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const DEFAULT_HISTORY_RETENTION_DAYS = 90;
const DEFAULT_LOG_RETENTION_DAYS = 30;
const DEFAULT_BATCH_SIZE = 1000;
const RETRY_BACKOFFS_MS = [500, 1500, 3000] as const;

function parseArgInt(argv: string[], prefix: string, fallback: number, min: number, max: number): number {
  const found = argv.find((a) => a.startsWith(prefix));
  if (!found) return fallback;
  const n = parseInt(found.slice(prefix.length), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

async function withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let lastErr: any;
  for (let attempt = 0; attempt <= RETRY_BACKOFFS_MS.length; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      if (attempt === RETRY_BACKOFFS_MS.length) break;
      const backoff = RETRY_BACKOFFS_MS[attempt];
      console.warn(`[Prune DB] ${label} failed (attempt ${attempt + 1}): ${err?.code || ''} ${err?.message || err} — retrying in ${backoff}ms`);
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
  throw new Error(`${label} failed after retries: ${lastErr?.message || lastErr}`);
}

async function deleteIdsInBatches(
  supabase: SupabaseClient,
  table: string,
  ids: string[],
  batchSize: number
): Promise<number> {
  if (ids.length === 0) return 0;
  let deleted = 0;
  for (let i = 0; i < ids.length; i += batchSize) {
    const chunk = ids.slice(i, i + batchSize);
    await withRetry(`delete ${table} batch ${Math.floor(i / batchSize) + 1}`, async () => {
      const { error } = await supabase.from(table).delete().in('id', chunk);
      if (error) throw error;
    });
    deleted += chunk.length;
  }
  return deleted;
}

async function loadIdsOlderThan(
  supabase: SupabaseClient,
  table: string,
  dateColumn: string,
  cutoffIso: string,
  extraFilter?: (q: any) => any
): Promise<Array<{ id: string; variant_id?: string }>> {
  const results: Array<{ id: string; variant_id?: string }> = [];
  let lastId: string | null = null;
  const PAGE = 1000;
  const selectCols = table === 'price_history' || table === 'prices' ? 'id, variant_id' : 'id';

  while (true) {
    const pageData: Array<{ id: string; variant_id?: string }> = await withRetry(
      `scan ${table} after id=${lastId ?? 'start'}`,
      async () => {
        let q = supabase
          .from(table)
          .select(selectCols)
          .lt(dateColumn, cutoffIso)
          .order('id', { ascending: true })
          .limit(PAGE);
        if (extraFilter) q = extraFilter(q);
        if (lastId) q = q.gt('id', lastId);
        const { data, error } = await q;
        if (error) throw error;
        return (data || []) as unknown as Array<{ id: string; variant_id?: string }>;
      }
    );
    if (pageData.length === 0) break;
    lastId = String(pageData[pageData.length - 1].id);
    for (const r of pageData) results.push(r);
    if (pageData.length < PAGE) break;
  }
  return results;
}

async function loadOldPriceHistoryCandidates(
  supabase: SupabaseClient,
  cutoffIso: string
): Promise<{
  olderRows: PriceHistoryPoint[];
  fullSeriesRows: PriceHistoryPoint[];
}> {
  const olderRows: PriceHistoryPoint[] = [];
  let lastId: string | null = null;
  const PAGE = 1000;

  // 1. Keyset-scan ONLY price_history rows older than cutoff (small bounded scan!)
  while (true) {
    const pageData: any[] = await withRetry(`scan old price_history after id=${lastId ?? 'start'}`, async () => {
      let q = supabase
        .from('price_history')
        .select('id, variant_id, store_id, price, in_stock, scraped_at')
        .lt('scraped_at', cutoffIso)
        .order('id', { ascending: true })
        .limit(PAGE);
      if (lastId) q = q.gt('id', lastId);
      const { data, error } = await q;
      if (error) throw error;
      return (data || []) as any[];
    });
    if (pageData.length === 0) break;
    lastId = String(pageData[pageData.length - 1].id);
    for (const r of pageData) {
      olderRows.push({
        id: String(r.id),
        variant_id: String(r.variant_id),
        store_id: String(r.store_id),
        price: Number(r.price),
        in_stock: Boolean(r.in_stock),
        scraped_at: String(r.scraped_at),
      });
    }
    if (pageData.length < PAGE) break;
  }

  if (olderRows.length === 0) {
    return { olderRows: [], fullSeriesRows: [] };
  }

  // 2. Fetch full series context ONLY for affected variant_ids using keyset pagination
  //    (avoids PostgREST's 1,000-row cap while preserving pre-cutoff anchor + latest point)
  const affectedVariantIds = Array.from(new Set(olderRows.map((r) => r.variant_id)));
  const affectedSeriesKeys = new Set(olderRows.map((r) => `${r.variant_id}|${r.store_id}`));
  const fullSeriesRows: PriceHistoryPoint[] = [];
  const VARIANT_CHUNK = 50;

  for (let i = 0; i < affectedVariantIds.length; i += VARIANT_CHUNK) {
    const vSlice = affectedVariantIds.slice(i, i + VARIANT_CHUNK);
    let lastCtxId: string | null = null;
    while (true) {
      const data: any[] = await withRetry(
        `load series context chunk ${Math.floor(i / VARIANT_CHUNK) + 1} after id=${lastCtxId ?? 'start'}`,
        async () => {
          let q = supabase
            .from('price_history')
            .select('id, variant_id, store_id, price, in_stock, scraped_at')
            .in('variant_id', vSlice)
            .order('id', { ascending: true })
            .limit(PAGE);
          if (lastCtxId) q = q.gt('id', lastCtxId);
          const { data, error } = await q;
          if (error) throw error;
          return (data || []) as any[];
        }
      );
      if (data.length === 0) break;
      lastCtxId = String(data[data.length - 1].id);
      for (const r of data) {
        const key = `${r.variant_id}|${r.store_id}`;
        if (!affectedSeriesKeys.has(key)) continue;
        fullSeriesRows.push({
          id: String(r.id),
          variant_id: String(r.variant_id),
          store_id: String(r.store_id),
          price: Number(r.price),
          in_stock: Boolean(r.in_stock),
          scraped_at: String(r.scraped_at),
        });
      }
      if (data.length < PAGE) break;
    }
  }

  return { olderRows, fullSeriesRows };
}

async function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const dryRun = !apply;
  const historyDays = parseArgInt(argv, '--retention-days=', DEFAULT_HISTORY_RETENTION_DAYS, 30, 3650);
  const logDays = parseArgInt(argv, '--log-retention-days=', DEFAULT_LOG_RETENTION_DAYS, 7, 365);
  const batchSize = parseArgInt(argv, '--batch-size=', DEFAULT_BATCH_SIZE, 100, 2000);

  const historyCutoffIso = new Date(Date.now() - historyDays * 24 * 60 * 60 * 1000).toISOString();
  const logCutoffIso = new Date(Date.now() - logDays * 24 * 60 * 60 * 1000).toISOString();

  const supabase = createBulkSupabaseClient();
  console.log(
    `=== PakPrice Safe DB Storage Pruning | mode=${dryRun ? 'DRY-RUN' : 'APPLY'} | historyRetention=${historyDays}d | logRetention=${logDays}d | batchSize=${batchSize} ===`
  );

  // 1. Baseline storage stats
  const { data: preStats } = await supabase.rpc('get_db_storage_stats');
  const topTables: Array<{ table_name: string; total_bytes: number; total_mb: number; estimated_rows: number }> =
    Array.isArray(preStats?.top_tables) ? preStats.top_tables : [];
  const phMeta = topTables.find((t) => t.table_name === 'price_history');
  const prMeta = topTables.find((t) => t.table_name === 'prices');
  const bytesPerPhRow = phMeta && phMeta.estimated_rows > 0 ? phMeta.total_bytes / phMeta.estimated_rows : 340;
  const bytesPerPrRow = prMeta && prMeta.estimated_rows > 0 ? prMeta.total_bytes / prMeta.estimated_rows : 1060;

  console.log(
    '[Baseline Storage]',
    JSON.stringify({
      databaseMb: preStats?.database_mb ?? null,
      databaseBytes: preStats?.database_bytes ?? null,
      topTables,
      bytesPerPriceHistoryRow: Math.round(bytesPerPhRow),
      bytesPerPricesRow: Math.round(bytesPerPrRow),
    })
  );

  // 2. Retired stores (is_active = false) older than 30 days & unreferenced by active alerts/favorites
  const { data: retiredStores } = await supabase.from('stores').select('id, slug').eq('is_active', false);
  const retiredStoreIds = (retiredStores || []).map((s: any) => String(s.id));
  const retiredPriceHistoryIds: string[] = [];
  const retiredPriceIds: string[] = [];

  if (retiredStoreIds.length > 0) {
    const [{ data: alertVars }, { data: favVars }] = await Promise.all([
      supabase.from('price_alerts').select('variant_id').eq('is_active', true),
      supabase.from('favorites').select('variant_id'),
    ]);
    const protectedVariantIds = new Set<string>([
      ...(alertVars || []).map((r: any) => String(r.variant_id)),
      ...(favVars || []).map((r: any) => String(r.variant_id)),
    ]);

    const rPh = await loadIdsOlderThan(
      supabase,
      'price_history',
      'scraped_at',
      logCutoffIso,
      (q) => q.in('store_id', retiredStoreIds)
    );
    for (const r of rPh) {
      if (!protectedVariantIds.has(String(r.variant_id))) retiredPriceHistoryIds.push(String(r.id));
    }

    const rPr = await loadIdsOlderThan(
      supabase,
      'prices',
      'updated_at',
      logCutoffIso,
      (q) => q.in('store_id', retiredStoreIds)
    );
    for (const r of rPr) {
      if (!protectedVariantIds.has(String(r.variant_id))) retiredPriceIds.push(String(r.id));
    }
  }

  // 3. Redundant consecutive unchanged `price_history` rows older than 90 days
  const { olderRows, fullSeriesRows } = await loadOldPriceHistoryCandidates(supabase, historyCutoffIso);
  const retiredPhSet = new Set(retiredPriceHistoryIds);
  const nonRetiredSeries = fullSeriesRows.filter((r) => !retiredPhSet.has(r.id));
  const retentionPlan = selectRedundantOlderPriceHistoryIds(nonRetiredSeries, historyCutoffIso);

  // 4. Stale scraper/audit log tables older than 30 days
  const scrapeLogIds: string[] = [];
  const scrapeJobIds: string[] = [];

  try {
    const oldLogs = await loadIdsOlderThan(supabase, 'scrape_logs', 'created_at', logCutoffIso);
    for (const r of oldLogs) scrapeLogIds.push(String(r.id));
  } catch (err: any) {
    console.warn(`[Prune DB] scrape_logs scan skipped: ${err?.message || err}`);
  }

  try {
    const oldJobs = await loadIdsOlderThan(supabase, 'scrape_jobs', 'created_at', logCutoffIso);
    for (const r of oldJobs) scrapeJobIds.push(String(r.id));
  } catch (err: any) {
    console.warn(`[Prune DB] scrape_jobs scan skipped: ${err?.message || err}`);
  }

  const estimatedBytesSaved = Math.round(
    (retiredPriceHistoryIds.length + retentionPlan.pruneIds.length) * bytesPerPhRow +
      retiredPriceIds.length * bytesPerPrRow +
      scrapeLogIds.length * 400 +
      scrapeJobIds.length * 1000
  );
  const estimatedMbSaved = Number((estimatedBytesSaved / (1024 * 1024)).toFixed(3));

  const report = {
    mode: dryRun ? 'dry-run' : 'apply',
    cutoffs: { historyCutoffIso, logCutoffIso },
    retiredStoresChecked: retiredStoreIds.length,
    candidates: {
      retiredStorePriceHistory: retiredPriceHistoryIds.length,
      retiredStorePrices: retiredPriceIds.length,
      priceHistoryOlderThan90dTotal: olderRows.length,
      priceHistoryOlderThan90dKept: retentionPlan.keptOlderCount,
      priceHistoryOlderThan90dRedundantPrune: retentionPlan.pruneIds.length,
      priceHistoryRecentProtectedInLoadedSeries: retentionPlan.protectedRecentCount,
      priceHistorySeriesAffected: retentionPlan.prunedBySeries,
      scrapeLogsOlderThan30d: scrapeLogIds.length,
      scrapeJobsOlderThan30d: scrapeJobIds.length,
    },
    estimatedMbSaved,
    note: 'Autovacuum reclaims deleted tuple space for reuse; VACUUM FULL is intentionally never run.',
  };

  console.log('\n=== PRUNE AUDIT REPORT ===');
  console.log(JSON.stringify(report, null, 2));

  if (dryRun) {
    console.log('\n[DRY-RUN] Zero database changes made. Re-run with --apply after reviewing.');
    return;
  }

  // Delete strictly child/log tables first in small keyset/ID chunks
  const deletedScrapeLogs = await deleteIdsInBatches(supabase, 'scrape_logs', scrapeLogIds, batchSize);
  const deletedScrapeJobs = await deleteIdsInBatches(supabase, 'scrape_jobs', scrapeJobIds, batchSize);
  const deletedRetiredPh = await deleteIdsInBatches(supabase, 'price_history', retiredPriceHistoryIds, batchSize);
  const deletedRetiredPr = await deleteIdsInBatches(supabase, 'prices', retiredPriceIds, batchSize);
  const deletedRedundantPh = await deleteIdsInBatches(supabase, 'price_history', retentionPlan.pruneIds, batchSize);

  const { data: postStats } = await supabase.rpc('get_db_storage_stats');
  console.log(
    '\n[APPLY DONE]',
    JSON.stringify({
      deletedScrapeLogs,
      deletedScrapeJobs,
      deletedRetiredPh,
      deletedRetiredPr,
      deletedRedundantPh,
      postDatabaseMb: postStats?.database_mb ?? null,
    })
  );
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Prune DB] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
