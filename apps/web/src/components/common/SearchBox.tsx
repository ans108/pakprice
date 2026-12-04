'use client';

import React, { useState, useRef, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Search, Loader2, ArrowRight, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { productService } from '@/services/productService';
import { recordRecentQuery } from '@/lib/recentActivity';
import type { SearchSuggestion } from '@/types';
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
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);

  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const requestIdRef = useRef<number>(0);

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

  // Fetch suggestions when query changes (debounced by ~300ms, latest query wins)
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setSuggestions([]);
      setIsOpen(false);
      setIsLoading(false);
      return;
    }

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    const currentReqId = ++requestIdRef.current;

    debounceTimerRef.current = setTimeout(async () => {
      setIsLoading(true);
      try {
        const results = await productService.getSuggestions(trimmed);
        if (currentReqId === requestIdRef.current) {
          setSuggestions(results);
          setIsOpen(true);
          setSelectedIndex(-1);
        }
      } catch (err) {
        if (currentReqId === requestIdRef.current) {
          setSuggestions([]);
        }
      } finally {
        if (currentReqId === requestIdRef.current) {
          setIsLoading(false);
        }
      }
    }, 300);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [query]);

  const navigateToSearch = (term: string) => {
    const q = term.trim();
    if (!q) return;
    recordRecentQuery(q);
    setIsOpen(false);
    router.push(`/search?q=${encodeURIComponent(q)}`);
  };

  const navigateToProduct = (slug: string) => {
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
    setQuery('');
    setSuggestions([]);
    setIsOpen(false);
    inputRef.current?.focus();
  };

  const handlePopularClick = (term: string) => {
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
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => {
                if (suggestions.length > 0 || query.trim().length >= 2) setIsOpen(true);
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

        {/* Autocomplete Dropdown */}
        {isOpen && (
          <div
            id="search-suggestions-dropdown"
            className={cn(
              'absolute left-0 right-0 top-full mt-2 z-50 w-full',
              'rounded-2xl border border-[#E7E5E4] bg-white shadow-2xl',
              'animate-in fade-in-0 zoom-in-95 duration-150',
              'max-h-[55vh] overflow-y-auto overscroll-contain'
            )}
            style={{ zIndex: 9999 }}
            role="listbox"
          >
            <div className="p-2 flex flex-col gap-0.5">
              <div className="px-3 py-2 text-[11px] font-semibold text-[#78716C] uppercase tracking-wider flex items-center justify-between border-b border-[#F5F5F4] mb-1">
                <span>Suggested Products</span>
                <span>Direct Match</span>
              </div>

              {suggestions.length === 0 ? (
                <div className="px-4 py-4 text-center text-sm text-[#78716C]">
                  {isLoading ? 'Searching catalog...' : 'No matching products found.'}
                </div>
              ) : (
                suggestions.map((item, idx) => (
                  <div
                    key={item.id}
                    role="option"
                    aria-selected={selectedIndex === idx}
                    onClick={() => navigateToProduct(item.slug)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    className={cn(
                      'flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer transition-colors text-left',
                      selectedIndex === idx
                        ? 'bg-[#F5F5F4] text-[#111111]'
                        : 'hover:bg-[#F5F5F4]/60 text-[#111111]'
                    )}
                  >
                    {/* Thumbnail */}
                    <div className="relative w-10 h-10 rounded-lg bg-[#F5F5F4] overflow-hidden flex-shrink-0 border border-[#E7E5E4]/60">
                      <ProductImage
                        product={{ name: item.name, image_url: item.thumbnail }}
                        fill
                        className="object-contain p-1 mix-blend-multiply"
                      />
                    </div>

                    {/* Details */}
                    <div className="flex flex-col flex-1 min-w-0">
                      <span className="text-sm font-semibold text-[#111111] line-clamp-1">
                        {item.name}
                      </span>
                      <div className="flex items-center gap-1.5 text-xs text-[#78716C]">
                        {item.brand && (
                          <span className="font-semibold text-[#57534E]">
                            {item.brand.name}
                          </span>
                        )}
                        {item.brand && item.category && <span>&middot;</span>}
                        {item.category && (
                          <span className="line-clamp-1">{item.category.name}</span>
                        )}
                      </div>
                    </div>

                    {/* Arrow CTA */}
                    <ArrowRight
                      className={cn(
                        'w-4 h-4 text-[#78716C] flex-shrink-0 transition-transform',
                        selectedIndex === idx && 'text-[#111111] translate-x-0.5'
                      )}
                    />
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
