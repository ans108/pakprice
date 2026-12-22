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
      limit: 32,
    }),
    productService.getProducts({
      sort: 'newest',
      limit: 32,
    }),
    productService.getCategories(),
  ]);

  const hasValidLiveImage = (p: ProductWithRelations) => {
    const u = (p.image_url || '').trim();
    if (!u || !/^https?:\/\//i.test(u)) return false;
    if (/\/wp-content\/uploads\//i.test(u)) return false;
    if (/telemart\.pk\/media\//i.test(u)) return false;
    if (/^data:/i.test(u) || /\.svg(?:[?#]|$)/i.test(u)) return false;
    if (/\b(?:placeholder|no[-_]?image|default[-_]?image)\b/i.test(u)) return false;
    return true;
  };
  const filterWithLiveImages = (list: ProductWithRelations[], maxCount = 8) =>
    list.filter(hasValidLiveImage).slice(0, maxCount);

  return {
    multiStoreDeals: dealsRes.status === 'fulfilled' ? filterWithLiveImages(dealsRes.value.data, 8) : [],
    trendingProducts: trendingRes.status === 'fulfilled' ? filterWithLiveImages(trendingRes.value.data, 8) : [],
    categories: catRes.status === 'fulfilled' ? catRes.value : [],
  };
}

export default async function HomePage() {
  const { multiStoreDeals, trendingProducts, categories } = await getHomeData();

  return (
    <div className="bg-white">
      {/* ── Full-Viewport Centered Search-First Hero ────────── */}
      <section
        className="min-h-[calc(100svh-56px)] sm:min-h-[calc(100svh-64px)] flex flex-col items-center justify-between px-4 pt-8 pb-5 sm:py-10 relative border-b border-[#F5F5F4]"
        aria-label="Search PakPrice catalog"
      >
        <div className="h-2 sm:h-4" aria-hidden="true" />

        <div className="w-full max-w-3xl mx-auto text-center my-auto py-4">
          <h1 className="font-display text-[32px] leading-[1.12] sm:text-5xl lg:text-[56px] sm:leading-[1.08] font-extrabold tracking-tight text-[#111111] mb-4">
            What product are you{' '}
            <br className="hidden sm:block" />
            <span className="text-[#16A34A] whitespace-nowrap">looking for?</span>
          </h1>

          <p className="text-sm sm:text-lg text-[#57534E] max-w-2xl mx-auto mb-6 sm:mb-7 leading-relaxed">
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

        {/* Subtle Bottom Scroll Cue */}
        <a
          href="#explore-deals"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#78716C] hover:text-[#111111] transition-colors py-2 px-3 min-h-[44px]"
        >
          <span>Scroll to explore deals</span>
          <span aria-hidden="true">&darr;</span>
        </a>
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

            <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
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
