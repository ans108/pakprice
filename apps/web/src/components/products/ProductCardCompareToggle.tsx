'use client';

import React from 'react';
import { Check, Plus } from 'lucide-react';
import { useCompare, MAX_COMPARE_ITEMS } from '@/contexts/CompareContext';
import type { ProductWithRelations } from '@/types';
import { cn } from '@/utils/cn';

interface ProductCardCompareToggleProps {
  product: Pick<ProductWithRelations, 'id' | 'slug' | 'name' | 'image_url' | 'brand'>;
}

export function ProductCardCompareToggle({ product }: ProductCardCompareToggleProps) {
  const { toggleCompare, isComparing, compareList } = useCompare();
  const active = isComparing(product.slug);
  const full = !active && compareList.length >= MAX_COMPARE_ITEMS;

  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (full) return;
    toggleCompare({
      id: product.id,
      slug: product.slug,
      name: product.name,
      image_url: product.image_url,
      brand: product.brand,
    });
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={full}
      title={
        active
          ? 'Remove from compare'
          : full
            ? `Maximum ${MAX_COMPARE_ITEMS} products in compare`
            : 'Add to compare'
      }
      aria-label={active ? `Remove ${product.name} from compare` : `Compare ${product.name}`}
      aria-pressed={active}
      className={cn(
        'inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-semibold transition-all cursor-pointer border',
        active
          ? 'bg-[#111111] text-white border-[#111111]'
          : full
            ? 'bg-white/75 text-[#A8A29E] border-[#E7E5E4] cursor-not-allowed'
            : 'bg-white/90 text-[#57534E] border-[#E7E5E4]/80 hover:border-[#111111] hover:text-[#111111] shadow-sm'
      )}
    >
      {active ? <Check className="w-2.5 h-2.5" /> : <Plus className="w-2.5 h-2.5" />}
      <span className="hidden sm:inline">{active ? 'Added' : 'Compare'}</span>
    </button>
  );
}
