import React from 'react';
import { Skeleton } from './Skeleton';

/**
 * Zero-CLS skeleton mirroring `/products/[slug]`:
 * - Breadcrumb row
 * - Balanced 5/7 grid: gallery + thumbnail strip + Key Specifications card on left;
 *   brand/category, title, utility pills, Best Verified Price block, description,
 *   variant pills, and Store Offer comparison rows on right
 * - Bottom full-width Price Intelligence chart card
 */
export function ProductDetailSkeleton() {
  return (
    <div
      className="container-section py-5 sm:py-8 lg:py-12"
      role="status"
      aria-busy="true"
      aria-label="Loading product details"
    >
      <span className="sr-only">Loading product details...</span>

      {/* Breadcrumb */}
      <div className="flex items-center gap-2 mb-4 sm:mb-7">
        <Skeleton className="h-3 w-10 rounded" />
        <Skeleton className="h-3 w-2.5 rounded" />
        <Skeleton className="h-3 w-14 rounded" />
        <Skeleton className="h-3 w-2.5 rounded" />
        <Skeleton className="h-3 w-20 rounded" />
        <Skeleton className="h-3 w-2.5 rounded" />
        <Skeleton className="h-3 w-40 rounded" />
      </div>

      <div className="flex flex-col gap-6 sm:gap-10">
        {/* Top Zone: Balanced 5/7 Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-start">
          {/* Left Column (Col 5): Gallery + Key Specifications */}
          <div className="lg:col-span-5 flex flex-col gap-4 sm:gap-6 min-w-0">
            <div className="rounded-2xl border border-[#E7E5E4] bg-white p-3 sm:p-4">
              <Skeleton className="w-full aspect-[4/3] sm:aspect-square max-h-[300px] sm:max-h-none rounded-xl" />
              <div className="flex items-center gap-2.5 pt-3 px-0.5">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="w-14 h-14 rounded-xl shrink-0" />
                ))}
              </div>
            </div>

            {/* Key Specifications Card */}
            <div className="rounded-2xl border border-[#E7E5E4] bg-white p-4 sm:p-6">
              <div className="flex items-center justify-between mb-4">
                <Skeleton className="h-5 w-36 rounded" />
                <Skeleton className="h-3.5 w-16 rounded" />
              </div>
              <div className="divide-y divide-[#F1F5F9]">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="py-2.5 flex items-center justify-between gap-4">
                    <Skeleton className="h-3.5 w-20 rounded" />
                    <Skeleton className="h-3.5 w-28 rounded" />
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right Column (Col 7): Brand, Title, Best Price, Variants, Store Offers */}
          <div className="lg:col-span-7 flex flex-col gap-5 sm:gap-6 min-w-0">
            {/* Brand & Title */}
            <div className="space-y-3 sm:space-y-3.5">
              <div className="flex items-center gap-2">
                <Skeleton className="h-3.5 w-16 rounded" />
                <Skeleton className="h-3.5 w-24 rounded" />
              </div>
              <div className="space-y-2">
                <Skeleton className="h-7 sm:h-9 w-11/12 rounded-lg" />
                <Skeleton className="h-7 sm:h-9 w-2/3 rounded-lg" />
              </div>
              {/* Utility pills */}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Skeleton className="h-10 sm:h-9 w-24 rounded-full" />
                <Skeleton className="h-10 sm:h-9 w-28 rounded-full" />
                <Skeleton className="h-10 sm:h-9 w-20 rounded-full" />
                <Skeleton className="w-10 h-10 sm:w-9 sm:h-9 rounded-full" />
              </div>
            </div>

            {/* Best Verified Price Banner */}
            <div className="rounded-2xl border border-[#E7E5E4] bg-white px-4 py-4 sm:px-6 sm:py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-2">
                <Skeleton className="h-3 w-32 rounded" />
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <Skeleton className="h-8 sm:h-9 w-36 rounded-lg" />
                  <Skeleton className="h-4 w-44 rounded" />
                </div>
              </div>
              <Skeleton className="h-7 w-36 rounded-full shrink-0" />
            </div>

            {/* Description lines */}
            <div className="space-y-2">
              <Skeleton className="h-3.5 w-full rounded" />
              <Skeleton className="h-3.5 w-5/6 rounded" />
            </div>

            {/* Variant pills */}
            <div className="space-y-3">
              <Skeleton className="h-4 w-44 rounded" />
              <div className="flex flex-wrap gap-2">
                <Skeleton className="h-10 w-24 rounded-full" />
                <Skeleton className="h-10 w-28 rounded-full" />
                <Skeleton className="h-10 w-24 rounded-full" />
              </div>
            </div>

            {/* Compare Store Offers Matrix */}
            <div className="rounded-2xl border border-[#E7E5E4] bg-white overflow-hidden">
              <div className="px-4 sm:px-6 py-4 border-b border-[#F1F5F9] flex items-center justify-between">
                <Skeleton className="h-5 w-44 rounded" />
                <Skeleton className="h-4 w-24 rounded-full" />
              </div>
              <div className="divide-y divide-[#F1F5F9]">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div
                    key={i}
                    className="px-4 sm:px-6 py-4 flex items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Skeleton className="w-10 h-10 rounded-xl shrink-0" />
                      <div className="space-y-1.5">
                        <Skeleton className="h-4 w-24 rounded" />
                        <Skeleton className="h-3 w-32 rounded" />
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <Skeleton className="h-6 w-24 rounded" />
                      <Skeleton className="h-9 w-24 rounded-full hidden sm:block" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Zone: Price Intelligence Chart Card */}
        <div className="rounded-2xl border border-[#E7E5E4] bg-white p-5 sm:p-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 space-y-4">
              <div className="flex items-center justify-between">
                <Skeleton className="h-5 w-36 rounded" />
                <Skeleton className="h-5 w-24 rounded-full" />
              </div>
              <Skeleton className="h-44 w-full rounded-xl" />
            </div>
            <div className="lg:col-span-5 space-y-3">
              <Skeleton className="h-5 w-32 rounded" />
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="flex items-center justify-between py-2.5 border-b border-[#F1F5F9] last:border-b-0">
                  <Skeleton className="h-4 w-24 rounded" />
                  <Skeleton className="h-4 w-20 rounded" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
