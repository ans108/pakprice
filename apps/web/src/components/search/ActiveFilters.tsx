'use client';

import React from 'react';
import { X } from 'lucide-react';
import { cn } from '@/utils/cn';

interface ActiveFilter {
  label: string;
  onRemove: () => void;
}

interface ActiveFiltersProps {
  filters: ActiveFilter[];
  className?: string;
}

/**
 * ActiveFilters — row of dismissible filter chips.
 * Renders nothing if no filters are active.
 */
export default function ActiveFilters({ filters, className }: ActiveFiltersProps) {
  if (filters.length === 0) return null;

  return (
    <div
      className={cn(
        'flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:pb-0 sm:flex-wrap',
        className
      )}
      role="group"
      aria-label="Active filters"
    >
      <span className="text-xs text-[#78716C] font-medium shrink-0">Active:</span>
      {filters.map((filter) => (
        <button
          key={filter.label}
          type="button"
          onClick={filter.onRemove}
          className={cn(
            'inline-flex items-center gap-1.5 px-3 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 rounded-full text-xs font-medium shrink-0 whitespace-nowrap',
            'bg-[#F5F5F4] text-[#111111] border border-[#E7E5E4]',
            'hover:bg-[#111111] hover:text-white hover:border-[#111111] transition-colors'
          )}
          aria-label={`Remove ${filter.label} filter`}
        >
          {filter.label}
          <X className="w-3 h-3" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
