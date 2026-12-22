'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { ArrowRight, RotateCcw } from 'lucide-react';
import type { Category, ProductWithRelations } from '@/types';
import { productService } from '@/services/productService';
import {
  clearRecentActivity,
  getRecentActivity,
  RECENT_ACTIVITY_EVENT,
  type RecentActivityState,
} from '@/lib/recentActivity';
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

function hasValidLiveImage(p: ProductWithRelations): boolean {
  const u = (p.image_url || '').trim();
  if (!u || !/^https?:\/\//i.test(u)) return false;
  if (/\/wp-content\/uploads\//i.test(u)) return false;
  if (/telemart\.pk\/media\//i.test(u)) return false;
  if (/^data:/i.test(u) || /\.svg(?:[?#]|$)/i.test(u)) return false;
  if (/\b(?:placeholder|no[-_]?image|default[-_]?image)\b/i.test(u)) return false;
  return true;
}

function filterLiveImageCards(list: ProductWithRelations[], maxCount = 8): ProductWithRelations[] {
  return list.filter(hasValidLiveImage).slice(0, maxCount);
}

interface PersonalizedDealsSectionProps {
  initialDeals: ProductWithRelations[];
  categories: Category[];
}

interface PersonalizationMeta {
  kind: 'query' | 'product';
  pillText: string;
  viewAllHref: string;
}

export default function PersonalizedDealsSection({
  initialDeals,
  categories,
}: PersonalizedDealsSectionProps) {
  const [activeTabId, setActiveTabId] = useState<string>('all');
  const [activity, setActivity] = useState<RecentActivityState>({
    recentQueries: [],
    recentProducts: [],
  });
  const [hasHydratedActivity, setHasHydratedActivity] = useState(false);
  const [products, setProducts] = useState<ProductWithRelations[]>(initialDeals);
  const [personalization, setPersonalization] = useState<PersonalizationMeta | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  const syncActivityFromStorage = useCallback(() => {
    setActivity(getRecentActivity());
    setHasHydratedActivity(true);
  }, []);

  useEffect(() => {
    syncActivityFromStorage();

    const handleActivityChange = () => {
      syncActivityFromStorage();
    };
    window.addEventListener(RECENT_ACTIVITY_EVENT, handleActivityChange);
    window.addEventListener('storage', handleActivityChange);
    return () => {
      window.removeEventListener(RECENT_ACTIVITY_EVENT, handleActivityChange);
      window.removeEventListener('storage', handleActivityChange);
    };
  }, [syncActivityFromStorage]);

  const activeTab = CATEGORY_TABS.find((t) => t.id === activeTabId) ?? CATEGORY_TABS[0];
  const matchedCategory = categories.find((c) =>
    activeTab.slugs.includes(c.slug.toLowerCase())
  );

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    async function loadDefaultOrPersonalizedAll() {
      const latestQuery = activity.recentQueries[0];
      const latestProduct = activity.recentProducts[0];

      // Wait for localStorage read before triggering personalized API fetches
      if (!hasHydratedActivity) return;

      // 1) Returning user with recent search query
      if (latestQuery) {
        setLoading(true);
        try {
          const multiRes = await productService.getProducts({
            q: latestQuery,
            minStores: 2,
            sort: 'store_count_desc',
            limit: 16,
          });
          if (cancelled) return;

          const multiClean = filterLiveImageCards(multiRes.data, 8);
          if (multiClean.length >= 4) {
            setProducts(multiClean);
            setPersonalization({
              kind: 'query',
              pillText: `Based on your search: "${latestQuery}"`,
              viewAllHref: `/search?q=${encodeURIComponent(latestQuery)}`,
            });
            setLoading(false);
            return;
          }

          const broadRes = await productService.getProducts({
            q: latestQuery,
            limit: 16,
          });
          if (cancelled) return;

          const broadClean = filterLiveImageCards(broadRes.data, 8);
          if (broadClean.length > 0) {
            setProducts(broadClean);
            setPersonalization({
              kind: 'query',
              pillText: `Based on your search: "${latestQuery}"`,
              viewAllHref: `/search?q=${encodeURIComponent(latestQuery)}`,
            });
            setLoading(false);
            return;
          }
        } catch {
          // Fall back silently to SSR deals below
        }
      }

      // 2) Returning user with recently viewed product (and no usable recent query results)
      if (!latestQuery && latestProduct) {
        setLoading(true);
        try {
          const searchTerm =
            latestProduct.brandName ||
            latestProduct.name.split(/\s+/).slice(0, 3).join(' ');
          const params = latestProduct.categorySlug
            ? { category: latestProduct.categorySlug, minStores: 2, sort: 'store_count_desc' as const, limit: 16 }
            : { q: searchTerm, minStores: 2, sort: 'store_count_desc' as const, limit: 16 };

          const multiRes = await productService.getProducts(params);
          if (cancelled) return;

          const multiClean = filterLiveImageCards(multiRes.data, 8);
          if (multiClean.length >= 4) {
            setProducts(multiClean);
            setPersonalization({
              kind: 'product',
              pillText: `Based on your visit: "${latestProduct.name}"`,
              viewAllHref: latestProduct.categorySlug
                ? `/search?category=${encodeURIComponent(latestProduct.categorySlug)}`
                : `/search?q=${encodeURIComponent(searchTerm)}`,
            });
            setLoading(false);
            return;
          }

          const broadRes = await productService.getProducts(
            latestProduct.categorySlug
              ? { category: latestProduct.categorySlug, limit: 16 }
              : { q: searchTerm, limit: 16 }
          );
          if (cancelled) return;

          const broadClean = filterLiveImageCards(broadRes.data, 8);
          if (broadClean.length > 0) {
            setProducts(broadClean);
            setPersonalization({
              kind: 'product',
              pillText: `Based on your visit: "${latestProduct.name}"`,
              viewAllHref: latestProduct.categorySlug
                ? `/search?category=${encodeURIComponent(latestProduct.categorySlug)}`
                : `/search?q=${encodeURIComponent(searchTerm)}`,
            });
            setLoading(false);
            return;
          }
        } catch {
          // Fall back silently to SSR deals below
        }
      }

      // 3) First-time visitor (or fallback when SSR initialDeals came empty after offline build)
      setPersonalization(null);
      if (initialDeals.length > 0) {
        setProducts(initialDeals);
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        const res = await productService.getProducts({
          minStores: 2,
          sort: 'store_count_desc',
          limit: 16,
        });
        if (!cancelled) {
          setProducts(filterLiveImageCards(res.data, 8));
        }
      } catch {
        if (!cancelled) setProducts([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    async function loadCategoryTab() {
      setPersonalization(null);
      setLoading(true);
      try {
        if (matchedCategory) {
          const res = await productService.getProducts({
            category: matchedCategory.slug,
            minStores: 2,
            sort: 'store_count_desc',
            limit: 16,
          });
          const resClean = filterLiveImageCards(res.data, 8);
          if (!cancelled && resClean.length >= 4) {
            setProducts(resClean);
            setLoading(false);
            return;
          }
          const broader = await productService.getProducts({
            category: matchedCategory.slug,
            sort: 'store_count_desc',
            limit: 16,
          });
          if (!cancelled) {
            setProducts(filterLiveImageCards(broader.data, 8));
            setLoading(false);
            return;
          }
        } else if (activeTab.fallbackQuery) {
          const res = await productService.search(
            { q: activeTab.fallbackQuery, sort: 'store_count_desc', limit: 16 },
            controller.signal
          );
          if (!cancelled) {
            setProducts(filterLiveImageCards(res.data, 8));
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

    if (activeTab.id === 'all') {
      loadDefaultOrPersonalizedAll();
    } else {
      loadCategoryTab();
    }

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeTab, matchedCategory, initialDeals, activity, hasHydratedActivity]);

  const handleReset = () => {
    clearRecentActivity();
    setActivity({ recentQueries: [], recentProducts: [] });
    setPersonalization(null);
    setProducts(initialDeals);
  };

  const isPersonalizedActive = activeTab.id === 'all' && personalization !== null;

  const viewAllHref = isPersonalizedActive
    ? personalization.viewAllHref
    : activeTab.id === 'all'
      ? '/search?minStores=2&sort=store_count_desc'
      : matchedCategory
        ? `/search?category=${encodeURIComponent(matchedCategory.slug)}&sort=store_count_desc`
        : `/search?q=${encodeURIComponent(activeTab.fallbackQuery ?? activeTab.label)}`;

  return (
    <section
      id="explore-deals"
      className="py-10 lg:py-14 bg-white scroll-mt-14 sm:scroll-mt-16"
      aria-label="Best Multi-Store Deals by Category"
    >
      <div className="container-section">
        {/* Scrollable Category Pill Strip */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:flex-wrap mb-7">
          {CATEGORY_TABS.map((tab) => {
            const active = tab.id === activeTabId;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTabId(tab.id)}
                className={cn(
                  'min-h-[40px] px-4 py-2 rounded-full text-sm font-medium border whitespace-nowrap transition-all shrink-0',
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
              {isPersonalizedActive ? 'Personalized For You' : 'Live Multi-Store Matrix'}
            </p>
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight">
              {isPersonalizedActive
                ? 'Recommended for You'
                : activeTab.id === 'all'
                  ? 'Best Multi-Store Deals'
                  : `Top ${activeTab.label} Offers`}
            </h2>

            {isPersonalizedActive ? (
              <div className="flex flex-wrap items-center gap-2 mt-2.5">
                <span className="inline-flex items-center px-3 py-1 rounded-full bg-[#F0FDF4] border border-[#BBF7D0] text-xs font-medium text-[#15803D] max-w-md truncate">
                  {personalization.pillText}
                </span>
                <button
                  type="button"
                  onClick={handleReset}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-full border border-[#E7E5E4] bg-white text-xs font-medium text-[#57534E] hover:bg-[#111111] hover:text-white hover:border-[#111111] transition-colors"
                  aria-label="Reset personalized recommendations"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              </div>
            ) : (
              <p className="text-sm text-[#57534E] mt-1">
                Same exact model compared side-by-side across PriceOye, Telemart, Shophive, Naheed &amp; Al-Fatah.
              </p>
            )}
          </div>

          <Link
            href={viewAllHref}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#111111] hover:underline shrink-0"
          >
            <span>
              {isPersonalizedActive
                ? 'View all matches'
                : `View all ${activeTab.id === 'all' ? 'deals' : activeTab.label.toLowerCase()}`}
            </span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>

        {/* 4-Col Desktop / 2-Col Mobile Unified ProductCard Grid */}
        {loading ? (
          <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <ProductCardSkeleton key={i} />
            ))}
          </div>
        ) : products.length > 0 ? (
          <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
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
