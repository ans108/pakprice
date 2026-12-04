'use client';

import React from 'react';
import { Scale } from 'lucide-react';
import { useCompare, CompareItem } from '@/contexts/CompareContext';
import { cn } from '@/utils/cn';

interface CompareButtonProps {
  product: CompareItem;
  className?: string;
  variant?: 'icon' | 'labeled' | 'checkbox';
}

export function CompareButton({ product, className, variant = 'icon' }: CompareButtonProps) {
  const { toggleCompare, isComparing } = useCompare();
  const active = isComparing(product.slug);

  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    toggleCompare(product);
  };

  if (variant === 'checkbox') {
    return (
      <label 
        className={cn(
          "flex items-center gap-2 cursor-pointer text-sm select-none group",
          className
        )}
        onClick={handleClick}
      >
        <div className={cn(
          "w-4 h-4 rounded border flex items-center justify-center transition-colors",
          active 
            ? "bg-[#111111] border-[#111111] text-white" 
            : "border-[#E7E5E4] bg-white group-hover:border-[#111111]"
        )}>
          {active && <Scale className="w-2.5 h-2.5" />}
        </div>
        <span className="text-[#57534E] group-hover:text-[#111111] transition-colors">
          Compare
        </span>
      </label>
    );
  }

  if (variant === 'labeled') {
    return (
      <button
        onClick={handleClick}
        className={cn(
          'flex items-center gap-2 px-3.5 py-2 rounded-full text-sm font-medium border transition-colors',
          active
            ? 'bg-[#111111] border-[#111111] text-white'
            : 'bg-white border-[#E7E5E4] text-[#111111] hover:bg-[#F5F5F4]',
          className
        )}
        aria-label={active ? "Remove from compare" : "Add to compare"}
      >
        <Scale className="w-4 h-4" />
        <span>{active ? 'Comparing' : 'Compare'}</span>
      </button>
    );
  }

  // Icon only (default)
  return (
    <button
      onClick={handleClick}
      className={cn(
        'p-2 rounded-full transition-all duration-200',
        active
          ? 'bg-[#111111] text-white shadow-sm'
          : 'bg-white/95 text-[#57534E] hover:text-[#111111] hover:bg-white shadow-sm border border-[#E7E5E4]',
        className
      )}
      aria-label={active ? "Remove from compare" : "Add to compare"}
      title={active ? "Remove from compare" : "Add to compare"}
    >
      <Scale className="w-4 h-4" />
    </button>
  );
}
