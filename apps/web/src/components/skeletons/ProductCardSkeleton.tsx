import React from 'react';
import { Skeleton } from './Skeleton';
import { cn } from '@/utils/cn';

interface ProductCardSkeletonProps {
  className?: string;
}

/**
 * Dimension-matched skeleton mirroring `ProductCard.tsx`:
 * - Rounded card border & padding
 * - Image stage `aspect-square sm:aspect-[4/3]`
 * - Brand + Store count pill row (`h-5 sm:h-6`)
 * - 2-line title (`min-h-[36px] sm:min-h-[42px]`)
 * - Hairline-divided price + savings row
 */
export function ProductCardSkeleton({ className }: ProductCardSkeletonProps) {
  return (
    <div
      className={cn(
        'flex flex-col rounded-xl sm:rounded-2xl border border-[#E7E5E4] bg-white p-2.5 sm:p-3.5 min-w-0',
        className
      )}
      aria-hidden="true"
    >
      {/* Image stage */}
      <Skeleton className="w-full aspect-square sm:aspect-[4/3] rounded-xl sm:rounded-2xl" />

      {/* Content */}
      <div className="flex flex-col flex-1 pt-2.5 sm:pt-3.5 min-w-0">
        {/* Row 1: Brand + Store Pill */}
        <div className="h-5 sm:h-6 flex items-center justify-between gap-1.5">
          <Skeleton className="h-3 w-14 sm:w-16 rounded" />
          <Skeleton className="h-4 sm:h-5 w-14 sm:w-16 rounded-full" />
        </div>

        {/* Row 2: 2-line title */}
        <div className="mt-1 sm:mt-1.5 space-y-1.5 min-h-[36px] sm:min-h-[42px]">
          <Skeleton className="h-3.5 sm:h-4 w-full rounded" />
          <Skeleton className="h-3.5 sm:h-4 w-3/4 rounded" />
        </div>

        {/* Row 3: Price + savings/config cue */}
        <div className="mt-auto pt-2 sm:pt-3 flex items-center justify-between gap-2 border-t border-[#F5F5F4]">
          <Skeleton className="h-5 sm:h-6 w-20 sm:w-24 rounded" />
          <Skeleton className="h-5 w-14 sm:w-20 rounded-full" />
        </div>
      </div>
    </div>
  );
}
