import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import SearchBox from '@/components/common/SearchBox';
import ProductCard from '@/components/products/ProductCard';
import PersonalizedDealsSection from '@/components/home/PersonalizedDealsSection';
import CrossStoreCarousel from '@/components/home/CrossStoreCarousel';
import { productService } from '@/services/productService';
import type { Category, ProductWithRelations } from '@/types';

export const revalidate = 300;

export const metadata: Metadata = {
  title: 'PakPrice — Compare Prices Across Pakistan\'s Top Stores',
  description:
    'Search any phone, AC, LED TV, laptop, or everyday essential across PriceOye, Telemart, Shophive, Naheed, and Al-Fatah in seconds.',
  alternates: { canonical: '/' },
  openGraph: { url: '/' },
};

async function getHomeData(): Promise<{
  multiStoreDeals: ProductWithRelations[];
  trendingProducts: ProductWithRelations[];
  categories: Category[];
}> {
  const [dealsRes, trendingRes, catRes] = await Promise.allSettled([
    productService.getProducts({
      minStores: 2,
      sort: 'store_count_desc',
      limit: 8,
    }),
    productService.getProducts({
      sort: 'newest',
      limit: 8,
    }),
    productService.getCategories(),
  ]);

  return {
    multiStoreDeals: dealsRes.status === 'fulfilled' ? dealsRes.value.data : [],
    trendingProducts: trendingRes.status === 'fulfilled' ? trendingRes.value.data : [],
    categories: catRes.status === 'fulfilled' ? catRes.value : [],
  };
}

export default async function HomePage() {
  const { multiStoreDeals, trendingProducts, categories } = await getHomeData();

  return (
    <div className="bg-white">
      {/* ── Crisp Centered Search-First Hero (No Top Pill Badge) ── */}
      <section
        className="pt-12 pb-12 md:pt-16 md:pb-16 border-b border-[#F5F5F4]"
        aria-label="Search PakPrice catalog"
      >
        <div className="container-section">
          <div className="max-w-3xl mx-auto text-center">
            <h1 className="font-display text-4xl sm:text-5xl md:text-[56px] font-extrabold tracking-tight text-[#111111] leading-[1.08] mb-4">
              What product are you{' '}
              <span className="text-[#16A34A]">looking for?</span>
            </h1>

            <p className="text-base sm:text-lg text-[#57534E] max-w-2xl mx-auto mb-7 leading-relaxed">
              Search once to compare live PKR prices, stock availability, and exact specs across Pakistan&apos;s top 5 trusted online stores.
            </p>

            {/* Pill Search Bar + Popular Chips */}
            <div className="max-w-2xl mx-auto">
              <SearchBox
                size="lg"
                placeholder="Search Haier 1.5 Ton AC, TCL 43 QLED, Galaxy A08..."
              />
            </div>
          </div>
        </div>
      </section>

      {/* ── Category Pill Strip + Personalized / Best Multi-Store Deals ── */}
      <PersonalizedDealsSection initialDeals={multiStoreDeals} categories={categories} />

      {/* ── Trending Across Pakistan (4-column Grid) ─────────── */}
      {trendingProducts.length > 0 && (
        <section
          className="py-12 lg:py-16 border-t border-[#F5F5F4] bg-white"
          aria-label="Trending across Pakistan"
        >
          <div className="container-section">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-7">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#78716C] mb-1.5">
                  Freshly Updated
                </p>
                <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight">
                  Trending Across Pakistan
                </h2>
                <p className="text-sm text-[#57534E] mt-1">
                  Latest priced listings and live stock updates across Pakistan&apos;s top stores.
                </p>
              </div>
              <Link
                href="/search?sort=newest"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#111111] hover:underline shrink-0"
              >
                <span>Browse newest</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
              {trendingProducts.slice(0, 8).map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  variantCount={product.variant_count ?? 0}
                />
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ── Cross-Store Verified Showcase Right Above Footer ── */}
      <CrossStoreCarousel deals={multiStoreDeals} />
    </div>
  );
}
