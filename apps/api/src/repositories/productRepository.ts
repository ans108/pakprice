import { SupabaseClient } from '@supabase/supabase-js';
import type { SortOption, ParsedPagination } from '../utils/apiHelpers';

// ────────────────────────────────────────────────────────────────────────────
// Query input types
// ────────────────────────────────────────────────────────────────────────────

export interface ProductFilters {
  q?: string;           // search query
  categorySlug?: string;
  brandSlug?: string;
  minPrice?: number;
  maxPrice?: number;
  storeSlug?: string;
  inStockOnly?: boolean;
  minStores?: number;
  sort: SortOption;
  pagination: ParsedPagination;
}

// ────────────────────────────────────────────────────────────────────────────
// Raw row shapes returned from Supabase (before mapping to shared types)
// We select only the columns we need — no SELECT *.
// ────────────────────────────────────────────────────────────────────────────

export interface RawProduct {
  id: string;
  name: string;
  slug: string;
  brand_id: string | null;
  category_id: string | null;
  description: string | null;
  image_url: string | null;
  is_active: boolean;
  normalized_name: string | null;
  created_at: string;
  updated_at: string;
  brand: { id: string; name: string; slug: string; logo_url: string | null } | null;
  category: { id: string; name: string; slug: string; parent_id: string | null } | null;
  variants?: any[];
}

export interface RawVariant {
  id: string;
  product_id: string;
  name: string;
  ram_gb: number | null;
  storage_gb: number | null;
  color: string | null;
  model_number: string | null;
  image_url: string | null;
  is_active: boolean;
  sku: string | null;
  gtin: string | null;
  normalized_name: string | null;
  source_identifier: string | null;
  created_at: string;
  updated_at: string;
}

import { memoryCache, CACHE_NOT_FOUND } from '../utils/memoryCache';

// ────────────────────────────────────────────────────────────────────────────
// Product select definitions:
// PRODUCT_LIST_SELECT: Excludes description (unused on cards) to optimize bandwidth,
// but joins variants, prices, and stores for single-round-trip candidate ranking and filtering.
// PRODUCT_DETAIL_SELECT: Complete explicit selection for single-round-trip product detail
// ────────────────────────────────────────────────────────────────────────────

const PRODUCT_LIST_SELECT = `
  id,
  name,
  slug,
  brand_id,
  category_id,
  image_url,
  is_active,
  normalized_name,
  created_at,
  updated_at,
  brand:brands ( id, name, slug, logo_url ),
  category:categories ( id, name, slug, parent_id ),
  variants:product_variants ( id, name, ram_gb, storage_gb, color, model_number, created_at, prices ( price, store_id, in_stock, last_scraped_at, store:stores ( id, name, slug ) ) )
`.trim();

const PRODUCT_DETAIL_SELECT = `
  id,
  name,
  slug,
  brand_id,
  category_id,
  description,
  image_url,
  is_active,
  normalized_name,
  created_at,
  updated_at,
  brand:brands ( id, name, slug, logo_url ),
  category:categories ( id, name, slug, parent_id ),
  variants:product_variants (
    id, product_id, name, ram_gb, storage_gb, color, model_number,
    image_url, is_active, sku, gtin, normalized_name, source_identifier,
    created_at, updated_at,
    prices (
      id, variant_id, store_id, price, original_price, discount_percent,
      shipping_fee, final_price, in_stock, stock_count, product_url,
      last_scraped_at, created_at, updated_at,
      store:stores ( id, name, slug, logo_url, base_url )
    )
  )
`.trim();

/**
 * Extended select for the comparison endpoint.
 * Includes full variant fields and all price columns + store join
 * so the comparison UI can display specs, pricing, and availability.
 */
const COMPARE_SELECT = `
  id,
  name,
  slug,
  brand_id,
  category_id,
  description,
  image_url,
  is_active,
  normalized_name,
  created_at,
  updated_at,
  brand:brands ( id, name, slug, logo_url ),
  category:categories ( id, name, slug, parent_id ),
  variants:product_variants (
    id, product_id, name, ram_gb, storage_gb, color, model_number,
    image_url, is_active, sku, gtin, normalized_name, source_identifier,
    created_at, updated_at,
    prices (
      id, variant_id, store_id, price, original_price, discount_percent,
      shipping_fee, final_price, in_stock, stock_count, product_url,
      last_scraped_at, created_at, updated_at,
      store:stores ( id, name, slug, logo_url )
    )
  )
`.trim();

const VARIANT_SELECT = `
  id,
  product_id,
  name,
  ram_gb,
  storage_gb,
  color,
  model_number,
  image_url,
  is_active,
  sku,
  gtin,
  normalized_name,
  source_identifier,
  created_at,
  updated_at,
  prices ( * )
`.trim();

// ────────────────────────────────────────────────────────────────────────────
// Repository
// ────────────────────────────────────────────────────────────────────────────

export class ProductRepository {
  constructor(private readonly db: SupabaseClient) {}

  /**
   * Fetch a paginated, filtered list of products.
   * For search queries or derived filters (price, store, inStock, minStores),
   * retrieves a bounded candidate set (up to 200) in 1 DB round trip so that
   * ProductService can rank, filter, and sort globally before pagination.
   *
   * For standard browsing without search or derived filters, applies direct DB pagination.
   */
  async findProducts(filters: ProductFilters): Promise<{
    rows: RawProduct[];
    total: number;
    isCandidateSet: boolean;
    candidateLimit?: number;
    overflowDetected?: boolean;
    expansionBatches?: number;
  }> {
    const { q, categorySlug, brandSlug, minPrice, maxPrice, storeSlug, inStockOnly, minStores, sort, pagination } = filters;
    const { limit, offset } = pagination;
    const trimmedQ = q?.trim() || '';
    const hasSearchQuery = Boolean(trimmedQ);

    // ── Path 1: Pre-Aggregated SQL Fast Path (Migration 012) ──────────────
    const rpcMissing = memoryCache.get<string>('rpc_status', 'search_products_fast') === 'missing';
    if (!rpcMissing) {
      const { data: rpcRows, error: rpcError } = await this.db.rpc('search_products_fast', {
        p_query: trimmedQ || null,
        p_store_slug: storeSlug || null,
        p_category_slug: categorySlug || null,
        p_brand_slug: brandSlug || null,
        p_min_price: minPrice ?? null,
        p_max_price: maxPrice ?? null,
        p_in_stock_only: inStockOnly ?? null,
        p_min_stores: minStores ?? null,
        p_sort: sort,
        p_limit: limit,
        p_offset: offset,
      });

      if (!rpcError && Array.isArray(rpcRows)) {
        if (rpcRows.length === 0) {
          return { rows: [], total: 0, isCandidateSet: false };
        }

        const totalCount = Number(rpcRows[0]?.total_count ?? rpcRows.length);
        const pageIds = rpcRows.map((r: any) => String(r.product_id));
        const rankMap = new Map<string, number>();
        for (const r of rpcRows) {
          rankMap.set(String(r.product_id), Number(r.relevance_rank ?? 0));
        }

        const { data: hydrated, error: hydError } = await this.db
          .from('products')
          .select(PRODUCT_LIST_SELECT)
          .in('id', pageIds)
          .eq('is_active', true);

        if (hydError) throw hydError;

        const rowById = new Map<string, any>();
        for (const row of (hydrated as any[]) || []) {
          rowById.set(row.id, {
            ...row,
            _relevance_score: rankMap.get(row.id) ?? 0,
          });
        }

        const orderedRows: RawProduct[] = [];
        for (const pid of pageIds) {
          const found = rowById.get(pid);
          if (found) orderedRows.push(found as RawProduct);
        }

        return {
          rows: orderedRows,
          total: totalCount,
          isCandidateSet: false,
        };
      }

      if (rpcError) {
        // Cache missing RPC for 60s so fallback path executes immediately without extra failed RPC RTTs
        memoryCache.set('rpc_status', 'search_products_fast', 'missing', 60 * 1000);
      }
    }

    // ── Path 2: Safe Bounded SQL-First Fallback (Before Migration 012 is Run) ──
    const hasDerivedFiltersOrSort =
      minPrice !== undefined ||
      maxPrice !== undefined ||
      storeSlug !== undefined ||
      inStockOnly !== undefined ||
      minStores !== undefined ||
      sort === 'price_asc' ||
      sort === 'store_count_desc';

    // Resolve category, brand, and store filters in parallel (with LRU cache)
    const resolveCatIds = async (): Promise<string[] | null | undefined> => {
      if (!categorySlug) return null;
      const cached = memoryCache.get<string[]>('cat_slug_ids', categorySlug);
      if (cached === CACHE_NOT_FOUND) return undefined;
      if (cached !== undefined) return cached;
      const { data: cat } = await this.db.from('categories').select('id').eq('slug', categorySlug).maybeSingle();
      if (!cat) {
        memoryCache.setNotFound('cat_slug_ids', categorySlug);
        return undefined;
      }
      const { data: childCats } = await this.db.from('categories').select('id').eq('parent_id', cat.id);
      const ids = [cat.id, ...(childCats?.map((c: { id: string }) => c.id) || [])];
      memoryCache.set('cat_slug_ids', categorySlug, ids);
      return ids;
    };

    const resolveBrandId = async (): Promise<string | null | undefined> => {
      if (!brandSlug) return null;
      const cached = memoryCache.get<string>('brand_slug_id', brandSlug);
      if (cached === CACHE_NOT_FOUND) return undefined;
      if (cached !== undefined) return cached;
      const { data: brand } = await this.db.from('brands').select('id').eq('slug', brandSlug).maybeSingle();
      if (!brand) {
        memoryCache.setNotFound('brand_slug_id', brandSlug);
        return undefined;
      }
      memoryCache.set('brand_slug_id', brandSlug, brand.id);
      return brand.id;
    };

    const resolveStoreId = async (): Promise<string | null | undefined> => {
      if (!storeSlug) return null;
      const normalizedStoreSlug = storeSlug === 'megapk' ? 'mega-pk' : storeSlug;
      const cachedStore = memoryCache.get<string>('store_slug_id', normalizedStoreSlug);
      if (cachedStore === CACHE_NOT_FOUND) return undefined;
      if (cachedStore !== undefined) return cachedStore;
      const { data: st } = await this.db
        .from('stores')
        .select('id')
        .eq('slug', normalizedStoreSlug)
        .eq('is_active', true)
        .maybeSingle();
      if (!st) {
        memoryCache.setNotFound('store_slug_id', normalizedStoreSlug);
        return undefined;
      }
      memoryCache.set('store_slug_id', normalizedStoreSlug, st.id);
      return st.id;
    };

    const [catIds, brandId, storeId] = await Promise.all([resolveCatIds(), resolveBrandId(), resolveStoreId()]);
    if (catIds === undefined || brandId === undefined || storeId === undefined) {
      return { rows: [], total: 0, isCandidateSet: false };
    }

    // Fallback 2A: Text search (q present) — bounded single batch (max 200 rows, zero 21k memory loops)
    if (hasSearchQuery) {
      const conditions: string[] = [];
      const sanitized = trimmedQ.replace(/\s+/g, ' ').slice(0, 200);
      if (sanitized) {
        const escapedSql = sanitized.replace(/[%_]/g, '\\$&');
        const escapedPostgrest = escapedSql.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        conditions.push(
          `name.ilike."%${escapedPostgrest}%"`,
          `normalized_name.ilike."%${escapedPostgrest}%"`
        );

        const tokens = sanitized.split(' ').filter((t) => t.length >= 2);
        if (tokens.length > 1) {
          const tokenWildcard = tokens.map((t) => t.replace(/[%_]/g, '\\$&')).join('%');
          const escapedTokenPostgrest = tokenWildcard.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          conditions.push(
            `name.ilike."%${escapedTokenPostgrest}%"`,
            `normalized_name.ilike."%${escapedTokenPostgrest}%"`
          );

          if (tokens.length === 2) {
            const revWildcard = [tokens[1], tokens[0]].map((t) => t.replace(/[%_]/g, '\\$&')).join('%');
            const escapedRevPostgrest = revWildcard.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            conditions.push(
              `name.ilike."%${escapedRevPostgrest}%"`,
              `normalized_name.ilike."%${escapedRevPostgrest}%"`
            );
          }
        }

        const specRegex = /\b(\d+\s*(?:gb|tb)\s*(?:ram|storage)?|\d{2}\s*mm)\b/gi;
        const coreSearch = sanitized.replace(specRegex, '').trim().replace(/\s+/g, ' ');
        if (coreSearch && coreSearch.length >= 2 && coreSearch !== sanitized) {
          const escapedCoreSql = coreSearch.replace(/[%_]/g, '\\$&');
          const escapedCorePostgrest = escapedCoreSql.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          conditions.push(
            `name.ilike."%${escapedCorePostgrest}%"`,
            `normalized_name.ilike."%${escapedCorePostgrest}%"`
          );
        }
      }

      let searchQuery = this.db
        .from('products')
        .select(PRODUCT_LIST_SELECT)
        .eq('is_active', true)
        .order('updated_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(200);

      if (conditions.length > 0) searchQuery = searchQuery.or(conditions.join(','));
      if (catIds) searchQuery = searchQuery.in('category_id', catIds);
      if (brandId) searchQuery = searchQuery.eq('brand_id', brandId);

      const { data, error } = await searchQuery;
      if (error) throw error;
      const rows = (data ?? []) as unknown as RawProduct[];
      return {
        rows,
        total: rows.length,
        isCandidateSet: true,
        candidateLimit: 200,
        overflowDetected: rows.length === 200,
        expansionBatches: 1,
      };
    }

    // Fallback 2B: Multi-store or store_count_desc without q — use cached lightweight store-count map
    if (minStores !== undefined || sort === 'store_count_desc') {
      const minSt = minStores ?? 1;
      const multiSummary = await this.getFallbackStoreSummary();
      let matching = multiSummary.filter((item) => {
        if (item.storeCount < minSt) return false;
        if (storeId && !item.storeIds.includes(storeId)) return false;
        if (inStockOnly === true && !item.inStock) return false;
        if (inStockOnly === false && item.inStock) return false;
        if (minPrice !== undefined && item.minPrice < minPrice) return false;
        if (maxPrice !== undefined && item.minPrice > maxPrice) return false;
        return true;
      });

      // Only query products taxonomy when brand/category filters are actually requested
      if ((brandId || catIds) && matching.length > 0) {
        const candidateIds = matching.map((m) => m.productId);
        const allowedIds = new Set<string>();
        for (let i = 0; i < candidateIds.length; i += 500) {
          let pQ = this.db
            .from('products')
            .select('id')
            .in('id', candidateIds.slice(i, i + 500))
            .eq('is_active', true);
          if (brandId) pQ = pQ.eq('brand_id', brandId);
          if (catIds) pQ = pQ.in('category_id', catIds);
          const { data: pRows } = await pQ;
          for (const r of pRows || []) allowedIds.add(r.id);
        }
        matching = matching.filter((item) => allowedIds.has(item.productId));
      }

      if (sort === 'price_asc') {
        matching.sort((a, b) => a.minPrice - b.minPrice || b.storeCount - a.storeCount);
      } else {
        matching.sort((a, b) => b.storeCount - a.storeCount || a.minPrice - b.minPrice);
      }

      const pageSlice = matching.slice(offset, offset + limit).map((m) => m.productId);
      const hydratedRows = await this.hydrateProductsByIdsOrdered(pageSlice);
      return { rows: hydratedRows, total: matching.length, isCandidateSet: false };
    }

    // Fallback 2C: Store-scoped or price-scoped SQL query (fetches ONLY requested page!)
    if (hasDerivedFiltersOrSort) {
      const fetchEnd = offset + limit + Math.min(limit, 16) - 1;
      let priceRows: any[] = [];
      let totalCount = 0;

      if (!brandId && !catIds) {
        // Fast single-join slice + zero-join parallel count (avoids slow 3-table exact count)
        const countCacheKey = `${storeId || 'all'}:${inStockOnly ?? 'all'}:${minPrice ?? ''}:${maxPrice ?? ''}`;
        const cachedTotal = memoryCache.get<number>('fallback_price_count', countCacheKey);

        let pageQ = this.db
          .from('prices')
          .select('price, product_variants!inner(product_id)')
          .eq('product_variants.is_active', true)
          .gt('price', 0);
        if (storeId) pageQ = pageQ.eq('store_id', storeId);
        if (inStockOnly !== undefined) pageQ = pageQ.eq('in_stock', inStockOnly);
        if (minPrice !== undefined) pageQ = pageQ.gte('price', minPrice);
        if (maxPrice !== undefined) pageQ = pageQ.lte('price', maxPrice);
        pageQ =
          sort === 'price_asc'
            ? pageQ.order('price', { ascending: true }).order('id', { ascending: true })
            : pageQ.order('updated_at', { ascending: false }).order('id', { ascending: false });
        pageQ = pageQ.range(offset, fetchEnd);

        const countPromise =
          cachedTotal !== undefined && cachedTotal !== CACHE_NOT_FOUND
            ? Promise.resolve({ count: cachedTotal as number, error: null })
            : (() => {
                let cQ = this.db.from('prices').select('id', { count: 'exact', head: true }).gt('price', 0);
                if (storeId) cQ = cQ.eq('store_id', storeId);
                if (inStockOnly !== undefined) cQ = cQ.eq('in_stock', inStockOnly);
                if (minPrice !== undefined) cQ = cQ.gte('price', minPrice);
                if (maxPrice !== undefined) cQ = cQ.lte('price', maxPrice);
                return cQ;
              })();

        const [pageRes, countRes] = await Promise.all([pageQ, countPromise]);
        if (pageRes.error) throw pageRes.error;
        if (countRes.error) throw countRes.error;
        priceRows = (pageRes.data || []) as any[];
        totalCount = countRes.count ?? priceRows.length;
        if (cachedTotal === undefined || cachedTotal === CACHE_NOT_FOUND) {
          memoryCache.set('fallback_price_count', countCacheKey, totalCount, 120 * 1000);
        }
      } else {
        let priceQuery = this.db
          .from('prices')
          .select(
            'price, product_variants!inner(product_id, products!inner(id, is_active, brand_id, category_id, updated_at))',
            { count: 'exact' }
          )
          .eq('product_variants.is_active', true)
          .eq('product_variants.products.is_active', true)
          .gt('price', 0);

        if (storeId) priceQuery = priceQuery.eq('store_id', storeId);
        if (inStockOnly !== undefined) priceQuery = priceQuery.eq('in_stock', inStockOnly);
        if (minPrice !== undefined) priceQuery = priceQuery.gte('price', minPrice);
        if (maxPrice !== undefined) priceQuery = priceQuery.lte('price', maxPrice);
        if (brandId) priceQuery = priceQuery.eq('product_variants.products.brand_id', brandId);
        if (catIds) priceQuery = priceQuery.in('product_variants.products.category_id', catIds);

        if (sort === 'price_asc') {
          priceQuery = priceQuery.order('price', { ascending: true }).order('id', { ascending: true });
        } else {
          priceQuery = priceQuery.order('updated_at', { ascending: false }).order('id', { ascending: false });
        }

        priceQuery = priceQuery.range(offset, fetchEnd);
        const { data, error: priceErr, count } = await priceQuery;
        if (priceErr) throw priceErr;
        priceRows = (data || []) as any[];
        totalCount = count ?? priceRows.length;
      }

      const uniqueProductIds: string[] = [];
      const seen = new Set<string>();
      for (const r of priceRows) {
        const pid = r.product_variants?.product_id;
        if (pid && !seen.has(pid)) {
          seen.add(pid);
          uniqueProductIds.push(pid);
          if (uniqueProductIds.length >= limit) break;
        }
      }

      const hydratedRows = await this.hydrateProductsByIdsOrdered(uniqueProductIds);
      return {
        rows: hydratedRows,
        total: totalCount,
        isCandidateSet: false,
      };
    }

    // ── Pure Browse Mode: standard DB sort & pagination across full catalog ──
    let query = this.db
      .from('products')
      .select(PRODUCT_LIST_SELECT, { count: 'exact' })
      .eq('is_active', true);

    if (catIds) {
      query = query.in('category_id', catIds);
    }
    if (brandId) {
      query = query.eq('brand_id', brandId);
    }

    if (sort === 'name_asc') {
      query = query.order('name', { ascending: true }).order('id', { ascending: true });
    } else if (sort === 'name_desc') {
      query = query.order('name', { ascending: false }).order('id', { ascending: false });
    } else {
      query = query.order('updated_at', { ascending: false }).order('id', { ascending: false });
    }

    query = query.range(offset, offset + limit - 1);

    const { data, error, count } = await query;
    if (error) throw error;

    return {
      rows: (data ?? []) as unknown as RawProduct[],
      total: count ?? 0,
      isCandidateSet: false,
    };
  }

  private async hydrateProductsByIdsOrdered(productIds: string[]): Promise<RawProduct[]> {
    if (productIds.length === 0) return [];
    const { data, error } = await this.db
      .from('products')
      .select(PRODUCT_LIST_SELECT)
      .in('id', productIds)
      .eq('is_active', true);

    if (error) throw error;
    const byId = new Map<string, any>();
    for (const row of (data as any[]) || []) byId.set(row.id, row);

    const ordered: RawProduct[] = [];
    for (const id of productIds) {
      const r = byId.get(id);
      if (r) ordered.push(r as RawProduct);
    }
    return ordered;
  }

  private async getFallbackStoreSummary(): Promise<
    Array<{
      productId: string;
      storeCount: number;
      storeIds: string[];
      inStock: boolean;
      minPrice: number;
    }>
  > {
    const cached = memoryCache.get<any[]>('fallback', 'store_summary');
    if (cached !== undefined && cached !== CACHE_NOT_FOUND) return cached;

    const { count: priceCnt } = await this.db
      .from('prices')
      .select('id', { count: 'exact', head: true });

    const PAGE = 1000;
    const priceOffsets: number[] = [];
    for (let o = 0; o < (priceCnt ?? 0); o += PAGE) priceOffsets.push(o);

    // Fetch pure PK-ordered prices + variant->product_id (2 parallel waves instead of 5)
    const allPriceRows: any[] = [];
    for (let i = 0; i < priceOffsets.length; i += 20) {
      const wave = priceOffsets.slice(i, i + 20);
      const res = await Promise.all(
        wave.map((off) =>
          this.db
            .from('prices')
            .select('store_id, price, in_stock, product_variants(product_id)')
            .order('id', { ascending: true })
            .range(off, off + PAGE - 1)
        )
      );
      for (const r of res) if (r.data) allPriceRows.push(...r.data);
    }

    const agg = new Map<
      string,
      { stores: Set<string>; inStock: boolean; minPrice: number }
    >();
    for (const r of allPriceRows) {
      const pNum = Number(r.price);
      if (!pNum || pNum <= 0) continue;
      const pid = r.product_variants?.product_id;
      if (!pid) continue;
      let entry = agg.get(pid);
      if (!entry) {
        entry = {
          stores: new Set<string>(),
          inStock: false,
          minPrice: pNum,
        };
        agg.set(pid, entry);
      }
      entry.stores.add(r.store_id);
      if (r.in_stock) entry.inStock = true;
      if (pNum < entry.minPrice) entry.minPrice = pNum;
    }

    const list = [...agg.entries()].map(([productId, e]) => ({
      productId,
      storeCount: e.stores.size,
      storeIds: [...e.stores],
      inStock: e.inStock,
      minPrice: e.minPrice,
    }));
    memoryCache.set('fallback', 'store_summary', list, 300 * 1000);
    return list;
  }

  /**
   * Fetch lightweight search suggestions for autocomplete.
   * Uses fast SQL search_products_fast RPC + product_search_summary (handles compact/hyphenated model codes
   * and avoids duplicate/stale rows), with fallback to direct products query if RPC is unavailable.
   */
  async findSearchSuggestions(q: string, limit = 8): Promise<any[]> {
    const sanitized = q.trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!sanitized || sanitized.length < 2) return [];

    const cacheKey = `${sanitized.toLowerCase()}:${limit}`;
    const cached = memoryCache.get<any[]>('suggestions', cacheKey);
    if (cached !== undefined && cached !== CACHE_NOT_FOUND) {
      return cached;
    }

    if (memoryCache.get<string>('rpc_status', 'search_products_fast') !== 'missing') {
      const { data: rpcRows, error: rpcError } = await this.db.rpc('search_products_fast', {
        p_query: sanitized,
        p_store_slug: null,
        p_category_slug: null,
        p_brand_slug: null,
        p_min_price: null,
        p_max_price: null,
        p_in_stock_only: null,
        p_min_stores: null,
        p_sort: 'relevance',
        p_limit: limit,
        p_offset: 0,
      });

      if (!rpcError && Array.isArray(rpcRows)) {
        const ids = rpcRows.map((r: any) => r.product_id).filter(Boolean);
        if (ids.length === 0) {
          memoryCache.set('suggestions', cacheKey, []);
          return [];
        }

        const { data: summaryRows, error: summaryErr } = await this.db
          .from('product_search_summary')
          .select('product_id, name, slug, image_url, brand_name, brand_slug, category_name, category_slug')
          .in('product_id', ids);

        if (!summaryErr && Array.isArray(summaryRows)) {
          const byId = new Map(summaryRows.map((r: any) => [r.product_id, r]));
          const ordered = ids
            .map((id: string) => byId.get(id))
            .filter(Boolean)
            .map((r: any) => ({
              id: r.product_id,
              name: r.name,
              slug: r.slug,
              image_url: r.image_url,
              brand: r.brand_slug ? { name: r.brand_name, slug: r.brand_slug } : null,
              category: r.category_slug ? { name: r.category_name, slug: r.category_slug } : null,
            }));
          memoryCache.set('suggestions', cacheKey, ordered);
          return ordered;
        }
      }
    }

    const tokens = sanitized.split(' ').filter(Boolean);
    const escPg = (pattern: string) =>
      pattern.replace(/[%_]/g, '\\$&').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const tokenWildcard = tokens.map((t) => t.replace(/[%_]/g, '\\$&')).join('%');
    const escapedPostgrest = tokenWildcard.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

    const orClauses = [
      `name.ilike."%${escapedPostgrest}%"`,
      `normalized_name.ilike."%${escapedPostgrest}%"`,
    ];

    if (tokens.length === 2) {
      const revWildcard = [tokens[1], tokens[0]].map((t) => t.replace(/[%_]/g, '\\$&')).join('%').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      orClauses.push(
        `name.ilike."%${revWildcard}%"`,
        `normalized_name.ilike."%${revWildcard}%"`
      );
    }

    // Match hyphenated/compact model codes (e.g., "wf1000xm5" -> "wf%1000xm5", "wf-1000xm5" -> "wf%1000xm5")
    for (const tok of tokens) {
      if (tok.includes('-')) {
        const dashParts = tok.split('-').filter(Boolean);
        if (dashParts.length >= 2) {
          const dashSplit = dashParts.map(escPg).join('%');
          orClauses.push(`name.ilike."%${dashSplit}%"`, `normalized_name.ilike."%${dashSplit}%"`);
        }
      } else {
        const m = tok.match(/^([a-z]{1,4})(\d[a-z0-9]{2,})$/i);
        if (tok.length >= 5 && m) {
          const boundarySplit = `${escPg(m[1])}%${escPg(m[2])}`;
          orClauses.push(`name.ilike."%${boundarySplit}%"`, `normalized_name.ilike."%${boundarySplit}%"`);
        }
      }
    }

    const { data, error } = await this.db
      .from('products')
      .select(`
        id,
        name,
        slug,
        image_url,
        brand:brands ( name, slug ),
        category:categories ( name, slug )
      `)
      .eq('is_active', true)
      .or(Array.from(new Set(orClauses)).join(','))
      .order('updated_at', { ascending: false })
      .limit(limit);

    if (error) throw error;
    const rows = data ?? [];
    memoryCache.set('suggestions', cacheKey, rows);
    return rows;
  }

  /**
   * Fetch complete product detail including brand, category, variants,
   * active prices, and store relations in a SINGLE round-trip query.
   * Explicitly selects all required fields without SELECT * or price_history.
   */
  async findProductDetailBySlug(slug: string): Promise<any | null> {
    const { data, error } = await this.db
      .from('products')
      .select(PRODUCT_DETAIL_SELECT)
      .eq('slug', slug)
      .eq('is_active', true)
      .maybeSingle();

    if (error) throw error;
    return data ?? null;
  }

  /**
   * Fetch a single product by slug including brand and category.
   * Retained for backward compatibility.
   */
  async findProductBySlug(slug: string): Promise<RawProduct | null> {
    const { data, error } = await this.db
      .from('products')
      .select(PRODUCT_DETAIL_SELECT)
      .eq('slug', slug)
      .eq('is_active', true)
      .maybeSingle();

    if (error) throw error;
    return (data as unknown as RawProduct) ?? null;
  }

  /**
   * Fetch multiple products by their exact slugs.
   * Includes brand, category, variants, and prices.
   */
  async findProductsBySlugs(slugs: string[]): Promise<RawProduct[]> {
    if (slugs.length === 0) return [];
    
    const { data, error } = await this.db
      .from('products')
      .select(COMPARE_SELECT)
      .in('slug', slugs)
      .eq('is_active', true);

    if (error) throw error;
    return (data ?? []) as unknown as RawProduct[];
  }

  /**
   * Fetch all active variants for a product by product ID.
   * Ordered by RAM (asc), then storage (asc), then color (asc), then id (asc).
   */
  async findVariantsByProductId(productId: string): Promise<RawVariant[]> {
    const { data, error } = await this.db
      .from('product_variants')
      .select(VARIANT_SELECT)
      .eq('product_id', productId)
      .eq('is_active', true)
      .order('ram_gb', { ascending: true, nullsFirst: false })
      .order('storage_gb', { ascending: true, nullsFirst: false })
      .order('color', { ascending: true, nullsFirst: false })
      .order('id', { ascending: true });

    if (error) throw error;
    return (data ?? []) as unknown as RawVariant[];
  }

  /**
   * Fetch all active categories ordered by sort_order.
   * Uses memoryCache with 10 minute TTL.
   */
  async findAllCategories() {
    const cached = memoryCache.get<any[]>('reference', 'categories');
    if (cached !== undefined && cached !== CACHE_NOT_FOUND) {
      return cached;
    }

    const { data, error } = await this.db
      .from('categories')
      .select('id, name, slug, parent_id, icon_url, sort_order, created_at')
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });

    if (error) throw error;
    const rows = data ?? [];
    memoryCache.set('reference', 'categories', rows);
    return rows;
  }

  /**
   * Fetch all active brands ordered alphabetically by name.
   * Uses memoryCache with 10 minute TTL.
   */
  async findAllBrands() {
    const cached = memoryCache.get<any[]>('reference', 'brands');
    if (cached !== undefined && cached !== CACHE_NOT_FOUND) {
      return cached;
    }

    const { data, error } = await this.db
      .from('brands')
      .select('id, name, slug, logo_url, normalized_name, created_at')
      .order('name', { ascending: true })
      .order('id', { ascending: true });

    if (error) throw error;
    const rows = data ?? [];
    memoryCache.set('reference', 'brands', rows);
    return rows;
  }

  /**
   * Fetch all price offers for a product across all its variants and all stores.
   * Returns raw rows — the service layer maps these to MultiStoreOffer[].
   *
   * Single round-trip: products -> variants -> prices -> stores.
   * No N+1; no SELECT *; uses explicit column selection.
   */
  async findMultiStoreOffers(slug: string): Promise<any | null> {
    const { data, error } = await this.db
      .from('products')
      .select(`
        id,
        name,
        slug,
        is_active,
        variants:product_variants (
          id,
          name,
          ram_gb,
          storage_gb,
          color,
          is_active,
          prices (
            id,
            variant_id,
            store_id,
            price,
            original_price,
            discount_percent,
            in_stock,
            stock_count,
            product_url,
            last_scraped_at,
            store:stores ( id, name, slug, logo_url, base_url )
          )
        )
      `)
      .eq('slug', slug)
      .eq('is_active', true)
      .maybeSingle();

    if (error) throw error;
    return data ?? null;
  }
}
