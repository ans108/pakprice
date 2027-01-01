import React from 'react';
import { Skeleton } from './Skeleton';
import { ProductGridSkeleton } from './ProductGridSkeleton';

interface SearchPageSkeletonProps {
  count?: number;
}

/**
 * Zero-CLS skeleton mirroring `/search`:
 * - Header title + search pill bar + mobile filter/sort controls
 * - Desktop FilterSidebar rail (`lg:w-64`)
 * - Responsive product grid (12 cards by default)
 */
export function SearchPageSkeleton({ count = 12 }: SearchPageSkeletonProps) {
  return (
    <div
      className="container-section py-5 sm:py-8 lg:py-10"
      role="status"
      aria-busy="true"
      aria-label="Loading search results"
    >
      <span className="sr-only">Loading search results...</span>

      {/* Header & toolbar */}
      <div className="mb-4 sm:mb-6 pb-4 sm:pb-6 border-b border-[#F5F5F4] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 sm:gap-4">
        <div className="space-y-2 min-w-0">
          <Skeleton className="h-3 w-24 rounded" />
          <div className="flex items-baseline gap-3">
            <Skeleton className="h-7 sm:h-9 w-44 sm:w-56 rounded-lg" />
            <Skeleton className="h-4 w-20 rounded" />
          </div>
        </div>

        {/* Search pill */}
        <Skeleton className="h-12 sm:h-11 w-full lg:max-w-md lg:mx-4 rounded-full" />

        {/* Mobile filter button + sort select */}
        <div className="flex items-center gap-2.5 w-full lg:w-auto">
          <Skeleton className="h-11 w-24 rounded-full lg:hidden shrink-0" />
          <Skeleton className="h-11 sm:h-10 flex-1 lg:w-44 rounded-full" />
        </div>
      </div>

      {/* Main layout: Sidebar + Grid */}
      <div className="flex flex-col lg:flex-row gap-6 lg:gap-8">
        {/* Desktop filter sidebar */}
        <aside className="hidden lg:block w-64 shrink-0 space-y-5" aria-hidden="true">
          <div className="rounded-2xl border border-[#E7E5E4] bg-white p-5 space-y-5">
            <div className="flex items-center justify-between">
              <Skeleton className="h-4 w-16 rounded" />
              <Skeleton className="h-3.5 w-12 rounded" />
            </div>

            {Array.from({ length: 4 }).map((_, groupIdx) => (
              <div key={groupIdx} className="space-y-2.5 pt-4 border-t border-[#F5F5F4]">
                <Skeleton className="h-3.5 w-24 rounded" />
                {Array.from({ length: groupIdx === 0 ? 5 : 3 }).map((__, rowIdx) => (
                  <div key={rowIdx} className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <Skeleton className="w-4 h-4 rounded" />
                      <Skeleton className="h-3.5 w-24 rounded" />
                    </div>
                    <Skeleton className="h-3 w-7 rounded" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </aside>

        {/* Product results grid */}
        <div className="flex-1 min-w-0">
          <ProductGridSkeleton count={count} variant="search" />
        </div>
      </div>
    </div>
  );
}
