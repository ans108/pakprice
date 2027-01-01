import React from 'react';
import { Skeleton } from './Skeleton';

/**
 * Compact row-list skeleton for `/account` inner tabs (Favorites, Price Alerts, Search History).
 */
export function AccountListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div
      className="bg-white border border-[#E7E5E4] rounded-2xl overflow-hidden"
      role="status"
      aria-busy="true"
      aria-label="Loading list"
    >
      <span className="sr-only">Loading...</span>
      <div className="px-6 py-4 border-b border-[#F5F5F4] flex items-center justify-between gap-3">
        <div className="space-y-1.5">
          <Skeleton className="h-4 w-32 rounded" />
          <Skeleton className="h-3 w-52 rounded" />
        </div>
        <Skeleton className="h-4 w-14 rounded" />
      </div>
      <div className="divide-y divide-[#F5F5F4]">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="px-6 py-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0 flex-1">
              <Skeleton className="w-12 h-12 rounded-xl shrink-0" />
              <div className="space-y-2 flex-1 min-w-0">
                <Skeleton className="h-4 w-3/4 max-w-xs rounded" />
                <Skeleton className="h-3 w-1/2 max-w-[180px] rounded" />
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Skeleton className="h-6 w-20 rounded-full" />
              <Skeleton className="w-8 h-8 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Zero-CLS skeleton mirroring `/account` dashboard (`AccountDashboardContent`):
 * - Identity header card (56px avatar circle + name/email + Sign Out button)
 * - 2-column sidebar tabs + overview 3-stat strip + stacked editorial cards
 */
export function AccountPageSkeleton() {
  return (
    <div
      className="min-h-[calc(100svh-64px)] bg-[#FAFAF9]"
      role="status"
      aria-busy="true"
      aria-label="Loading account dashboard"
    >
      <span className="sr-only">Loading account...</span>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
        {/* Identity Header */}
        <div className="bg-white border border-[#E7E5E4] rounded-2xl p-6 sm:p-7 mb-8 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div className="flex items-center gap-4 min-w-0">
            <Skeleton className="w-14 h-14 rounded-full shrink-0" />
            <div className="space-y-2 min-w-0">
              <div className="flex items-center gap-2">
                <Skeleton className="h-6 w-40 rounded-lg" />
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
              <Skeleton className="h-3.5 w-48 rounded" />
              <Skeleton className="h-3 w-32 rounded" />
            </div>
          </div>
          <Skeleton className="h-10 w-28 rounded-xl shrink-0" />
        </div>

        {/* 2-Column Layout */}
        <div className="grid grid-cols-1 md:grid-cols-[230px_1fr] gap-6 md:gap-8 items-start">
          {/* Sidebar tabs */}
          <div className="flex md:flex-col gap-1.5 overflow-hidden">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton
                key={i}
                className="h-10 w-28 md:w-full rounded-full md:rounded-xl shrink-0"
              />
            ))}
          </div>

          {/* Main column */}
          <div className="space-y-6 min-w-0">
            {/* Quick Overview 3-stat strip */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {Array.from({ length: 3 }).map((_, i) => (
                <div
                  key={i}
                  className="bg-white border border-[#E7E5E4] rounded-2xl p-5 space-y-2"
                >
                  <Skeleton className="h-3.5 w-24 rounded" />
                  <Skeleton className="h-7 w-12 rounded-lg" />
                </div>
              ))}
            </div>

            {/* Account Information card */}
            <div className="bg-white border border-[#E7E5E4] rounded-2xl overflow-hidden">
              <div className="px-6 py-4 border-b border-[#F5F5F4]">
                <Skeleton className="h-5 w-40 rounded" />
              </div>
              <div className="divide-y divide-[#F5F5F4]">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div
                    key={i}
                    className="px-6 py-4 flex items-center justify-between gap-4"
                  >
                    <div className="space-y-1.5">
                      <Skeleton className="h-3 w-24 rounded" />
                      <Skeleton className="h-4 w-44 rounded" />
                    </div>
                    <Skeleton className="h-8 w-16 rounded-lg shrink-0" />
                  </div>
                ))}
              </div>
            </div>

            {/* Security card */}
            <div className="bg-white border border-[#E7E5E4] rounded-2xl px-6 py-5 flex items-center justify-between gap-4">
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-24 rounded" />
                <Skeleton className="h-3.5 w-32 rounded" />
              </div>
              <Skeleton className="h-9 w-32 rounded-xl shrink-0" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
