'use client';

import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Search, PackageSearch, AlertCircle, Sparkles, Loader2, X, SlidersHorizontal } from 'lucide-react';
import type { ProductWithRelations, Category, Brand, Pagination, SearchSortOption, SearchFacets } from '@/types';
import { productService } from '@/services/productService';
import { recordRecentQuery } from '@/lib/recentActivity';
import ProductCard from '@/components/products/ProductCard';
import FilterSidebar from '@/components/search/FilterSidebar';
import SortSelect from '@/components/search/SortSelect';
import ActiveFilters from '@/components/search/ActiveFilters';
import { ProductCardSkeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface SearchPageClientProps {
  initialCategories: Category[];
  initialBrands: Brand[];
}

/**
 * Increment 6H SearchPageClient — interactive search discovery & catalog navigation.
 * URL is the single source of truth for query, filters, sorting, and pagination.
 */
export default function SearchPageClient({
  initialCategories,
  initialBrands,
}: SearchPageClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  // ── Read state from URL ──────────────────────────────────────
  const q = searchParams.get('q') ?? '';
  const category = searchParams.get('category') ?? '';
  const brand = searchParams.get('brand') ?? '';
  const store = searchParams.get('store') ?? '';
  const ram = searchParams.get('ram') ?? '';
  const storage = searchParams.get('storage') ?? '';
  const minPriceRaw = searchParams.get('minPrice');
  const maxPriceRaw = searchParams.get('maxPrice');
  const minPriceParsed = minPriceRaw ? parseInt(minPriceRaw, 10) : NaN;
  const maxPriceParsed = maxPriceRaw ? parseInt(maxPriceRaw, 10) : NaN;
  const minPrice = Number.isFinite(minPriceParsed) && minPriceParsed >= 0 ? minPriceParsed : undefined;
  const maxPrice = Number.isFinite(maxPriceParsed) && maxPriceParsed >= 0 ? maxPriceParsed : undefined;
  const inStockOnly = searchParams.get('inStock') === 'true';
  const minStoresRaw = searchParams.get('minStores');
  const minStoresParsed = minStoresRaw ? parseInt(minStoresRaw, 10) : NaN;
  const minStores = Number.isFinite(minStoresParsed) && minStoresParsed >= 1 ? minStoresParsed : undefined;
  const sort = (searchParams.get('sort') ?? 'relevance') as SearchSortOption;
  const rawPage = parseInt(searchParams.get('page') ?? '1', 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

  // ── Debounced Search Input state ─────────────────────────────
  const [searchInput, setSearchInput] = useState(q);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isInputFocusedRef = useRef(false);
  const lastCommittedQueryRef = useRef(q);
  const pendingQueriesRef = useRef<Set<string>>(new Set());
  const externalPopNavRef = useRef(false);

  // Track browser Back/Forward so external history navigation updates input cleanly
  useEffect(() => {
    const onPopState = () => {
      externalPopNavRef.current = true;
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Sync search input ONLY on external navigation (Back/Forward, Popular pills, Clear),
  // never clobbering active user keystrokes while debounced URL sync is in flight.
  useEffect(() => {
    if (externalPopNavRef.current) {
      externalPopNavRef.current = false;
      pendingQueriesRef.current.clear();
      lastCommittedQueryRef.current = q;
      setSearchInput(q);
      return;
    }

    if (q === lastCommittedQueryRef.current) {
      pendingQueriesRef.current.delete(q);
      return;
    }

    if (pendingQueriesRef.current.has(q)) {
      pendingQueriesRef.current.delete(q);
      return;
    }

    if (isInputFocusedRef.current) {
      return;
    }

    lastCommittedQueryRef.current = q;
    setSearchInput(q);
  }, [q]);

  // ── Data state ───────────────────────────────────────────────
  const [products, setProducts] = useState<ProductWithRelations[]>([]);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [facets, setFacets] = useState<SearchFacets | null>(null);
  const [didYouMean, setDidYouMean] = useState<string | null>(null);
  const [relaxedMatches, setRelaxedMatches] = useState<ProductWithRelations[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recommendedProducts, setRecommendedProducts] = useState<ProductWithRelations[]>([]);
  const [recommendedCategory, setRecommendedCategory] = useState<string>('');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const lastRecordedQueryRef = useRef<string>('');
  const abortControllerRef = useRef<AbortController | null>(null);

  // ── Fetch products whenever URL params change ─────────────────
  const fetchProducts = useCallback(async () => {
    // Abort previous in-flight request so obsolete queries cannot overwrite newer results
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const result = await productService.search(
        {
          q,
          category,
          brand,
          store,
          ram: ram || undefined,
          storage: storage || undefined,
          minPrice,
          maxPrice,
          inStock: inStockOnly || undefined,
          minStores,
          sort,
          page,
          limit: 12,
        },
        controller.signal
      );

      // Only update state if this request wasn't superseded
      if (!controller.signal.aborted) {
        setProducts(result.data);
        setPagination(result.pagination);
        setFacets(result.facets ?? null);
        setDidYouMean(result.didYouMean ?? null);
        setRelaxedMatches(result.relaxedMatches ?? []);

        // Save recent local activity & search history once a non-empty search query settles on page 1
        const normalizedQ = q.trim().replace(/\s+/g, ' ');
        if (normalizedQ && page === 1 && lastRecordedQueryRef.current !== normalizedQ) {
          lastRecordedQueryRef.current = normalizedQ;
          recordRecentQuery(normalizedQ);
          import('@/lib/axios').then(({ default: apiClient }) => {
            apiClient
              .post('/api/v1/search-history', {
                query: normalizedQ,
                resultCount: result.pagination.total,
              })
              .catch(() => {});
          });
        }
      }
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        return;
      }
      setError('Unable to load products. Please check your connection and try again.');
      setProducts([]);
      setPagination(null);
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [q, category, brand, store, ram, storage, minPrice, maxPrice, inStockOnly, minStores, sort, page]);

  useEffect(() => {
    fetchProducts();
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [fetchProducts]);

  // Fetch scroll-down recommended products based on current search category
  useEffect(() => {
    const topCatSlug = category || products[0]?.category?.slug;
    const topCatName = products[0]?.category?.name || 'Category';
    if (!topCatSlug || products.length === 0) {
      setRecommendedProducts([]);
      return;
    }

    setRecommendedCategory(topCatName);
    const displayedIds = new Set(products.map((p) => p.id));

    productService
      .getProducts({ category: topCatSlug, sort: 'store_count_desc', limit: 24 })
      .then((res) => {
        const items = Array.isArray(res.data) ? res.data : [];
        const filtered = items.filter((p) => !displayedIds.has(p.id));
        setRecommendedProducts((filtered.length >= 4 ? filtered : items).slice(0, 8));
      })
      .catch(() => {
        setRecommendedProducts([]);
      });
  }, [category, products]);

  // ── URL update helpers ───────────────────────────────────────
  const updateURL = useCallback(
    (updates: Record<string, string>, options?: { replace?: boolean }) => {
      const params = new URLSearchParams(searchParams.toString());
      Object.entries(updates).forEach(([key, value]) => {
        if (value) {
          params.set(key, value);
        } else {
          params.delete(key);
        }
      });
      if ('q' in updates) {
        const nextQ = updates.q ?? '';
        lastCommittedQueryRef.current = nextQ;
        pendingQueriesRef.current.add(nextQ);
        if (pendingQueriesRef.current.size > 16) {
          pendingQueriesRef.current.clear();
          pendingQueriesRef.current.add(nextQ);
        }
      }
      // Reset to page 1 whenever filters/sort change
      if (!('page' in updates)) params.delete('page');
      const nextUrl = `/search?${params.toString()}`;
      if (options?.replace) {
        router.replace(nextUrl, { scroll: false });
      } else {
        router.push(nextUrl, { scroll: false });
      }
    },
    [router, searchParams]
  );

  const handleSearchInputChange = (val: string) => {
    setSearchInput(val);
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      updateURL({ q: val.trim() }, { replace: true });
    }, 300);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    updateURL({ q: searchInput.trim() });
  };

  const handleClearSearch = () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    lastCommittedQueryRef.current = '';
    setSearchInput('');
    updateURL({ q: '' });
  };

  const handleCategoryChange = (slug: string) => updateURL({ category: slug });
  const handleBrandChange = (slug: string) => updateURL({ brand: slug });
  const handleStoreChange = (slug: string) => updateURL({ store: slug });
  const handleRamChange = (val: string) => updateURL({ ram: val });
  const handleStorageChange = (val: string) => updateURL({ storage: val });
  const handlePriceChange = (min?: number, max?: number) =>
    updateURL({
      minPrice: min !== undefined ? String(min) : '',
      maxPrice: max !== undefined ? String(max) : '',
    });
  const handleInStockChange = (inStock?: boolean) =>
    updateURL({ inStock: inStock ? 'true' : '' });
  const handleMinStoresChange = (ms?: number) =>
    updateURL({ minStores: ms ? String(ms) : '' });
  const handleSortChange = (s: SearchSortOption) => updateURL({ sort: s });
  const handlePageChange = (p: number) => updateURL({ page: String(p) });
  const handleClearAll = () => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    lastCommittedQueryRef.current = '';
    setSearchInput('');
    updateURL({
      q: '',
      category: '',
      brand: '',
      store: '',
      ram: '',
      storage: '',
      minPrice: '',
      maxPrice: '',
      inStock: '',
      minStores: '',
    });
  };

  // ── Active filter chips ──────────────────────────────────────
  const activeFilters = [
    q && {
      label: `Search: "${q}"`,
      onRemove: handleClearSearch,
    },
    category && {
      label: `Category: ${initialCategories.find((c) => c.slug === category)?.name ?? category}`,
      onRemove: () => handleCategoryChange(''),
    },
    brand && {
      label: `Brand: ${brand
        .split(',')
        .map((s) => initialBrands.find((b) => b.slug === s)?.name ?? s)
        .join(', ')}`,
      onRemove: () => handleBrandChange(''),
    },
    ram && {
      label: `RAM: ${ram.toUpperCase()}`,
      onRemove: () => handleRamChange(''),
    },
    storage && {
      label: `Storage: ${storage.toUpperCase()}`,
      onRemove: () => handleStorageChange(''),
    },
    store && {
      label: `Store: ${store}`,
      onRemove: () => handleStoreChange(''),
    },
    (minPrice !== undefined || maxPrice !== undefined) && {
      label: `Price: Rs. ${minPrice?.toLocaleString() ?? '0'} – ${maxPrice ? 'Rs. ' + maxPrice.toLocaleString() : 'Any'}`,
      onRemove: () => handlePriceChange(undefined, undefined),
    },
    inStockOnly && {
      label: 'In Stock Only',
      onRemove: () => handleInStockChange(false),
    },
    minStores === 2 && {
      label: '2+ Stores Found',
      onRemove: () => handleMinStoresChange(undefined),
    },
  ].filter(Boolean) as { label: string; onRemove: () => void }[];

  const total = pagination?.total ?? 0;
  const totalPages = pagination?.totalPages ?? 0;

  return (
    <div className="container-section py-5 sm:py-8 lg:py-10">
      {/* ── Page header & toolbar ──── */}
      <div className="mb-4 sm:mb-6 pb-4 sm:pb-6 border-b border-[#F5F5F4] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 sm:gap-4">
        <div className="min-w-0">
          {q ? (
            <>
              <p className="text-xs font-medium uppercase tracking-wider text-[#78716C] mb-1">
                Search results
              </p>
              <h1 className="font-display text-xl sm:text-3xl font-extrabold text-[#111111] tracking-tight flex flex-wrap items-baseline gap-2.5">
                <span className="truncate">&ldquo;{q}&rdquo;</span>
                {!loading && pagination && (
                  <span className="text-xs sm:text-sm font-medium text-[#78716C] font-price tabular-nums">
                    {total.toLocaleString()} {total === 1 ? 'product' : 'products'}
                  </span>
                )}
              </h1>
            </>
          ) : (
            <h1 className="font-display text-xl sm:text-3xl font-extrabold text-[#111111] tracking-tight flex flex-wrap items-baseline gap-2.5">
              <span>All Products</span>
              {!loading && pagination && (
                <span className="text-xs sm:text-sm font-medium text-[#78716C] font-price tabular-nums">
                  {total.toLocaleString()} {total === 1 ? 'product' : 'products'}
                </span>
              )}
            </h1>
          )}
        </div>

        <form onSubmit={handleSearchSubmit} className="relative flex-1 lg:max-w-md w-full lg:mx-4">
          <div className="flex items-center gap-1.5 h-12 sm:h-11 pl-3.5 sm:pl-4 pr-1.5 rounded-full border border-[#E7E5E4] bg-white focus-within:border-[#111111] focus-within:ring-2 focus-within:ring-[#111111]/10 transition-all">
            {loading ? (
              <Loader2 className="w-4 h-4 text-[#111111] animate-spin shrink-0" aria-hidden="true" />
            ) : (
              <Search className="w-4 h-4 text-[#78716C] shrink-0" aria-hidden="true" />
            )}
            <Input
              id="search-page-input"
              value={searchInput}
              onFocus={() => {
                isInputFocusedRef.current = true;
              }}
              onBlur={() => {
                isInputFocusedRef.current = false;
              }}
              onChange={(e) => handleSearchInputChange(e.target.value)}
              placeholder="Search products, brands, models..."
              className="border-0 shadow-none focus-visible:ring-0 bg-transparent text-base sm:text-sm h-10 sm:h-9 px-1.5 text-[#111111] placeholder:text-[#78716C]"
              aria-label="Search catalog"
            />
            {searchInput && (
              <button
                type="button"
                onClick={handleClearSearch}
                className="w-9 h-9 flex items-center justify-center rounded-full text-[#78716C] hover:text-[#111111] hover:bg-[#F5F5F4] transition-colors shrink-0"
                title="Clear search"
                aria-label="Clear search"
              >
                <X className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              </button>
            )}
            <Button
              type="submit"
              size="sm"
              className="h-9 sm:h-8 px-3.5 sm:px-4 text-xs shrink-0 rounded-full bg-[#111111] text-white hover:bg-[#27272A]"
            >
              Search
            </Button>
          </div>
        </form>

        <div className="flex items-center gap-2.5 w-full lg:w-auto">
          <Button
            type="button"
            variant="outline"
            onClick={() => setMobileFiltersOpen(true)}
            id="filter-toggle-button"
            aria-expanded={mobileFiltersOpen}
            className="lg:hidden h-11 px-4 rounded-full border-[#E7E5E4] bg-white text-[#111111] font-medium shrink-0"
          >
            <SlidersHorizontal className="w-4 h-4 mr-2" aria-hidden="true" />
            <span>Filters</span>
            {activeFilters.length > 0 && (
              <span className="ml-2 w-5 h-5 rounded-full bg-[#111111] text-white text-xs flex items-center justify-center font-bold tabular-nums">
                {activeFilters.length}
              </span>
            )}
          </Button>

          <SortSelect value={sort} onChange={handleSortChange} className="flex-1 lg:flex-initial min-w-0" />
        </div>
      </div>

      <div className="flex flex-col lg:flex-row gap-6 lg:gap-8">
        {/* ── Sidebar ─────────────────────────────────────── */}
        <FilterSidebar
          categories={initialCategories}
          brands={initialBrands}
          facets={facets}
          selectedCategory={category}
          selectedBrand={brand}
          selectedStore={store}
          selectedRam={ram}
          selectedStorage={storage}
          minPrice={minPrice}
          maxPrice={maxPrice}
          inStockOnly={inStockOnly}
          minStores={minStores}
          showSpecFilters={category === 'mobiles' || category === 'tablets' || /phone|galaxy|iphone|redmi|infinix|tecno|vivo|oppo|realme|xiaomi/i.test(q)}
          onCategoryChange={handleCategoryChange}
          onBrandChange={handleBrandChange}
          onStoreChange={handleStoreChange}
          onRamChange={handleRamChange}
          onStorageChange={handleStorageChange}
          onPriceChange={handlePriceChange}
          onInStockChange={handleInStockChange}
          onMinStoresChange={handleMinStoresChange}
          onClearAll={handleClearAll}
          mobileOpen={mobileFiltersOpen}
          onMobileOpenChange={setMobileFiltersOpen}
          totalCount={!loading && pagination ? total : undefined}
          hideMobileTrigger
        />

        {/* ── Main content ────────────────────────────────── */}
        <div className="flex-1 min-w-0">
          {activeFilters.length > 0 && (
            <div className="mb-5">
              <ActiveFilters filters={activeFilters} />
            </div>
          )}

          {/* Error state */}
          {error && (
            <div
              role="alert"
              className="flex items-start gap-3 p-5 rounded-2xl border border-rose-200 bg-rose-50 text-rose-700 mb-6"
            >
              <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <p className="font-semibold text-sm">Unable to load products</p>
                <p className="text-sm mt-0.5 text-rose-600">{error}</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3 rounded-full border-rose-200 bg-white text-rose-700 hover:bg-rose-100"
                  onClick={fetchProducts}
                >
                  Try again
                </Button>
              </div>
            </div>
          )}

          {/* Loading state */}
          {loading && (
            <div>
              <div
                className="flex items-center gap-2.5 mb-5 px-4 py-3 rounded-2xl bg-[#F5F5F4] border border-[#E7E5E4] text-[#111111] text-sm font-medium"
                role="status"
                aria-live="polite"
              >
                <Loader2 className="w-4 h-4 animate-spin text-[#111111] flex-shrink-0" aria-hidden="true" />
                <span>Searching{q ? ` for "${q}"` : ' products'} across Pakistan&apos;s verified stores...</span>
              </div>
              <div
                className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3 sm:gap-5"
                aria-busy="true"
                aria-label="Loading products"
              >
                {Array.from({ length: 12 }).map((_, i) => (
                  <ProductCardSkeleton key={i} />
                ))}
              </div>
            </div>
          )}

          {/* Empty state with Did you mean + relaxed matches */}
          {!loading && !error && products.length === 0 && (
            <div className="space-y-8">
              <div className="flex flex-col items-center justify-center py-12 px-4 text-center rounded-2xl border border-[#E7E5E4] bg-[#F5F5F4]/40">
                <div className="w-14 h-14 rounded-2xl bg-white border border-[#E7E5E4] flex items-center justify-center mb-4">
                  <PackageSearch
                    className="w-7 h-7 text-[#78716C]"
                    aria-hidden="true"
                  />
                </div>
                <h2 className="font-display text-lg font-bold text-[#111111] mb-1">
                  No products found {q ? `for "${q}"` : ''}
                </h2>

                {didYouMean && (
                  <p className="text-sm text-[#57534E] mb-4">
                    Did you mean:{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setSearchInput(didYouMean);
                        lastCommittedQueryRef.current = didYouMean;
                        updateURL({ q: didYouMean });
                      }}
                      className="font-semibold text-[#16A34A] hover:underline cursor-pointer"
                    >
                      {didYouMean}
                    </button>
                    ?
                  </p>
                )}

                {!didYouMean && (
                  <p className="text-sm text-[#57534E] max-w-md mb-5">
                    We couldn&apos;t find an exact match in our catalog for your current search or filter selection.
                  </p>
                )}

                {/* Quick Category Recovery Chips */}
                <div className="flex flex-wrap items-center justify-center gap-2 mb-5">
                  {[
                    { slug: 'mobiles', label: 'Mobiles' },
                    { slug: 'air-conditioners', label: 'Air Conditioners' },
                    { slug: 'refrigerators', label: 'Refrigerators' },
                    { slug: 'tvs', label: 'LED TVs' },
                    { slug: 'laptops', label: 'Laptops' },
                    { slug: 'headphones-audio', label: 'Earbuds' },
                  ].map((cat) => (
                    <button
                      key={cat.slug}
                      type="button"
                      onClick={() => {
                        setSearchInput('');
                        lastCommittedQueryRef.current = '';
                        updateURL({ q: '', category: cat.slug });
                      }}
                      className="px-3.5 py-1.5 rounded-full bg-white border border-[#E7E5E4] text-xs font-medium text-[#111111] hover:bg-[#111111] hover:text-white hover:border-[#111111] transition-colors cursor-pointer"
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>

                <div className="text-left bg-white border border-[#E7E5E4] rounded-2xl p-5 max-w-md w-full mb-5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#111111] uppercase tracking-wider mb-2.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#16A34A]" />
                    <span>Search tips</span>
                  </div>
                  <ul className="text-xs text-[#57534E] space-y-1.5 list-disc pl-4">
                    <li>Try a shorter product name (e.g. &ldquo;iPhone&rdquo; or &ldquo;Galaxy A08&rdquo;)</li>
                    <li>Search by brand + model code (e.g. &ldquo;HSU-19HFAB&rdquo; or &ldquo;HRF-316&rdquo;)</li>
                    <li>Try Pakistani shortcuts like &ldquo;ac&rdquo;, &ldquo;fridge&rdquo;, &ldquo;4/64&rdquo;, or &ldquo;1.5t&rdquo;</li>
                  </ul>
                </div>

                {activeFilters.length > 0 && (
                  <Button
                    variant="default"
                    size="sm"
                    onClick={handleClearAll}
                    className="rounded-full px-5"
                  >
                    Clear all filters
                  </Button>
                )}
              </div>

              {relaxedMatches.length > 0 && (
                <div>
                  <h3 className="font-display text-base sm:text-lg font-bold text-[#111111] mb-4">
                    Closest matches found
                  </h3>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
                    {relaxedMatches.map((item) => (
                      <ProductCard
                        key={item.id}
                        product={item}
                        variantCount={item.variant_count ?? 1}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Product grid */}
          {!loading && !error && products.length > 0 && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3 sm:gap-5">
                {products.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    variantCount={product.variant_count ?? 0}
                  />
                ))}
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <nav
                  className="flex items-center justify-center gap-2 sm:gap-2 mt-8 sm:mt-10"
                  aria-label="Search results pagination"
                >
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => handlePageChange(page - 1)}
                    aria-label="Previous page"
                    className="min-h-[44px] h-11 sm:h-9 rounded-full px-4 shrink-0"
                  >
                    Previous
                  </Button>

                  <span className="sm:hidden px-3 text-xs font-semibold text-[#57534E] font-price tabular-nums whitespace-nowrap">
                    Page {page} of {totalPages}
                  </span>

                  <div className="hidden sm:flex items-center gap-1">
                    {buildPageNumbers(page, totalPages).map((p, i) =>
                      p === '...' ? (
                        <span key={`ellipsis-${i}`} className="px-2 text-[#78716C] text-sm">
                          &hellip;
                        </span>
                      ) : (
                        <Button
                          key={p}
                          variant={p === page ? 'default' : 'ghost'}
                          size="sm"
                          onClick={() => handlePageChange(p as number)}
                          aria-label={`Page ${p}`}
                          aria-current={p === page ? 'page' : undefined}
                          className={
                            p === page
                              ? 'w-9 h-9 p-0 rounded-full bg-[#111111] text-white font-price tabular-nums'
                              : 'w-9 h-9 p-0 rounded-full text-[#57534E] hover:text-[#111111] hover:bg-[#F5F5F4] font-price tabular-nums'
                          }
                        >
                          {p}
                        </Button>
                      )
                    )}
                  </div>

                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= totalPages}
                    onClick={() => handlePageChange(page + 1)}
                    aria-label="Next page"
                    className="min-h-[44px] h-11 sm:h-9 rounded-full px-4 shrink-0"
                  >
                    Next
                  </Button>
                </nav>
              )}

              {/* Result count */}
              <p className="text-center text-xs text-[#78716C] mt-3 font-price tabular-nums">
                Showing {(page - 1) * 12 + 1}&ndash;{Math.min(page * 12, total)} of {total.toLocaleString()}
              </p>

              {/* Scroll-Down Similar & Recommended Products Section */}
              {recommendedProducts.length > 0 && (
                <div className="mt-14 pt-8 border-t border-[#E7E5E4]">
                  <div className="mb-5">
                    <h3 className="font-display text-lg font-bold text-[#111111] flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-[#16A34A]" />
                      <span>Multi-Store Verified in {recommendedCategory}</span>
                    </h3>
                    <p className="text-xs text-[#78716C] mt-0.5">
                      Side-by-side offers verified across 2+ core stores in this category
                    </p>
                  </div>

                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
                    {recommendedProducts.map((p) => (
                      <ProductCard key={p.id} product={p} variantCount={p.variant_count ?? 1} />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────

function buildPageNumbers(current: number, total: number): (number | '...')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);

  const pages: (number | '...')[] = [1];
  if (current > 3) pages.push('...');
  for (let p = Math.max(2, current - 1); p <= Math.min(total - 1, current + 1); p++) {
    pages.push(p);
  }
  if (current < total - 2) pages.push('...');
  pages.push(total);
  return pages;
}
