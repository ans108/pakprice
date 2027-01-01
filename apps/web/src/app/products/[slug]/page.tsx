import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import Link from 'next/link';
import { ChevronRight, Sparkles, ArrowRight } from 'lucide-react';
import { productService } from '@/services/productService';
import {
  buildBreadcrumbJsonLd,
  buildProductDisplayTitle,
  buildProductJsonLd,
  cleanProductDisplayName,
  extractProductOfferSummary,
  getCanonicalSiteUrl,
} from '@/lib/seo';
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
    const { product, variants } = result.data;
    const siteUrl = getCanonicalSiteUrl();
    const canonicalSlug = product.slug || slug;
    const productUrl = `${siteUrl}/products/${canonicalSlug}`;
    const displayTitle = buildProductDisplayTitle(product.name, product.brand?.name);
    const { lowestPrice, uniqueStoreCount } = extractProductOfferSummary(product, variants ?? []);

    // Root layout applies `template: '%s | PakPrice'`, so omit trailing `| PakPrice` here.
    const title = lowestPrice
      ? `${displayTitle} Price in Pakistan (Rs. ${lowestPrice.toLocaleString('en-PK')})`
      : `${displayTitle} Price in Pakistan`;
    const fullTitle = `${title} | PakPrice`;

    const rawDesc = typeof product.description === 'string' ? product.description.trim() : '';
    const description = rawDesc
      ? cleanProductDisplayName(rawDesc).slice(0, 160)
      : lowestPrice
        ? `Compare ${displayTitle} prices in Pakistan starting from Rs. ${lowestPrice.toLocaleString('en-PK')}${uniqueStoreCount > 1 ? ` across ${uniqueStoreCount} stores` : ''} on PriceOye, Telemart, Shophive, Naheed, and Al-Fatah.`
        : `Compare ${displayTitle} prices across Pakistan's top stores including PriceOye, Telemart, Shophive, Naheed, and Al-Fatah.`;

    const validImage =
      product.image_url && /^https?:\/\//i.test(product.image_url) && !/\/wp-content\/uploads\//i.test(product.image_url)
        ? product.image_url
        : undefined;

    return {
      title,
      description,
      alternates: { canonical: productUrl },
      openGraph: {
        type: 'website',
        title: fullTitle,
        description,
        url: productUrl,
        siteName: 'PakPrice',
        images: validImage ? [{ url: validImage }] : [],
      },
      twitter: {
        card: 'summary_large_image',
        title: fullTitle,
        description,
        images: validImage ? [validImage] : undefined,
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

  // schema.org/Product + Offer/AggregateOffer + BreadcrumbList JSON-LD structured data
  const jsonLd = buildProductJsonLd(product, variants ?? []);
  const breadcrumbJsonLd = buildBreadcrumbJsonLd(product);

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c'),
        }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(breadcrumbJsonLd).replace(/</g, '\\u003c'),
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
