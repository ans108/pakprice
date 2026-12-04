import type { Metadata } from 'next';
import Link from 'next/link';
import {
  ArrowRight,
  CreditCard,
  Search,
  ShieldCheck,
  Store,
  Tag,
} from 'lucide-react';
import SearchBox from '@/components/common/SearchBox';
import ProductCard from '@/components/products/ProductCard';
import HomeCatalogShowcase from '@/components/home/HomeCatalogShowcase';
import CrossStoreCarousel from '@/components/home/CrossStoreCarousel';
import { productService } from '@/services/productService';
import type { Category, ProductWithRelations } from '@/types';

export const revalidate = 300;

export const metadata: Metadata = {
  title: 'PakPrice — Pure-White Price Comparison Across Pakistan',
  description:
    'Search any phone, AC, LED TV, laptop, or everyday essential across PriceOye, Telemart, Shophive, Naheed, and Al-Fatah in seconds.',
  alternates: { canonical: '/' },
  openGraph: { url: '/' },
};

const CORE_STORES = [
  { name: 'PriceOye', slug: 'priceoye', tagline: 'Phones, Audio & Gadgets' },
  { name: 'Telemart', slug: 'telemart', tagline: 'Electronics & Appliances' },
  { name: 'Shophive', slug: 'shophive', tagline: 'Computing, TVs & AC' },
  { name: 'Naheed', slug: 'naheed', tagline: 'Supermarket, Beauty & Care' },
  { name: 'Al-Fatah', slug: 'al-fatah', tagline: 'Department Store & Home' },
];

const HOW_IT_WORKS = [
  {
    step: '01',
    icon: Search,
    title: 'Search Any Product or Model',
    description:
      'Type a model code like HSU-19HFAB, 43S51K, or Galaxy A08 — sub-second SQL search across 67,800+ products.',
  },
  {
    step: '02',
    icon: Store,
    title: 'Compare Verified Stores Side-by-Side',
    description:
      'Matched specs stay isolated by RAM, storage, size, and pack weight so every Rs. comparison is apples-to-apples.',
  },
  {
    step: '03',
    icon: ShieldCheck,
    title: 'Jump Straight to the Lowest Price',
    description:
      'Verified live PKR links go directly to PriceOye, Telemart, Shophive, Naheed, or Al-Fatah with zero markup.',
  },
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
      <section className="pt-10 pb-12 md:pt-14 md:pb-16 border-b border-[#F5F5F4]" aria-label="Search PakPrice catalog">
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
              Search once to compare live PKR prices, stock availability, and exact specs across Pakistan&apos;s top 5 verified stores.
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
        <section className="py-12 lg:py-16 border-t border-[#F5F5F4] bg-white" aria-label="Trending across Pakistan">
          <div className="container-section">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-7">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#78716C] mb-1.5">
                  Freshly Refreshed
                </p>
                <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight">
                  Trending Across Pakistan
                </h2>
                <p className="text-sm text-[#57534E] mt-1">
                  Latest priced listings and newly synchronized stock from all 5 core stores.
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

      {/* ── Cross-Store Verified Carousel ────────────────────── */}
      <CrossStoreCarousel deals={multiStoreDeals} />

      {/* ── 5 Core Verified Stores & How It Works ────────────── */}
      <section id="stores" className="py-14 lg:py-16 bg-[#F5F5F4]/60 border-t border-[#E7E5E4]" aria-label="Verified Pakistani retailers">
        <div className="container-section space-y-14">
          {/* Stores Row */}
          <div>
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-7">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#16A34A] mb-1.5">
                  100% Zero-Fabrication Sources
                </p>
                <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight">
                  5 Core Pakistani Retailers
                </h2>
              </div>
              <Link
                href="/stores"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#111111] hover:underline shrink-0"
              >
                <span>Store Directory</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
              {CORE_STORES.map((store) => (
                <Link
                  key={store.slug}
                  href={`/search?store=${encodeURIComponent(store.slug)}`}
                  className="group rounded-2xl border border-[#E7E5E4] bg-white p-5 hover:border-[#111111]/40 hover:shadow-[0_10px_28px_-12px_rgba(17,17,17,0.12)] transition-all flex flex-col justify-between"
                >
                  <div>
                    <div className="w-10 h-10 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center font-display font-bold text-sm text-[#111111] mb-4">
                      {store.name.slice(0, 2).toUpperCase()}
                    </div>
                    <h3 className="font-display font-bold text-base text-[#111111]">
                      {store.name}
                    </h3>
                    <p className="text-xs text-[#78716C] mt-1">{store.tagline}</p>
                  </div>
                  <div className="mt-4 pt-3 border-t border-[#F5F5F4] flex items-center justify-between text-xs font-medium text-[#57534E] group-hover:text-[#111111]">
                    <span>Browse offers</span>
                    <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                  </div>
                </Link>
              ))}
            </div>
          </div>

          {/* 3-Step Editorial Value Strip */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {HOW_IT_WORKS.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.step}
                  className="rounded-2xl border border-[#E7E5E4] bg-white p-6"
                >
                  <div className="flex items-center justify-between mb-4">
                    <div className="w-10 h-10 rounded-xl bg-[#F5F5F4] text-[#111111] flex items-center justify-center">
                      <Icon className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <span className="font-price text-xs font-bold text-[#78716C] tabular-nums">
                      STEP {item.step}
                    </span>
                  </div>
                  <h3 className="font-display font-bold text-base text-[#111111] mb-1.5">
                    {item.title}
                  </h3>
                  <p className="text-sm text-[#57534E] leading-relaxed">
                    {item.description}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ── Compact Bank Offers & Store Coupons Strip ─────────── */}
      <section className="py-12 lg:py-14 bg-white border-t border-[#E7E5E4]" aria-label="Bank offers and store coupons">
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
                    Verified store promo codes ready to apply at checkout on top of lowest PKR offers.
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
                    Save with debit card deals, cashback promos, and zero-markup plans from major Pakistani banks.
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
