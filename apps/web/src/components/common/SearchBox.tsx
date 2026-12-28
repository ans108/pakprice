'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { Search, Loader2, ArrowRight, X, Tag, FolderOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { productService } from '@/services/productService';
import {
  recordRecentQuery,
  saveHomeSearchQuery,
  getHomeSearchQuery,
  markHomeSearchFromDropdown,
  clearHomeSearchFromDropdown,
  consumeHomeSearchFromDropdown,
  clearHomeSearchState,
  HOME_SEARCH_CLEARED_EVENT,
} from '@/lib/recentActivity';
import type { RichSearchSuggestResponse } from '@/types';
import { cn } from '@/utils/cn';
import ProductImage from '@/components/products/ProductImage';

interface SearchBoxProps {
  className?: string;
  placeholder?: string;
  size?: 'default' | 'lg';
  /** Pre-fill the search box (e.g. when navigating back from /search) */
  initialQuery?: string;
  /** Whether to render popular quick-search pills under the input */
  showPopular?: boolean;
}

const popularSearches = [
  'Haier 1.5 Ton AC',
  'TCL 43" QLED',
  'Samsung Galaxy A08',
  'iPhone 16 Pro',
  'MacBook Pro',
];

/**
 * Pure-White Editorial SearchBox — real-time autocomplete suggestions & search navigation.
 */
export default function SearchBox({
  className,
  placeholder = 'Search phones, ACs, LED TVs, laptops, fragrances...',
  size = 'default',
  initialQuery = '',
  showPopular = true,
}: SearchBoxProps) {
  const [query, setQuery] = useState(initialQuery);
  const [suggestData, setSuggestData] = useState<RichSearchSuggestResponse | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);

  const router = useRouter();
  const pathname = usePathname();
  const isHomePage = pathname === '/';
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef<number>(0);
  const hasRestoredRef = useRef<boolean>(false);
  /** Controls whether changing `query` triggers a debounced autocomplete fetch + dropdown open */
  const shouldFetchOnQueryChangeRef = useRef<boolean>(false);
  /** Set true when restoring after a direct dropdown click so suggestions re-open immediately */
  const immediateOpenRef = useRef<boolean>(false);

  const suggestions = suggestData?.products ?? [];
  const suggestCategories = suggestData?.categories ?? [];
  const suggestBrands = suggestData?.brands ?? [];

  const fetchSuggestions = useCallback(async (rawQuery: string, openDropdown: boolean) => {
    const trimmed = rawQuery.trim();
    if (trimmed.length < 2) {
      if (abortControllerRef.current) abortControllerRef.current.abort();
      setSuggestData(null);
      setIsOpen(false);
      setIsLoading(false);
      return;
    }

    if (abortControllerRef.current) abortControllerRef.current.abort();
    const currentReqId = ++requestIdRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsLoading(true);
    try {
      const res = await productService.getRichSuggestions(trimmed, controller.signal);
      if (!controller.signal.aborted && currentReqId === requestIdRef.current) {
        setSuggestData(res);
        if (openDropdown) setIsOpen(true);
        setSelectedIndex(-1);
      }
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
        return;
      }
      if (currentReqId === requestIdRef.current) {
        setSuggestData({ success: true, products: [], categories: [], brands: [] });
        if (openDropdown) setIsOpen(true);
      }
    } finally {
      if (!controller.signal.aborted && currentReqId === requestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  // Restore saved homepage query on mount (URL ?q= / initialQuery always take priority)
  useEffect(() => {
    if (hasRestoredRef.current) return;
    hasRestoredRef.current = true;

    const urlQuery = new URLSearchParams(window.location.search).get('q')?.trim() ?? '';
    if (initialQuery.trim() || urlQuery) {
      if (urlQuery && !initialQuery.trim()) {
        shouldFetchOnQueryChangeRef.current = false;
        setQuery(urlQuery);
      }
      return;
    }

    if (!isHomePage) return;

    const saved = getHomeSearchQuery();
    const fromDropdown = consumeHomeSearchFromDropdown();
    if (saved.trim().length > 0) {
      if (fromDropdown && saved.trim().length >= 2) {
        immediateOpenRef.current = true;
        shouldFetchOnQueryChangeRef.current = true;
      } else {
        shouldFetchOnQueryChangeRef.current = false;
      }
      setQuery(saved);
    }
  }, [initialQuery, isHomePage]);

  // Handle bfcache Back navigation + explicit Home / logo clear clicks while on "/"
  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || !isHomePage) return;
      const urlQuery = new URLSearchParams(window.location.search).get('q')?.trim() ?? '';
      if (initialQuery.trim() || urlQuery) return;
      const saved = getHomeSearchQuery();
      const fromDropdown = consumeHomeSearchFromDropdown();
      if (saved.trim().length > 0) {
        setQuery(saved);
        if (fromDropdown && saved.trim().length >= 2) {
          void fetchSuggestions(saved, true);
        }
      }
    };

    const handleCleared = () => {
      if (abortControllerRef.current) abortControllerRef.current.abort();
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      shouldFetchOnQueryChangeRef.current = false;
      immediateOpenRef.current = false;
      setQuery('');
      setSuggestData(null);
      setIsOpen(false);
      setIsLoading(false);
      setSelectedIndex(-1);
    };

    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener(HOME_SEARCH_CLEARED_EVENT, handleCleared);
    return () => {
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener(HOME_SEARCH_CLEARED_EVENT, handleCleared);
    };
  }, [fetchSuggestions, initialQuery, isHomePage]);

  // Close suggestions when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Fetch rich suggestions when query changes (debounced ~220ms, immediate on dropdown-back restore)
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      if (abortControllerRef.current) abortControllerRef.current.abort();
      setSuggestData(null);
      setIsOpen(false);
      setIsLoading(false);
      immediateOpenRef.current = false;
      return;
    }

    if (!shouldFetchOnQueryChangeRef.current) return;

    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);

    if (immediateOpenRef.current) {
      immediateOpenRef.current = false;
      void fetchSuggestions(trimmed, true);
      return;
    }

    debounceTimerRef.current = setTimeout(() => {
      void fetchSuggestions(trimmed, true);
    }, 220);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [query, fetchSuggestions]);

  const navigateToSearch = (term: string) => {
    const q = term.trim();
    if (!q) return;
    if (isHomePage) {
      saveHomeSearchQuery(q);
      clearHomeSearchFromDropdown();
    }
    recordRecentQuery(q);
    setIsOpen(false);
    router.push(`/search?q=${encodeURIComponent(q)}`);
  };

  const navigateToProduct = (slug: string) => {
    if (isHomePage && query.trim().length > 0) {
      saveHomeSearchQuery(query);
      markHomeSearchFromDropdown();
    }
    setIsOpen(false);
    router.push(`/products/${slug}`);
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIndex >= 0 && selectedIndex < suggestions.length) {
      navigateToProduct(suggestions[selectedIndex].slug);
    } else {
      navigateToSearch(query);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev < suggestions.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : suggestions.length - 1));
    } else if (e.key === 'Escape') {
      setIsOpen(false);
    }
  };

  const handleClear = () => {
    if (abortControllerRef.current) abortControllerRef.current.abort();
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    shouldFetchOnQueryChangeRef.current = false;
    immediateOpenRef.current = false;
    if (isHomePage) clearHomeSearchState();
    setQuery('');
    setSuggestData(null);
    setIsOpen(false);
    setIsLoading(false);
    inputRef.current?.focus();
  };

  const navigateToFilter = (params: string) => {
    if (isHomePage && query.trim().length > 0) {
      saveHomeSearchQuery(query);
      clearHomeSearchFromDropdown();
    }
    setIsOpen(false);
    router.push(`/search?${params}`);
  };

  const handlePopularClick = (term: string) => {
    shouldFetchOnQueryChangeRef.current = false;
    setQuery(term);
    navigateToSearch(term);
  };

  return (
    <div ref={containerRef} className={cn('w-full', className)}>
      {/* Anchor container: Dropdown is anchored directly beneath the search input bar */}
      <div className="relative w-full">
        <form onSubmit={handleSearch} role="search" aria-label="Product search">
          <div
            className={cn(
              'flex items-center gap-1.5 sm:gap-2 rounded-full border-[1.5px] border-[#E7E5E4] bg-white shadow-[0_8px_30px_-12px_rgba(17,17,17,0.08)]',
              'hover:border-[#D6D3D1] focus-within:border-[#111111] focus-within:ring-2 focus-within:ring-[#111111]/10',
              'transition-all duration-200',
              size === 'lg' ? 'h-12 sm:h-14 pl-4 sm:pl-5 pr-1.5' : 'h-12 sm:h-11 pl-4 pr-1.5'
            )}
          >
            {isLoading ? (
              <Loader2
                className={cn(
                  'text-[#111111] animate-spin flex-shrink-0',
                  size === 'lg' ? 'w-5 h-5' : 'w-4 h-4'
                )}
                aria-hidden="true"
              />
            ) : (
              <Search
                className={cn(
                  'text-[#78716C] flex-shrink-0',
                  size === 'lg' ? 'w-5 h-5' : 'w-4 h-4'
                )}
                aria-hidden="true"
              />
            )}

            <Input
              ref={inputRef}
              id="product-search-input"
              type="text"
              value={query}
              onChange={(e) => {
                const nextValue = e.target.value;
                shouldFetchOnQueryChangeRef.current = true;
                immediateOpenRef.current = false;
                setQuery(nextValue);
                if (isHomePage) {
                  saveHomeSearchQuery(nextValue);
                  clearHomeSearchFromDropdown();
                }
              }}
              onFocus={() => {
                if (suggestions.length > 0) {
                  setIsOpen(true);
                } else if (query.trim().length >= 2) {
                  void fetchSuggestions(query, true);
                }
              }}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              className={cn(
                'border-0 shadow-none focus-visible:ring-0 focus-visible:border-transparent bg-transparent flex-1 min-w-0 px-1.5 sm:px-2 text-base text-[#111111] placeholder:text-[#78716C]',
                size === 'lg' ? 'h-10 sm:h-12' : 'h-10 sm:h-9'
              )}
              autoComplete="off"
              aria-label="Search for products"
              aria-expanded={isOpen}
              aria-autocomplete="list"
            />

            {/* Clear button */}
            {query.length > 0 && (
              <button
                type="button"
                id="search-clear-button"
                onClick={handleClear}
                className="w-8 h-8 flex items-center justify-center rounded-full text-[#78716C] hover:text-[#111111] hover:bg-[#F5F5F4] transition-colors flex-shrink-0"
                aria-label="Clear search input"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            <Button
              type="submit"
              id="search-submit-button"
              className={cn(
                'flex-shrink-0 rounded-full bg-[#111111] text-white hover:bg-[#27272A] font-medium transition-colors text-sm',
                size === 'lg' ? 'h-9 sm:h-11 px-4 sm:px-6' : 'h-9 px-4'
              )}
            >
              Search
            </Button>
          </div>
        </form>

        {/* Rich Autocomplete Dropdown */}
        {isOpen && (
          <div
            id="search-suggestions-dropdown"
            className={cn(
              'absolute left-0 right-0 top-full mt-2 z-50 w-full',
              'rounded-2xl border border-[#E7E5E4] bg-white shadow-2xl',
              'animate-in fade-in-0 zoom-in-95 duration-150',
              'max-h-[60vh] overflow-y-auto overscroll-contain'
            )}
            style={{ zIndex: 9999 }}
            role="listbox"
          >
            <div className="p-2 flex flex-col gap-0.5">
              {/* Brand / Category quick-jump pills */}
              {(suggestBrands.length > 0 || suggestCategories.length > 0) && (
                <div className="px-2.5 py-2 flex flex-wrap items-center gap-1.5 border-b border-[#F5F5F4] mb-1">
                  {suggestBrands.map((b) => (
                    <button
                      key={`brand-${b.slug}`}
                      type="button"
                      onClick={() => navigateToFilter(`brand=${encodeURIComponent(b.slug)}`)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F5F5F4] hover:bg-[#111111] hover:text-white text-[11px] font-semibold text-[#111111] transition-colors cursor-pointer"
                    >
                      <Tag className="w-3 h-3" />
                      <span>All {b.name} &rarr;</span>
                    </button>
                  ))}
                  {suggestCategories.map((c) => (
                    <button
                      key={`cat-${c.slug}`}
                      type="button"
                      onClick={() => navigateToFilter(`category=${encodeURIComponent(c.slug)}`)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F0FDF4] hover:bg-[#16A34A] hover:text-white border border-[#BBF7D0] text-[11px] font-semibold text-[#15803D] transition-colors cursor-pointer"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>{c.name} &rarr;</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="px-3 py-1.5 text-[10px] font-semibold text-[#78716C] uppercase tracking-wider flex items-center justify-between">
                <span>Products</span>
                <span>Live Price</span>
              </div>

              {suggestions.length === 0 ? (
                <div className="px-4 py-4 text-center text-sm text-[#78716C]">
                  {isLoading ? 'Searching catalog...' : 'No matching products found.'}
                </div>
              ) : (
                suggestions.map((item, idx) => (
                  <div
                    key={item.slug}
                    role="option"
                    aria-selected={selectedIndex === idx}
                    onClick={() => navigateToProduct(item.slug)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    className={cn(
                      'flex items-center gap-3 px-2.5 sm:px-3 py-2 rounded-xl cursor-pointer transition-colors text-left',
                      selectedIndex === idx
                        ? 'bg-[#F5F5F4] text-[#111111]'
                        : 'hover:bg-[#F5F5F4]/60 text-[#111111]'
                    )}
                  >
                    {/* 44x44 Thumbnail */}
                    <div className="relative w-11 h-11 rounded-lg bg-[#F5F5F4] overflow-hidden flex-shrink-0 border border-[#E7E5E4]/60">
                      <ProductImage
                        product={{ name: item.name, image_url: item.imageUrl }}
                        fill
                        className="object-contain p-1 mix-blend-multiply"
                      />
                    </div>

                    {/* Details */}
                    <div className="flex flex-col flex-1 min-w-0">
                      <span className="text-sm font-semibold text-[#111111] line-clamp-1">
                        {item.name}
                      </span>
                      <div className="flex items-center gap-1.5 text-xs text-[#78716C] min-w-0">
                        {item.brand && (
                          <span className="font-semibold text-[#57534E] shrink-0">
                            {item.brand}
                          </span>
                        )}
                        {item.brand && item.category && <span>&middot;</span>}
                        {item.category && (
                          <span className="truncate">{item.category}</span>
                        )}
                      </div>
                    </div>

                    {/* Price + Store Count / Stock */}
                    <div className="flex flex-col items-end shrink-0 gap-0.5">
                      {item.minPrice && item.minPrice > 0 ? (
                        <span className="font-price text-xs sm:text-sm font-bold text-[#111111] tabular-nums whitespace-nowrap">
                          Rs. {item.minPrice.toLocaleString('en-PK')}
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-[#78716C]">Check price</span>
                      )}
                      {item.inStock ? (
                        item.storeCount > 1 ? (
                          <span className="px-1.5 py-0.5 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0]/60 text-[10px] font-semibold tabular-nums whitespace-nowrap">
                            {item.storeCount} Stores
                          </span>
                        ) : (
                          <span className="text-[10px] font-medium text-[#16A34A] whitespace-nowrap">
                            In Stock
                          </span>
                        )
                      ) : (
                        <span className="text-[10px] font-medium text-[#78716C] whitespace-nowrap">
                          Out of Stock
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}

              {/* Bottom bar: view all results for query */}
              <div
                onClick={() => navigateToSearch(query)}
                className="mt-1 pt-2.5 pb-1.5 px-3 border-t border-[#F5F5F4] flex items-center justify-between text-xs font-semibold text-[#111111] hover:underline cursor-pointer"
              >
                <span>View all search results for &ldquo;{query.trim()}&rdquo;</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Popular search tags — swipeable single row on mobile */}
      {showPopular && (
        <div className="mt-4 flex flex-nowrap sm:flex-wrap gap-1.5 sm:gap-2 items-center sm:justify-center overflow-x-auto no-scrollbar max-w-full pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
          <span className="text-xs text-[#78716C] font-medium shrink-0 mr-0.5">Popular:</span>
          {popularSearches.map((term) => (
            <button
              key={term}
              type="button"
              onClick={() => handlePopularClick(term)}
              className={cn(
                'text-xs px-3 py-1.5 rounded-full border border-[#E7E5E4] shrink-0 whitespace-nowrap',
                'bg-[#F5F5F4] text-[#57534E]',
                'hover:bg-[#111111] hover:text-white hover:border-[#111111]',
                'transition-colors duration-150 cursor-pointer font-medium'
              )}
              aria-label={`Search for ${term}`}
            >
              {term}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
