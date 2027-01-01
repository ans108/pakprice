import React from 'react';
import { Skeleton } from './Skeleton';
import { ProductGridSkeleton } from './ProductGridSkeleton';

interface DirectoryGridSkeletonProps {
  variant: 'stores' | 'coupons' | 'bank-offers';
}

/** Inline card grid skeleton for verified promo codes on `/coupons` */
export function PromoCardGridSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div
      className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5"
      role="status"
      aria-busy="true"
      aria-label="Loading promo codes"
    >
      <span className="sr-only">Loading promo codes...</span>
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-2xl border border-[#E7E5E4] bg-white p-5 flex flex-col justify-between gap-4"
        >
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Skeleton className="w-10 h-10 rounded-xl shrink-0" />
                <div className="space-y-1.5">
                  <Skeleton className="h-3.5 w-20 rounded" />
                  <Skeleton className="h-4 w-16 rounded-full" />
                </div>
              </div>
              <Skeleton className="h-5 w-16 rounded" />
            </div>
            <Skeleton className="h-4 w-full rounded" />
            <Skeleton className="h-3 w-2/3 rounded" />
          </div>
          <div className="pt-3.5 border-t border-[#F5F5F4] flex items-center gap-2">
            <Skeleton className="h-9 flex-1 rounded-full" />
            <Skeleton className="h-9 w-24 rounded-full shrink-0" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Inline card grid skeleton for verified bank offers on `/bank-offers` */
export function BankOfferCardGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div
      className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6"
      role="status"
      aria-busy="true"
      aria-label="Loading bank offers"
    >
      <span className="sr-only">Loading bank offers...</span>
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-2xl border border-[#E7E5E4] bg-white p-6 flex flex-col justify-between gap-4"
        >
          <div className="space-y-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Skeleton className="w-10 h-10 rounded-xl shrink-0" />
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-28 rounded" />
                  <Skeleton className="h-3.5 w-20 rounded-full" />
                </div>
              </div>
              <Skeleton className="h-5 w-16 rounded" />
            </div>
            <Skeleton className="h-4 w-full rounded" />
            <Skeleton className="h-4 w-4/5 rounded" />
            <Skeleton className="h-3 w-24 rounded" />
          </div>
          <div className="pt-4 border-t border-[#F5F5F4] flex items-center justify-between gap-2">
            <Skeleton className="h-4 w-20 rounded-full" />
            <Skeleton className="h-8 w-28 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Route-level skeleton matching `/stores`, `/coupons`, and `/bank-offers`.
 */
export function DirectoryGridSkeleton({ variant }: DirectoryGridSkeletonProps) {
  if (variant === 'stores') {
    return (
      <div
        className="container-section py-8 sm:py-12 lg:py-16"
        role="status"
        aria-busy="true"
        aria-label="Loading stores"
      >
        <span className="sr-only">Loading stores...</span>
        <div className="max-w-2xl mb-8 sm:mb-12 space-y-3">
          <Skeleton className="h-7 w-36 rounded-full" />
          <Skeleton className="h-9 sm:h-12 w-72 sm:w-96 rounded-xl" />
          <Skeleton className="h-4 w-full max-w-xl rounded" />
          <Skeleton className="h-4 w-3/4 max-w-md rounded" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="rounded-2xl border border-[#E7E5E4] bg-white p-5 sm:p-6 flex flex-col justify-between gap-5"
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <Skeleton className="w-12 h-12 rounded-xl shrink-0" />
                    <div className="space-y-2">
                      <Skeleton className="h-5 w-24 rounded" />
                      <Skeleton className="h-3 w-36 rounded" />
                    </div>
                  </div>
                  <Skeleton className="h-6 w-16 rounded-full" />
                </div>
                <div className="space-y-2">
                  <Skeleton className="h-3.5 w-full rounded" />
                  <Skeleton className="h-3.5 w-5/6 rounded" />
                </div>
                <Skeleton className="h-3 w-44 rounded" />
              </div>
              <div className="pt-4 border-t border-[#F5F5F4] flex items-center justify-between gap-3">
                <Skeleton className="h-11 sm:h-9 w-32 rounded-full" />
                <Skeleton className="h-5 w-20 rounded" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div
      className={
        variant === 'coupons'
          ? 'container-section py-8 sm:py-10 lg:py-14'
          : 'container-section py-10 lg:py-14'
      }
      role="status"
      aria-busy="true"
      aria-label={variant === 'coupons' ? 'Loading coupons and deals' : 'Loading bank offers'}
    >
      <span className="sr-only">
        {variant === 'coupons' ? 'Loading coupons and deals...' : 'Loading bank offers...'}
      </span>

      {/* Header */}
      <div className="mb-6 sm:mb-8 max-w-2xl space-y-3">
        <Skeleton className="h-6 w-48 rounded-full" />
        <Skeleton className="h-8 sm:h-10 w-64 sm:w-80 rounded-xl" />
        <Skeleton className="h-4 w-full max-w-lg rounded" />
      </div>

      {/* Filter pills */}
      <div className="flex items-center gap-2 overflow-hidden pb-3 sm:pb-4 mb-6 sm:mb-8">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-24 rounded-full shrink-0" />
        ))}
      </div>

      {variant === 'coupons' ? (
        <div className="space-y-12">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <Skeleton className="h-7 w-56 rounded-lg" />
              <Skeleton className="h-4 w-16 rounded" />
            </div>
            <PromoCardGridSkeleton count={3} />
          </div>
          <div className="space-y-6">
            <div className="space-y-2">
              <Skeleton className="h-3.5 w-40 rounded" />
              <Skeleton className="h-7 w-72 rounded-lg" />
            </div>
            <ProductGridSkeleton count={8} variant="home" />
          </div>
        </div>
      ) : (
        <BankOfferCardGridSkeleton count={6} />
      )}
    </div>
  );
}
