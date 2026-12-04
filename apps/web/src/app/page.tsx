import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, CreditCard, Tag } from 'lucide-react';
import SearchBox from '@/components/common/SearchBox';
import ProductCard from '@/components/products/ProductCard';
import HomeCatalogShowcase from '@/components/home/HomeCatalogShowcase';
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

const CORE_STORES = [
  { name: 'PriceOye', slug: 'priceoye' },
  { name: 'Telemart', slug: 'telemart' },
  { name: 'Shophive', slug: 'shophive' },
  { name: 'Naheed', slug: 'naheed' },
  { name: 'Al-Fatah', slug: 'al-fatah' },
];

async function getHomeData(): Promise<{
  multiStoreDeals: ProductWithRelations[];
  trendingProducts: ProductWithRelations[];
  categories: Category[];
  couponCount: number;
  bankOfferCount: number;
}> {
  const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

  const [dealsRes, trendingRes, catRes, couponRes, bankRes] = await Promise.allSettled([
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
    fetch(`${API_URL}/api/v1/coupons`, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(3000),
    }).then((r) => (r.ok ? r.json() : null)),
    fetch(`${API_URL}/api/v1/bank-offers`, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(3000),
    }).then((r) => (r.ok ? r.json() : null)),
  ]);

  return {
    multiStoreDeals: dealsRes.status === 'fulfilled' ? dealsRes.value.data : [],
    trendingProducts: trendingRes.status === 'fulfilled' ? trendingRes.value.data : [],
    categories: catRes.status === 'fulfilled' ? catRes.value : [],
    couponCount:
      couponRes.status === 'fulfilled' && Array.isArray(couponRes.value?.data)
        ? couponRes.value.data.length
        : 0,
    bankOfferCount:
      bankRes.status === 'fulfilled' && Array.isArray(bankRes.value?.data)
        ? bankRes.value.data.length
        : 0,
  };
}

export default async function HomePage() {
  const { multiStoreDeals, trendingProducts, categories, couponCount, bankOfferCount } =
    await getHomeData();

  return (
    <div className="bg-white">
      {/* ── Centered Search-First Hero ───────────────────────── */}
      <section
        className="pt-10 pb-12 md:pt-14 md:pb-16 border-b border-[#F5F5F4]"
        aria-label="Search PakPrice catalog"
      >
        <div className="container-section">
          <div className="max-w-3xl mx-auto text-center">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#F5F5F4] border border-[#E7E5E4] text-xs font-medium text-[#57534E] mb-5">
              <span className="w-2 h-2 rounded-full bg-[#16A34A]" aria-hidden="true" />
              <span>67,800+ Live Products Across 5 Trusted Pakistani Stores</span>
            </div>

            <h1 className="font-display text-4xl sm:text-5xl md:text-[56px] font-extrabold tracking-tight text-[#111111] leading-[1.08] mb-4">
              What product are you{' '}
              <span className="text-[#16A34A]">looking for?</span>
            </h1>

            <p className="text-base sm:text-lg text-[#57534E] max-w-2xl mx-auto mb-7 leading-relaxed">
              Search once to compare live PKR prices, stock availability, and exact specs across Pakistan&apos;s top 5 trusted online stores.
            </p>

            {/* Pill Search Bar */}
            <div className="max-w-2xl mx-auto">
              <SearchBox
                size="lg"
                placeholder="Search Haier 1.5 Ton AC, TCL 43 QLED, Galaxy A08..."
              />
            </div>

            {/* Minimal 5-Store Trust Strip */}
            <div className="mt-8 pt-6 border-t border-[#F5F5F4] flex flex-wrap items-center justify-center gap-2">
              <span className="text-xs font-medium text-[#78716C] mr-1">
                Comparing live prices from:
              </span>
              {CORE_STORES.map((store) => (
                <Link
                  key={store.slug}
                  href={`/search?store=${encodeURIComponent(store.slug)}`}
                  className="px-3 py-1 rounded-full bg-[#F5F5F4] border border-[#E7E5E4] text-xs font-semibold text-[#57534E] hover:bg-[#111111] hover:text-white hover:border-[#111111] transition-colors"
                >
                  {store.name}
                </Link>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ── Category Pill Strip + Best Multi-Store Deals ─────── */}
      <HomeCatalogShowcase initialDeals={multiStoreDeals} categories={categories} />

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

      {/* ── Cross-Store Verified Showcase ("One Product. Every Store Price.") ── */}
      <CrossStoreCarousel deals={multiStoreDeals} />

      {/* ── Sleek Single-Row 5-Store Bar ─────────────────────── */}
      <section
        id="stores"
        className="py-5 border-t border-[#E7E5E4] bg-[#F5F5F4]/50"
        aria-label="Shop by verified retailer"
      >
        <div className="container-section flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#78716C] mr-1">
              Shop by Store:
            </span>
            {CORE_STORES.map((store) => (
              <Link
                key={store.slug}
                href={`/search?store=${encodeURIComponent(store.slug)}`}
                className="px-3.5 py-1.5 rounded-full bg-white border border-[#E7E5E4] text-xs font-semibold text-[#111111] hover:bg-[#111111] hover:text-white hover:border-[#111111] transition-colors"
              >
                {store.name}
              </Link>
            ))}
          </div>
          <Link
            href="/stores"
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#111111] hover:underline shrink-0"
          >
            <span>All 5 Stores</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      </section>

      {/* ── Compact Bank Offers & Store Coupons Strip ─────────── */}
      <section
        className="py-12 lg:py-14 bg-white border-t border-[#E7E5E4]"
        aria-label="Bank offers and store coupons"
      >
        <div className="container-section">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <Link
              href="/coupons"
              className="group rounded-2xl border border-[#E7E5E4] bg-white p-6 hover:border-[#111111]/40 transition-all flex items-center justify-between gap-4"
            >
              <div className="flex items-start gap-4">
                <div className="w-11 h-11 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center shrink-0">
                  <Tag className="w-5 h-5 text-[#111111]" />
                </div>
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <h3 className="font-display font-bold text-lg text-[#111111]">
                      Store Coupons &amp; Vouchers
                    </h3>
                    {couponCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F0FDF4] text-[#16A34A] tabular-nums">
                        {couponCount} Active
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-[#57534E]">
                    Verified promo codes you can copy and apply at checkout for extra savings.
                  </p>
                </div>
              </div>
              <ArrowRight className="w-5 h-5 text-[#78716C] group-hover:text-[#111111] group-hover:translate-x-0.5 transition-all shrink-0" />
            </Link>

            <Link
              href="/bank-offers"
              className="group rounded-2xl border border-[#E7E5E4] bg-white p-6 hover:border-[#111111]/40 transition-all flex items-center justify-between gap-4"
            >
              <div className="flex items-start gap-4">
                <div className="w-11 h-11 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center shrink-0">
                  <CreditCard className="w-5 h-5 text-[#111111]" />
                </div>
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <h3 className="font-display font-bold text-lg text-[#111111]">
                      Bank &amp; Card Discounts
                    </h3>
                    {bankOfferCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F0FDF4] text-[#16A34A] tabular-nums">
                        {bankOfferCount} Active
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-[#57534E]">
                    Save with debit and credit card discounts and cashback from major Pakistani banks.
                  </p>
                </div>
              </div>
              <ArrowRight className="w-5 h-5 text-[#78716C] group-hover:text-[#111111] group-hover:translate-x-0.5 transition-all shrink-0" />
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
