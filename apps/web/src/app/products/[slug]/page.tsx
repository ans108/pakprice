import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import Link from 'next/link';
import { ChevronRight, Sparkles, ArrowRight } from 'lucide-react';
import { productService } from '@/services/productService';
import ProductDetailClient from './ProductDetailClient';
import ProductCard from '@/components/products/ProductCard';

const getCachedProduct = cache(async (slug: string) => {
  return await productService.getProduct(slug);
});

interface ProductPageProps {
  params: Promise<{ slug: string }>;
}

/**
 * Product detail page — server component.
 *
 * - Fetches product + variants server-side
 * - Returns notFound() for missing/inactive products (clean 404)
 * - Generates dynamic metadata: "{Brand} {Name} Price in Pakistan | PakPrice"
 * - Passes data to ProductDetailClient for interactive variant selection
 */
export async function generateMetadata({ params }: ProductPageProps): Promise<Metadata> {
  const { slug } = await params;

  try {
    const result = await getCachedProduct(slug);
    if (result.redirectSlug) {
      return { title: 'Redirecting...' };
    }
    const { product } = result.data;
    const brandName = product.brand?.name?.trim() ?? '';
    const shouldPrependBrand = brandName && !product.name.toLowerCase().startsWith(brandName.toLowerCase());
    const title = `${shouldPrependBrand ? `${brandName} ` : ''}${product.name} Price in Pakistan`;
    const description = product.description
      ? product.description.slice(0, 160)
      : `Compare prices for ${product.name} across Pakistan's top stores including PriceOye, Telemart, Shophive, Naheed, and Al-Fatah.`;

    return {
      title,
      description,
      alternates: { canonical: `/products/${slug}` },
      openGraph: {
        title,
        description,
        url: `/products/${slug}`,
        images: product.image_url ? [{ url: product.image_url }] : [],
      },
      twitter: {
        card: 'summary_large_image',
        title,
        description,
        images: product.image_url ? [product.image_url] : undefined,
      },
    };
  } catch {
    return {
      title: 'Product Not Found',
    };
  }
}

export default async function ProductPage({ params }: ProductPageProps) {
  const { slug } = await params;

  let data: Awaited<ReturnType<typeof productService.getProduct>>;
  try {
    data = await getCachedProduct(slug);
  } catch (err: unknown) {
    // Axios normalises 404 into a rejection — call notFound() for clean 404 page
    const status = (err as { statusCode?: number })?.statusCode;
    if (status === 404) notFound();
    // For other errors (5xx, network), also notFound() — never expose raw errors
    notFound();
  }

  if (data.redirectSlug && data.redirectSlug !== slug) {
    permanentRedirect(`/products/${data.redirectSlug}`);
  }

  const { product, variants, priceStats } = data.data;

  // Fetch similar & recommended products (safe wrapped in try/catch so it never blocks page render)
  let similarProducts: any[] = [];
  try {
    const promises: Promise<any>[] = [];
    if (product.category?.slug) {
      promises.push(
        productService.getProducts({
          category: product.category.slug,
          sort: 'store_count_desc',
          limit: 10,
        })
      );
    }
    if (product.brand?.slug) {
      promises.push(
        productService.getProducts({
          brand: product.brand.slug,
          sort: 'store_count_desc',
          limit: 8,
        })
      );
    }

    const results = await Promise.all(promises);
    const seenIds = new Set<string>([product.id]);
    for (const res of results) {
      const items = Array.isArray(res?.data) ? res.data : (res?.data?.items || res?.data?.products || []);
      for (const item of items) {
        if (!seenIds.has(item.id) && item.slug !== product.slug) {
          seenIds.add(item.id);
          similarProducts.push(item);
        }
      }
    }
    similarProducts = similarProducts.slice(0, 8);
  } catch {
    similarProducts = [];
  }

  // schema.org/Product + AggregateOffer JSON-LD structured data for Google Search rich snippets
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://pakprice.pk';
  const productUrl = `${siteUrl}/products/${product.slug}`;

  const jsonLd: Record<string, any> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    image: product.image_url ? [product.image_url] : [],
    description: product.description || `Compare prices for ${product.name} across Pakistan's top online stores.`,
    brand: product.brand?.name
      ? {
          '@type': 'Brand',
          name: product.brand.name,
        }
      : undefined,
    category: product.category?.name,
    url: productUrl,
  };

  // Derive AggregateOffer strictly from real verified database offers & stock status
  const allOffers = (variants ?? []).flatMap((v: any) =>
    Array.isArray(v?.prices) ? v.prices : []
  );
  const pricedOffers = allOffers.filter(
    (p: any) => typeof p?.price === 'number' && p.price > 0
  );
  const inStockOffers = pricedOffers.filter((p: any) => Boolean(p?.in_stock));
  const offerPool = inStockOffers.length > 0 ? inStockOffers : pricedOffers;

  if (offerPool.length > 0) {
    const offerPrices = offerPool.map((p: any) => Number(p.price));
    const uniqueStoreCount = new Set(
      offerPool.map((p: any) => p.store_id || p.store?.id || p.store?.slug || p.product_url)
    ).size;
    jsonLd.offers = {
      '@type': 'AggregateOffer',
      priceCurrency: 'PKR',
      lowPrice: Math.min(...offerPrices),
      highPrice: Math.max(...offerPrices),
      offerCount: uniqueStoreCount || offerPool.length,
      url: productUrl,
      availability:
        inStockOffers.length > 0
          ? 'https://schema.org/InStock'
          : 'https://schema.org/OutOfStock',
    };
  } else if (product.lowest_price && product.lowest_price > 0) {
    jsonLd.offers = {
      '@type': 'AggregateOffer',
      priceCurrency: 'PKR',
      lowPrice: product.lowest_price,
      highPrice: product.highest_price || product.lowest_price,
      offerCount: product.store_count || 1,
      url: productUrl,
      availability: 'https://schema.org/OutOfStock',
    };
  }

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c'),
        }}
      />
      <div className="container-section py-5 sm:py-8 lg:py-12">
      {/* ── Breadcrumb ──────────────────────────────────────── */}
      <nav
        className="flex items-center gap-1.5 text-xs text-[#78716C] mb-4 sm:mb-7 overflow-hidden min-w-0"
        aria-label="Breadcrumb"
      >
        <Link href="/" className="hover:text-[#111111] transition-colors shrink-0">
          Home
        </Link>
        <ChevronRight className="w-3 h-3 shrink-0" aria-hidden="true" />
        <Link href="/search" className="hover:text-[#111111] transition-colors shrink-0">
          Products
        </Link>
        {product.category && (
          <>
            <ChevronRight className="w-3 h-3 shrink-0" aria-hidden="true" />
            <Link
              href={`/search?category=${product.category.slug}`}
              className="hover:text-[#111111] transition-colors shrink-0"
            >
              {product.category.name}
            </Link>
          </>
        )}
        <ChevronRight className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span className="text-[#111111] font-medium truncate min-w-0" aria-current="page">
          {product.name}
        </span>
      </nav>

      {/* ── Product detail ─────────────────────────────────── */}
      <ProductDetailClient product={product} variants={variants as any} priceStats={priceStats ?? null} />

      {/* ── Similar & Recommended Products Section ────────── */}
      {similarProducts.length > 0 && (
        <section className="mt-10 sm:mt-16 pt-8 sm:pt-10 border-t border-[#E7E5E4]" aria-label="Similar Products">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-7">
            <div>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F0FDF4] border border-[#16A34A]/20 text-[#16A34A] text-xs font-semibold mb-2.5">
                <Sparkles className="w-3.5 h-3.5" />
                Recommended Matches
              </div>
              <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight">
                Similar {product.category?.name || 'Products'}
              </h2>
              <p className="text-sm text-[#57534E] mt-1">
                Verified alternatives and multi-store listings in {product.category?.name || 'this category'}
              </p>
            </div>

            <div className="flex items-center gap-4 text-xs font-semibold shrink-0">
              {product.category && (
                <Link
                  href={`/search?category=${product.category.slug}`}
                  className="text-[#111111] hover:underline flex items-center gap-1"
                >
                  View all {product.category.name}
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              )}
              {product.brand && (
                <Link
                  href={`/search?brand=${product.brand.slug}`}
                  className="text-[#57534E] hover:text-[#111111] flex items-center gap-1"
                >
                  More from {product.brand.name}
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
            {similarProducts.map((item) => (
              <ProductCard
                key={item.id}
                product={item}
                variantCount={item.variant_count ?? item.variants?.length ?? 1}
              />
            ))}
          </div>
        </section>
      )}

      {/* ── Brand Explore Fallback ─────────────────────────── */}
      {product.brand && similarProducts.length === 0 && (
        <div className="mt-12 pt-8 border-t border-[#E7E5E4]">
          <p className="text-sm text-[#57534E]">
            Browse more{' '}
            <Link
              href={`/search?brand=${product.brand.slug}`}
              className="text-[#111111] hover:underline font-semibold"
            >
              {product.brand.name}
            </Link>{' '}
            products.
          </p>
        </div>
      )}
    </div>
    </>
  );
}
