import React from 'react';
import { ProductCardSkeleton } from './ProductCardSkeleton';
import { cn } from '@/utils/cn';

interface ProductGridSkeletonProps {
  count?: number;
  variant?: 'search' | 'home';
  className?: string;
}

/**
 * Responsive grid of ProductCardSkeletons matching both `/search`
 * (`2 / 3 / 4` cols) and Homepage / Coupons live deals (`2 / 4` cols).
 */
export function ProductGridSkeleton({
  count = 8,
  variant = 'home',
  className,
}: ProductGridSkeletonProps) {
  return (
    <div
      className={cn(
        'grid gap-3 sm:gap-5',
        variant === 'search'
          ? 'grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4'
          : 'grid-cols-2 lg:grid-cols-4',
        className
      )}
      role="status"
      aria-busy="true"
      aria-label="Loading products"
    >
      <span className="sr-only">Loading products...</span>
      {Array.from({ length: count }).map((_, i) => (
        <ProductCardSkeleton key={i} />
      ))}
    </div>
  );
}
