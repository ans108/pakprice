import fs from 'fs';
import path from 'path';
import axios, { AxiosRequestConfig, AxiosResponse } from 'axios';
import { SupabaseClient } from '@supabase/supabase-js';
import { delay } from '../utils/scraperUtils';

export interface StoreCrawlCheckpoint {
  storeSlug: string;
  startedAt: string;
  updatedAt: string;
  completedCategories: string[];
  discoveredUrls: Record<string, { url: string; categorySlug?: string; brandName?: string }>;
  processedUrls: string[];
  failedUrls: Record<string, string>;
  stats: {
    discovered: number;
    processed: number;
    insertedProducts: number;
    insertedVariants: number;
    updatedPrices: number;
    rejected: number;
    errors: number;
  };
}

const CHECKPOINT_DIR = path.resolve(process.cwd(), 'apps/scraper/.crawl-state');

export function getCheckpointPath(storeSlug: string): string {
  return path.join(CHECKPOINT_DIR, `${storeSlug}.json`);
}

export function loadCrawlCheckpoint(storeSlug: string): StoreCrawlCheckpoint {
  const filePath = getCheckpointPath(storeSlug);
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as StoreCrawlCheckpoint;
      if (parsed && parsed.storeSlug === storeSlug) {
        return {
          ...parsed,
          completedCategories: Array.isArray(parsed.completedCategories) ? parsed.completedCategories : [],
          discoveredUrls: parsed.discoveredUrls && typeof parsed.discoveredUrls === 'object' ? parsed.discoveredUrls : {},
          processedUrls: Array.isArray(parsed.processedUrls) ? parsed.processedUrls : [],
          failedUrls: parsed.failedUrls && typeof parsed.failedUrls === 'object' ? parsed.failedUrls : {},
          stats: {
            discovered: parsed.stats?.discovered ?? 0,
            processed: parsed.stats?.processed ?? 0,
            insertedProducts: parsed.stats?.insertedProducts ?? 0,
            insertedVariants: parsed.stats?.insertedVariants ?? 0,
            updatedPrices: parsed.stats?.updatedPrices ?? 0,
            rejected: parsed.stats?.rejected ?? 0,
            errors: parsed.stats?.errors ?? 0,
          },
        };
      }
    } catch {
      // Corrupted state file should not crash a fresh fallback run
    }
  }

  const now = new Date().toISOString();
  return {
    storeSlug,
    startedAt: now,
    updatedAt: now,
    completedCategories: [],
    discoveredUrls: {},
    processedUrls: [],
    failedUrls: {},
    stats: {
      discovered: 0,
      processed: 0,
      insertedProducts: 0,
      insertedVariants: 0,
      updatedPrices: 0,
      rejected: 0,
      errors: 0,
    },
  };
}

export function saveCrawlCheckpoint(checkpoint: StoreCrawlCheckpoint): void {
  if (!fs.existsSync(CHECKPOINT_DIR)) {
    fs.mkdirSync(CHECKPOINT_DIR, { recursive: true });
  }
  const filePath = getCheckpointPath(checkpoint.storeSlug);
  const tmpPath = `${filePath}.tmp`;
  checkpoint.updatedAt = new Date().toISOString();
  fs.writeFileSync(tmpPath, JSON.stringify(checkpoint), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

const RETRYABLE_HTTP_STATUS = new Set([429, 500, 502, 503, 504, 520, 522, 524]);
const RETRYABLE_ERROR_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

export interface RetryFetchOptions extends AxiosRequestConfig {
  maxRetries?: number;
  baseBackoffMs?: number;
}

/**
 * HTTP GET with exponential backoff retry on HTTP 429/502/503/504 and transient socket timeouts.
 */
export async function fetchWithBackoff<T = any>(
  url: string,
  options: RetryFetchOptions = {}
): Promise<AxiosResponse<T>> {
  const { maxRetries = 4, baseBackoffMs = 2000, ...axiosConfig } = options;
  let lastError: any;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await axios.get<T>(url, {
        timeout: 20000,
        maxRedirects: 5,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
          ...(axiosConfig.headers || {}),
        },
        validateStatus: (status) => status >= 200 && status < 400,
        ...axiosConfig,
      });
      return response;
    } catch (err: any) {
      lastError = err;
      const status: number | undefined = err?.response?.status;
      const code: string | undefined = err?.code;
      const isRetryable =
        (status !== undefined && RETRYABLE_HTTP_STATUS.has(status)) ||
        (code !== undefined && RETRYABLE_ERROR_CODES.has(code)) ||
        /timeout|socket hang up/i.test(err?.message || '');

      if (!isRetryable || attempt === maxRetries) {
        throw err;
      }

      const retryAfterHeader = err?.response?.headers?.['retry-after'];
      const retryAfterSec = retryAfterHeader ? parseInt(String(retryAfterHeader), 10) : NaN;
      const jitter = Math.floor(Math.random() * 500);
      const waitMs = !isNaN(retryAfterSec)
        ? Math.min(Math.max(retryAfterSec * 1000, 1000), 60000)
        : Math.min(baseBackoffMs * Math.pow(2, attempt) + jitter, 45000);

      console.warn(
        `[fetchWithBackoff] ${url} -> status=${status ?? code ?? 'ERR'} (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${waitMs}ms`
      );
      await delay(waitMs);
    }
  }

  throw lastError;
}

export interface DbStorageStats {
  source: 'pg_database_size' | 'row_weighted_estimate';
  databaseMb: number;
  quotaMb: number;
  pctOfQuota: number;
  tableCounts: Record<string, number>;
  topTables: Array<{ table_name: string; estimated_rows: number; total_mb: number }>;
}

const SUPABASE_FREE_QUOTA_MB = 500;
const BASE_OVERHEAD_MB = 22;

const TABLE_WEIGHT_BYTES: Record<string, number> = {
  products: 1450,
  product_variants: 650,
  prices: 850,
  price_history: 450,
  store_product_identifiers: 550,
  brands: 350,
  categories: 350,
  stores: 500,
  scrape_jobs: 1000,
  price_alerts: 400,
  contact_messages: 800,
};

export async function measureDbStorage(supabase: SupabaseClient): Promise<DbStorageStats> {
  const counts: Record<string, number> = {};
  for (const table of Object.keys(TABLE_WEIGHT_BYTES)) {
    const { count, error } = await supabase.from(table).select('*', { count: 'exact', head: true });
    if (error) {
      throw new Error(`measureDbStorage failed querying ${table}: ${error.message}`);
    }
    counts[table] = count ?? 0;
  }

  // Prefer exact PostgreSQL pg_database_size via migration 011 RPC if deployed
  const { data: rpcData, error: rpcError } = await supabase.rpc('get_db_storage_stats');
  if (!rpcError && rpcData && typeof rpcData.database_mb === 'number') {
    const databaseMb = Number(rpcData.database_mb);
    return {
      source: 'pg_database_size',
      databaseMb,
      quotaMb: SUPABASE_FREE_QUOTA_MB,
      pctOfQuota: Number(((databaseMb / SUPABASE_FREE_QUOTA_MB) * 100).toFixed(2)),
      tableCounts: counts,
      topTables: Array.isArray(rpcData.top_tables) ? rpcData.top_tables : [],
    };
  }

  // Conservative fallback estimate using exact table row counts (data + indexes + TOAST)
  let totalBytes = BASE_OVERHEAD_MB * 1024 * 1024;
  const estimatedTables: Array<{ table_name: string; estimated_rows: number; total_mb: number }> = [];
  for (const [table, rows] of Object.entries(counts)) {
    const bytes = rows * (TABLE_WEIGHT_BYTES[table] ?? 500);
    totalBytes += bytes;
    estimatedTables.push({
      table_name: table,
      estimated_rows: rows,
      total_mb: Number((bytes / (1024 * 1024)).toFixed(2)),
    });
  }
  estimatedTables.sort((a, b) => b.total_mb - a.total_mb);

  const databaseMb = Number((totalBytes / (1024 * 1024)).toFixed(2));
  return {
    source: 'row_weighted_estimate',
    databaseMb,
    quotaMb: SUPABASE_FREE_QUOTA_MB,
    pctOfQuota: Number(((databaseMb / SUPABASE_FREE_QUOTA_MB) * 100).toFixed(2)),
    tableCounts: counts,
    topTables: estimatedTables.slice(0, 5),
  };
}

/**
 * Checks current database footprint against Supabase Free Tier (500 MB) and aborts if >= hardLimitMb.
 */
export async function enforceDbStorageGuardrail(
  supabase: SupabaseClient,
  checkpointLabel: string,
  hardLimitMb = 380
): Promise<DbStorageStats> {
  const stats = await measureDbStorage(supabase);
  console.log(
    `[DB Guardrail - ${checkpointLabel}] Size=${stats.databaseMb} MB (${stats.pctOfQuota}% of 500 MB, source=${stats.source}) | ` +
      `products=${stats.tableCounts.products}, variants=${stats.tableCounts.product_variants}, ` +
      `prices=${stats.tableCounts.prices}, history=${stats.tableCounts.price_history}`
  );
  if (stats.databaseMb >= hardLimitMb) {
    throw new Error(
      `SAFETY ABORT [${checkpointLabel}]: DB footprint ${stats.databaseMb} MB reached/exceeded ${hardLimitMb} MB guardrail!`
    );
  }
  return stats;
}
