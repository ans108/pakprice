'use client';

import React from 'react';
import type { SearchSortOption } from '@/types';
import { cn } from '@/utils/cn';

interface SortSelectProps {
  value: SearchSortOption;
  onChange: (sort: SearchSortOption) => void;
  className?: string;
}

const SORT_OPTIONS: { value: SearchSortOption; label: string }[] = [
  { value: 'relevance', label: 'Relevance (Best Match)' },
  { value: 'price_asc', label: 'Price: Low to High' },
  { value: 'price_desc', label: 'Price: High to Low' },
  { value: 'stores_desc', label: 'Most Stores' },
  { value: 'discount_desc', label: 'Biggest Discount' },
  { value: 'newest', label: 'Recently Updated' },
  { value: 'name_asc', label: 'Name A–Z' },
  { value: 'name_desc', label: 'Name Z–A' },
];

/**
 * Pure-White Editorial Sort dropdown.
 */
export default function SortSelect({ value, onChange, className }: SortSelectProps) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <label
        htmlFor="sort-select"
        className="sr-only sm:not-sr-only text-xs font-medium text-[#78716C] whitespace-nowrap"
      >
        Sort by
      </label>
      <select
        id="sort-select"
        value={value}
        onChange={(e) => onChange(e.target.value as SearchSortOption)}
        className={cn(
          'h-11 lg:h-9 text-base sm:text-sm border border-[#E7E5E4] rounded-full px-3.5 sm:px-4 bg-white text-[#111111] font-medium w-full lg:w-auto min-w-0',
          'hover:border-[#D6D3D1] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10',
          'cursor-pointer transition-colors'
        )}
        aria-label="Sort products"
      >
        {SORT_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}
