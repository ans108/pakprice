import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const PRODUCTS_PER_CHUNK = 5000;
export const PAGE_SIZE = 1000;
export const RETRY_BACKOFFS_MS = [300, 600] as const;
const QUERY_TIMEOUT_MS = 6000;
const FUNCTION_DEADLINE_MS = 9000;

export class SitemapUnavailableError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = 'SitemapUnavailableError';
  }
}

export class SitemapNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SitemapNotFoundError';
  }
}

export interface SitemapUrlEntry {
  url: string;
  lastModified: string;
  changeFrequency: 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly';
  priority: number;
}

export function getSiteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || 'https://pakprice.pk').replace(/\/+$/, '');
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getSupabaseClient(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) {
    throw new SitemapUnavailableError('Supabase credentials are not configured for sitemap generation');
  }
  return createClient(supabaseUrl, supabaseKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNonRetryableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: string; status?: number };
  if (rec.code === '42501') return true;
  if (rec.status === 401 || rec.status === 403) return true;
  return false;
}

/**
 * Executes an async Supabase operation with 2 lightweight retries (300ms, 600ms backoff),
 * stopping early if the serverless deadline would be exceeded.
 */
async function withRetry<T>(
  operation: () => Promise<T>,
  label: string,
  deadlineMs: number
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= RETRY_BACKOFFS_MS.length; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const isLastAttempt = attempt === RETRY_BACKOFFS_MS.length;
      if (isLastAttempt || isNonRetryableError(err)) {
        break;
      }

      const backoffMs = RETRY_BACKOFFS_MS[attempt];
      if (Date.now() + backoffMs + 500 >= deadlineMs) {
        break;
      }

      console.warn(
        `[sitemap] ${label} failed on attempt ${attempt + 1}/${RETRY_BACKOFFS_MS.length + 1}; retrying in ${backoffMs}ms`,
        err instanceof Error ? err.message : err
      );
      await sleep(backoffMs);
    }
  }

  throw new SitemapUnavailableError(
    `[sitemap] ${label} failed after retries`,
    lastError
  );
}

export async function fetchActiveProductCount(
  supabase: SupabaseClient = getSupabaseClient(),
  deadlineMs: number = Date.now() + FUNCTION_DEADLINE_MS
): Promise<number> {
  return withRetry(
    async () => {
      const remainingMs = Math.max(1000, deadlineMs - Date.now());
      const { count, error } = await supabase
        .from('products')
        .select('id', { count: 'exact', head: true })
        .eq('is_active', true)
        .abortSignal(AbortSignal.timeout(Math.min(QUERY_TIMEOUT_MS, remainingMs)));

      if (error) throw error;
      if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
        throw new Error(`Unexpected active product count: ${String(count)}`);
      }
      return count;
    },
    'fetchActiveProductCount',
    deadlineMs
  );
}

export async function fetchSitemapChunkIds(): Promise<number[]> {
  const deadlineMs = Date.now() + FUNCTION_DEADLINE_MS;
  const supabase = getSupabaseClient();
  const count = await fetchActiveProductCount(supabase, deadlineMs);
  const chunkCount = Math.max(1, Math.ceil(count / PRODUCTS_PER_CHUNK));
  return Array.from({ length: chunkCount }, (_, id) => id);
}

export function getStaticSitemapEntries(siteUrl: string, nowIso: string): SitemapUrlEntry[] {
  return [
    { url: `${siteUrl}`, lastModified: nowIso, changeFrequency: 'hourly', priority: 1.0 },
    { url: `${siteUrl}/search`, lastModified: nowIso, changeFrequency: 'daily', priority: 0.9 },
    { url: `${siteUrl}/stores`, lastModified: nowIso, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${siteUrl}/compare`, lastModified: nowIso, changeFrequency: 'daily', priority: 0.8 },
    { url: `${siteUrl}/coupons`, lastModified: nowIso, changeFrequency: 'weekly', priority: 0.7 },
    { url: `${siteUrl}/bank-offers`, lastModified: nowIso, changeFrequency: 'weekly', priority: 0.7 },
    { url: `${siteUrl}/about`, lastModified: nowIso, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${siteUrl}/contact`, lastModified: nowIso, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${siteUrl}/privacy`, lastModified: nowIso, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${siteUrl}/terms`, lastModified: nowIso, changeFrequency: 'yearly', priority: 0.3 },
  ];
}

function toSafeIsoDate(value: string | null | undefined, fallbackIso: string): string {
  if (!value) return fallbackIso;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? fallbackIso : parsed.toISOString();
}

/**
 * Fetches all product URLs (plus static URLs for chunk 0) for a single sitemap shard directly
 * from Supabase read-only. Throws SitemapNotFoundError when the shard is genuinely out of range,
 * or SitemapUnavailableError on any transient/empty-in-range failure so routes return HTTP 503.
 */
export async function fetchSitemapShardEntries(chunkId: number): Promise<{
  entries: SitemapUrlEntry[];
  productCount: number;
}> {
  if (!Number.isInteger(chunkId) || chunkId < 0) {
    throw new SitemapNotFoundError(`Invalid sitemap shard id: ${chunkId}`);
  }

  const deadlineMs = Date.now() + FUNCTION_DEADLINE_MS;
  const supabase = getSupabaseClient();
  const siteUrl = getSiteUrl();
  const nowIso = new Date().toISOString();

  const staticEntries = chunkId === 0 ? getStaticSitemapEntries(siteUrl, nowIso) : [];
  const chunkStart = chunkId * PRODUCTS_PER_CHUNK;
  const chunkEnd = chunkStart + PRODUCTS_PER_CHUNK;

  const pageRanges: Array<{ offset: number; fetchEnd: number; expectedCount: number }> = [];
  for (let offset = chunkStart; offset < chunkEnd; offset += PAGE_SIZE) {
    const fetchEnd = Math.min(offset + PAGE_SIZE - 1, chunkEnd - 1);
    pageRanges.push({ offset, fetchEnd, expectedCount: fetchEnd - offset + 1 });
  }

  // Fetch all 5 pages of the shard concurrently so total latency is max(page) rather than sum(page),
  // avoiding sequential starvation inside serverless timeouts.
  const pageBatches = await Promise.all(
    pageRanges.map(({ offset, fetchEnd }) =>
      withRetry(
        async () => {
          const remainingMs = Math.max(1000, deadlineMs - Date.now());
          const { data, error } = await supabase
            .from('products')
            .select('slug, updated_at')
            .eq('is_active', true)
            .order('slug', { ascending: true })
            .range(offset, fetchEnd)
            .abortSignal(AbortSignal.timeout(Math.min(QUERY_TIMEOUT_MS, remainingMs)));

          if (error) throw error;
          if (!Array.isArray(data)) {
            throw new Error(`Unexpected non-array sitemap batch at offset ${offset}`);
          }
          return data as Array<{ slug: string; updated_at: string | null }>;
        },
        `fetchShard(${chunkId}) offset=${offset}-${fetchEnd}`,
        deadlineMs
      )
    )
  );

  // Detect anomalous mid-shard gaps (an earlier page short/empty while a later page has rows).
  const products: Array<{ slug: string; updated_at: string | null }> = [];
  let sawIncompletePage = false;
  for (let i = 0; i < pageBatches.length; i++) {
    const batch = pageBatches[i];
    const { offset, expectedCount } = pageRanges[i];
    if (sawIncompletePage && batch.length > 0) {
      throw new SitemapUnavailableError(
        `Sitemap shard ${chunkId} had an unexpected gap before offset ${offset}`
      );
    }
    if (batch.length < expectedCount) {
      sawIncompletePage = true;
    }
    products.push(...batch);
  }

  const productEntries: SitemapUrlEntry[] = [];
  for (const p of products) {
    const slug = typeof p.slug === 'string' ? p.slug.trim() : '';
    if (!slug) continue;
    productEntries.push({
      url: `${siteUrl}/products/${slug}`,
      lastModified: toSafeIsoDate(p.updated_at, nowIso),
      changeFrequency: 'daily',
      priority: 0.8,
    });
  }

  if (productEntries.length === 0) {
    const activeCount = await fetchActiveProductCount(supabase, deadlineMs);
    if (chunkStart >= activeCount) {
      throw new SitemapNotFoundError(`Sitemap shard ${chunkId} is out of range`);
    }
    throw new SitemapUnavailableError(
      `Sitemap shard ${chunkId} produced 0 valid product URLs for in-range offset ${chunkStart}`
    );
  }

  return {
    entries: [...staticEntries, ...productEntries],
    productCount: productEntries.length,
  };
}

export function renderSitemapIndexXml(siteUrl: string, chunkIds: number[]): string {
  const entries = chunkIds
    .map(
      (id) => `  <sitemap>
    <loc>${escapeXml(`${siteUrl}/sitemap/${id}.xml`)}</loc>
  </sitemap>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}
</sitemapindex>
`;
}

export function renderUrlsetXml(entries: SitemapUrlEntry[]): string {
  const body = entries
    .map(
      (entry) => `<url>
<loc>${escapeXml(entry.url)}</loc>
<lastmod>${escapeXml(entry.lastModified)}</lastmod>
<changefreq>${entry.changeFrequency}</changefreq>
<priority>${entry.priority}</priority>
</url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}
</urlset>
`;
}
