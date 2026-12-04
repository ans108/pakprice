'use client';

import React, { useRef, useState, useEffect } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ProductWithRelations } from '@/types';
import { productService } from '@/services/productService';
import ProductImage from '@/components/products/ProductImage';

interface CrossStoreCarouselProps {
  deals: ProductWithRelations[];
}

export default function CrossStoreCarousel({ deals }: CrossStoreCarouselProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [liveDeals, setLiveDeals] = useState<ProductWithRelations[]>(deals);

  useEffect(() => {
    if (deals && deals.length > 0) {
      setLiveDeals(deals);
      return;
    }
    let cancelled = false;
    productService
      .getProducts({ minStores: 2, sort: 'store_count_desc', limit: 8 })
      .then((res) => {
        if (!cancelled && Array.isArray(res?.data) && res.data.length > 0) {
          setLiveDeals(res.data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [deals]);

  if (!liveDeals || liveDeals.length === 0) return null;

  const scrollBy = (direction: 'left' | 'right') => {
    if (!scrollRef.current) return;
    const distance = direction === 'left' ? -320 : 320;
    scrollRef.current.scrollBy({ left: distance, behavior: 'smooth' });
  };

  return (
    <section
      className="py-14 lg:py-16 border-t border-[#E7E5E4] bg-white"
      aria-label="Cross-store verified price comparison showcase"
    >
      <div className="container-section">
        {/* Centered Editorial Header */}
        <div className="relative text-center max-w-2xl mx-auto mb-9">
          <span className="inline-flex items-center px-3.5 py-1 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/20 text-[11px] font-semibold uppercase tracking-wider mb-3">
            Cross-Store Verified
          </span>
          <h2 className="font-display text-3xl sm:text-4xl font-extrabold text-[#111111] tracking-tight">
            One Product.{' '}
            <span className="text-[#16A34A]">Every Store Price.</span>
          </h2>
          <p className="text-sm sm:text-base text-[#57534E] mt-2">
            Compare live verified prices across Pakistan&apos;s top 5 stores and click directly to buy.
          </p>
        </div>

        {/* Arrow controls bar */}
        <div className="flex items-center justify-between mb-4">
          <span className="text-xs font-medium text-[#78716C] font-price tabular-nums">
            Showing {liveDeals.length} multi-store comparisons
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => scrollBy('left')}
              aria-label="Scroll products left"
              className="w-9 h-9 rounded-full border border-[#E7E5E4] bg-white text-[#111111] hover:bg-[#111111] hover:text-white hover:border-[#111111] flex items-center justify-center transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scrollBy('right')}
              aria-label="Scroll products right"
              className="w-9 h-9 rounded-full border border-[#E7E5E4] bg-white text-[#111111] hover:bg-[#111111] hover:text-white hover:border-[#111111] flex items-center justify-center transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Horizontal Carousel Row (No Raw Browser Scrollbar) */}
        <div
          ref={scrollRef}
          className="flex gap-4 overflow-x-auto scroll-smooth snap-x snap-mandatory no-scrollbar pb-2"
        >
          {liveDeals.map((product) => {
            const storeCount = product.store_count ?? 2;
            const low = product.lowest_price ?? 0;
            const high = product.highest_price ?? low;
            const savings = high > low ? high - low : 0;

            return (
              <Link
                key={product.id}
                href={`/products/${product.slug}`}
                className="group w-[275px] sm:w-[295px] shrink-0 snap-start rounded-2xl border border-[#E7E5E4] bg-white p-4 hover:border-[#D6D3D1] hover:shadow-[0_12px_32px_-12px_rgba(17,17,17,0.12)] transition-all flex flex-col"
              >
                {/* Studio Tile + Store Count Pill */}
                <div className="relative aspect-[4/3] w-full rounded-xl bg-[#F5F5F4] overflow-hidden p-3">
                  <ProductImage
                    product={product}
                    variant={null}
                    fill
                    className="object-contain p-3 mix-blend-multiply group-hover:scale-[1.03] transition-transform duration-300"
                  />
                  <span className="absolute top-2.5 left-2.5 inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-white border border-[#E7E5E4] text-[#16A34A] tabular-nums">
                    {storeCount} Stores
                  </span>
                </div>

                {/* Title */}
                <div className="pt-3.5 flex flex-col flex-1">
                  <h3
                    className="font-sans font-semibold text-[15px] leading-snug text-[#111111] line-clamp-2 min-h-[42px]"
                    title={product.name}
                  >
                    {product.name}
                  </h3>

                  {/* FROM + UP TO Price Row */}
                  <div className="mt-3 pt-3 border-t border-[#F5F5F4] space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <div>
                        <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">
                          From
                        </span>
                        <span className="font-price font-extrabold text-lg text-[#111111] tabular-nums whitespace-nowrap">
                          {low > 0 ? `Rs. ${low.toLocaleString('en-PK')}` : 'View prices'}
                        </span>
                      </div>

                      {high > low && (
                        <div className="text-right">
                          <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">
                            Up to
                          </span>
                          <span className="font-price text-xs font-medium text-[#78716C] line-through tabular-nums whitespace-nowrap">
                            Rs. {high.toLocaleString('en-PK')}
                          </span>
                        </div>
                      )}
                    </div>

                    {savings > 0 && (
                      <div>
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/15 tabular-nums">
                          Save up to Rs. {savings.toLocaleString('en-PK')}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* View Store Prices CTA */}
                  <div className="mt-auto pt-3 flex items-center justify-between text-xs font-semibold text-[#111111] group-hover:text-[#16A34A] transition-colors">
                    <span>View Store Prices</span>
                    <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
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
