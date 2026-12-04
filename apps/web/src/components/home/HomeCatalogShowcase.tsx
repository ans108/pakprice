'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import type { Category, ProductWithRelations } from '@/types';
import { productService } from '@/services/productService';
import ProductCard from '@/components/products/ProductCard';
import { ProductCardSkeleton } from '@/components/ui/skeleton';
import { cn } from '@/utils/cn';

interface CategoryTab {
  id: string;
  label: string;
  slugs: string[];
  fallbackQuery?: string;
}

const CATEGORY_TABS: CategoryTab[] = [
  { id: 'all', label: 'All', slugs: [] },
  { id: 'mobiles', label: 'Mobiles', slugs: ['mobiles', 'smartphones'], fallbackQuery: 'Samsung Galaxy' },
  { id: 'acs', label: 'Air Conditioners', slugs: ['air-conditioners', 'inverter-ac', 'cooling-heating'], fallbackQuery: 'Inverter AC' },
  { id: 'tvs', label: 'LED TVs', slugs: ['led-tvs', 'tvs', 'televisions', 'smart-tvs'], fallbackQuery: 'QLED TV' },
  { id: 'laptops', label: 'Laptops', slugs: ['laptops'], fallbackQuery: 'Laptop' },
  { id: 'smartwatches', label: 'Smartwatches', slugs: ['smart-watches', 'smartwatches'], fallbackQuery: 'Smart Watch' },
  { id: 'perfumes', label: 'Perfumes', slugs: ['perfumes', 'fragrances'], fallbackQuery: 'Perfume' },
  { id: 'appliances', label: 'Appliances', slugs: ['home-appliances', 'appliances'], fallbackQuery: 'Microwave' },
];

interface HomeCatalogShowcaseProps {
  initialDeals: ProductWithRelations[];
  categories: Category[];
}

export default function HomeCatalogShowcase({
  initialDeals,
  categories,
}: HomeCatalogShowcaseProps) {
  const [activeTabId, setActiveTabId] = useState<string>('all');
  const [products, setProducts] = useState<ProductWithRelations[]>(initialDeals);
  const [loading, setLoading] = useState<boolean>(false);

  const activeTab = CATEGORY_TABS.find((t) => t.id === activeTabId) ?? CATEGORY_TABS[0];

  const matchedCategory = categories.find((c) =>
    activeTab.slugs.includes(c.slug.toLowerCase())
  );

  useEffect(() => {
    if (activeTab.id === 'all' && initialDeals.length > 0) {
      setProducts(initialDeals);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    async function loadTabProducts() {
      setLoading(true);
      try {
        if (activeTab.id === 'all') {
          const res = await productService.getProducts({
            minStores: 2,
            sort: 'store_count_desc',
            limit: 8,
          });
          if (!cancelled) {
            setProducts(res.data);
          }
          return;
        }
        if (matchedCategory) {
          const res = await productService.getProducts({
            category: matchedCategory.slug,
            minStores: 2,
            sort: 'store_count_desc',
            limit: 8,
          });
          if (!cancelled && res.data.length >= 4) {
            setProducts(res.data);
            setLoading(false);
            return;
          }
          const broader = await productService.getProducts({
            category: matchedCategory.slug,
            sort: 'store_count_desc',
            limit: 8,
          });
          if (!cancelled) {
            setProducts(broader.data);
            setLoading(false);
            return;
          }
        } else if (activeTab.fallbackQuery) {
          const res = await productService.search(
            { q: activeTab.fallbackQuery, sort: 'store_count_desc', limit: 8 },
            controller.signal
          );
          if (!cancelled) {
            setProducts(res.data);
          }
        }
      } catch {
        if (!cancelled) {
          setProducts(initialDeals.slice(0, 8));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadTabProducts();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeTab, matchedCategory, initialDeals]);

  const viewAllHref =
    activeTab.id === 'all'
      ? '/search?minStores=2&sort=store_count_desc'
      : matchedCategory
        ? `/search?category=${encodeURIComponent(matchedCategory.slug)}&sort=store_count_desc`
        : `/search?q=${encodeURIComponent(activeTab.fallbackQuery ?? activeTab.label)}`;

  return (
    <section className="py-10 lg:py-14 bg-white" aria-label="Best Multi-Store Deals by Category">
      <div className="container-section">
        {/* Scrollable Category Pill Strip */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-2 mb-8">
          {CATEGORY_TABS.map((tab) => {
            const active = tab.id === activeTabId;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTabId(tab.id)}
                className={cn(
                  'px-4 py-2 rounded-full text-sm font-medium border whitespace-nowrap transition-all shrink-0',
                  active
                    ? 'bg-[#111111] text-white border-[#111111]'
                    : 'bg-[#F5F5F4] text-[#57534E] border-transparent hover:bg-[#E7E5E4] hover:text-[#111111]'
                )}
                aria-pressed={active}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Section Heading */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-7">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#16A34A] mb-1.5">
              Live Multi-Store Matrix
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight">
              {activeTab.id === 'all'
                ? 'Best Multi-Store Deals'
                : `Top ${activeTab.label} Offers`}
            </h2>
            <p className="text-sm text-[#57534E] mt-1">
              Same exact model compared side-by-side across PriceOye, Telemart, Shophive, Naheed &amp; Al-Fatah.
            </p>
          </div>

          <Link
            href={viewAllHref}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#111111] hover:underline shrink-0"
          >
            <span>View all {activeTab.id === 'all' ? 'deals' : activeTab.label.toLowerCase()}</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>

        {/* 4-Col Desktop / 2-Col Mobile Unified ProductCard Grid */}
        {loading ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
            {Array.from({ length: 8 }).map((_, i) => (
              <ProductCardSkeleton key={i} />
            ))}
          </div>
        ) : products.length > 0 ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
            {products.slice(0, 8).map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                variantCount={product.variant_count ?? 0}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-[#E7E5E4] bg-[#F5F5F4]/50 p-10 text-center">
            <p className="text-sm text-[#57534E] mb-4">
              Explore {activeTab.id === 'all' ? 'all verified deals' : `all ${activeTab.label.toLowerCase()}`} in our catalog search.
            </p>
            <Link
              href={viewAllHref}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#111111] text-white text-sm font-medium hover:bg-[#27272A] transition-colors"
            >
              <span>{activeTab.id === 'all' ? 'Browse All Deals' : `Browse ${activeTab.label}`}</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
