'use client';

import React, { useRef } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, ArrowUpRight } from 'lucide-react';
import type { ProductWithRelations } from '@/types';
import ProductImage from '@/components/products/ProductImage';

interface CrossStoreCarouselProps {
  deals: ProductWithRelations[];
}

export default function CrossStoreCarousel({ deals }: CrossStoreCarouselProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  if (!deals || deals.length === 0) return null;

  const scrollBy = (direction: 'left' | 'right') => {
    if (!scrollRef.current) return;
    const distance = direction === 'left' ? -320 : 320;
    scrollRef.current.scrollBy({ left: distance, behavior: 'smooth' });
  };

  return (
    <section className="py-12 lg:py-16 border-t border-[#E7E5E4] bg-white" aria-label="Cross-store verified comparison carousel">
      <div className="container-section">
        <div className="flex items-end justify-between gap-4 mb-7">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#16A34A] mb-1.5">
              Canonical Side-by-Side
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight">
              Cross-Store Verified Prices
            </h2>
            <p className="text-sm text-[#57534E] mt-1">
              Identical product models linked across multiple retailers so you spot real price gaps immediately.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => scrollBy('left')}
              aria-label="Scroll carousel left"
              className="w-10 h-10 rounded-full border border-[#E7E5E4] bg-white text-[#111111] hover:bg-[#111111] hover:text-white hover:border-[#111111] flex items-center justify-center transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollBy('right')}
              aria-label="Scroll carousel right"
              className="w-10 h-10 rounded-full border border-[#E7E5E4] bg-white text-[#111111] hover:bg-[#111111] hover:text-white hover:border-[#111111] flex items-center justify-center transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div
          ref={scrollRef}
          className="flex gap-4 overflow-x-auto scroll-smooth snap-x snap-mandatory no-scrollbar pb-2"
        >
          {deals.map((product) => {
            const storeCount = product.store_count ?? 2;
            const low = product.lowest_price ?? 0;
            const high = product.highest_price ?? low;
            const savings = high > low ? high - low : 0;

            return (
              <Link
                key={product.id}
                href={`/products/${product.slug}`}
                className="group w-[268px] sm:w-[290px] shrink-0 snap-start rounded-2xl border border-[#E7E5E4] bg-white p-3.5 hover:border-[#D6D3D1] hover:shadow-[0_12px_32px_-12px_rgba(17,17,17,0.12)] transition-all flex flex-col"
              >
                <div className="relative aspect-[4/3] w-full rounded-xl bg-[#F5F5F4] overflow-hidden p-3">
                  <ProductImage
                    product={product}
                    variant={null}
                    fill
                    className="object-contain p-3 mix-blend-multiply group-hover:scale-[1.03] transition-transform duration-300"
                  />
                  <span className="absolute top-2.5 left-2.5 inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white/95 border border-[#E7E5E4] text-[#16A34A] tabular-nums">
                    {storeCount} Stores
                  </span>
                </div>

                <div className="pt-3.5 flex flex-col flex-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#78716C] truncate">
                    {product.brand?.name || product.category?.name || 'Verified'}
                  </span>
                  <h3 className="mt-1 font-sans font-semibold text-[15px] leading-snug text-[#111111] line-clamp-2 min-h-[42px]">
                    {product.name}
                  </h3>

                  <div className="mt-auto pt-3 border-t border-[#F5F5F4] flex items-baseline justify-between gap-2">
                    <div>
                      <span className="block text-[11px] text-[#78716C]">Best Price</span>
                      <span className="font-price font-bold text-lg text-[#111111] tabular-nums">
                        {low > 0 ? `Rs. ${low.toLocaleString('en-PK')}` : 'View offers'}
                      </span>
                    </div>

                    {savings > 0 ? (
                      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#F0FDF4] text-[#16A34A] tabular-nums whitespace-nowrap">
                        Save Rs. {savings.toLocaleString('en-PK')}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#57534E] group-hover:text-[#111111]">
                        Compare <ArrowUpRight className="w-3.5 h-3.5" />
                      </span>
                    )}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}
