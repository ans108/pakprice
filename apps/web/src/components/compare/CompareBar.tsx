'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { X, Scale } from 'lucide-react';
import { useCompare } from '@/contexts/CompareContext';
import { Button } from '@/components/ui/button';
import ProductImage from '@/components/products/ProductImage';

export function CompareBar() {
  const pathname = usePathname();
  const { compareList, removeFromCompare, clearCompare } = useCompare();
  const isVisible = compareList.length > 0 && pathname !== '/compare';

  useEffect(() => {
    if (!isVisible) return;
    const prev = document.body.style.paddingBottom;
    document.body.style.paddingBottom = '96px';
    return () => {
      document.body.style.paddingBottom = prev;
    };
  }, [isVisible]);

  if (!isVisible) return null;

  const compareUrl = `/compare?slugs=${compareList.map((p) => encodeURIComponent(p.slug)).join(',')}`;

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 bg-white/95 backdrop-blur-md border-t border-[#E7E5E4] shadow-[0_-8px_30px_-12px_rgba(17,17,17,0.12)] px-4 py-3 animate-in slide-in-from-bottom-10 fade-in duration-200">
      <div className="container mx-auto max-w-7xl flex flex-col sm:flex-row items-center gap-3 sm:justify-between">
        <div className="flex items-center gap-3 w-full sm:w-auto min-w-0">
          <div className="hidden sm:flex items-center gap-2 pr-4 border-r border-[#E7E5E4] shrink-0">
            <Scale className="w-4 h-4 text-[#111111]" />
            <span className="font-display font-bold text-sm text-[#111111]">Compare</span>
            <span className="text-xs text-[#78716C] font-price tabular-nums">({compareList.length}/3)</span>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1 sm:pb-0 no-scrollbar flex-1 sm:flex-initial">
            {compareList.map((product) => (
              <div
                key={product.slug}
                className="relative group flex items-center gap-2 bg-white border border-[#E7E5E4] rounded-xl px-2.5 py-1.5 min-w-[145px] sm:w-48 shrink-0"
              >
                <button
                  type="button"
                  onClick={() => removeFromCompare(product.slug)}
                  className="absolute -top-2 -right-2 bg-[#111111] text-white rounded-full p-1 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity z-10 shadow-sm cursor-pointer"
                  aria-label={`Remove ${product.name} from comparison`}
                >
                  <X className="w-3 h-3" />
                </button>
                <div className="w-8 h-8 relative rounded-lg bg-[#F5F5F4] overflow-hidden shrink-0">
                  <ProductImage
                    product={product}
                    fill
                    className="object-contain p-0.5 mix-blend-multiply"
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-[#111111] truncate">{product.name}</p>
                </div>
              </div>
            ))}

            {Array.from({ length: Math.max(0, 3 - compareList.length) }).map((_, i) => (
              <div
                key={`empty-${i}`}
                className="hidden md:flex items-center justify-center border border-dashed border-[#E7E5E4] rounded-xl bg-[#F5F5F4]/60 w-44 shrink-0 h-11"
              >
                <span className="text-xs text-[#78716C] font-medium">Add up to 3</span>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2.5 w-full sm:w-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-[#E7E5E4] shrink-0">
          <Button
            variant="ghost"
            size="sm"
            onClick={clearCompare}
            className="text-[#57534E] hover:text-[#111111] text-xs h-9 flex-1 sm:flex-initial rounded-full"
          >
            Clear
          </Button>
          <Button
            asChild
            className="flex-1 sm:flex-initial h-9 rounded-full px-5 bg-[#111111] text-white hover:bg-[#27272A] text-xs font-semibold"
            disabled={compareList.length < 1}
          >
            <Link href={compareUrl}>
              Compare ({compareList.length})
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
