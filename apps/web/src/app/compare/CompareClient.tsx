'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { X, Search, AlertCircle, Plus, Scale, Store, Trophy, TrendingDown } from 'lucide-react';
import { CompareResponse, CompareProduct } from '@/types';
import { useCompare } from '@/contexts/CompareContext';
import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';
import ProductImage from '@/components/products/ProductImage';

export default function CompareClient({ initialData }: { initialData: CompareResponse }) {
  const router = useRouter();
  const { removeFromCompare } = useCompare();
  const { products, missingSlugs } = initialData;
  const [showOutOfStock, setShowOutOfStock] = useState(false);

  const removeProduct = (slugToRemove: string) => {
    try {
      removeFromCompare(slugToRemove);
    } catch {}
    const newSlugs = products.filter(p => p.slug !== slugToRemove).map(p => p.slug);
    if (newSlugs.length === 0) {
      router.push('/compare');
    } else {
      router.push(`/compare?products=${newSlugs.join(',')}`);
    }
  };

  // ── Helper: get distinct store count for a product ─────────────
  function getProductStoreCount(product: CompareProduct): number {
    const ids = new Set<string>();
    (product.variants || []).forEach((v: any) => {
      (v.prices || []).forEach((p: any) => { if (p.store_id) ids.add(p.store_id); });
    });
    return ids.size;
  }

  // ── Empty state ────────────────────────────────────────────────
  if (products.length === 0) {
    return (
      <div className="container mx-auto max-w-7xl px-4 py-20 flex flex-col items-center justify-center text-center min-h-[50vh]">
        <div className="w-16 h-16 bg-muted rounded-full flex items-center justify-center mb-6 text-muted-foreground">
          <Scale className="w-8 h-8" />
        </div>
        <h1 className="text-2xl font-bold text-foreground mb-2">Nothing to Compare</h1>
        <p className="text-muted-foreground mb-8 max-w-md">
          {missingSlugs && missingSlugs.length > 0
            ? `We couldn't find these products: ${missingSlugs.join(', ')}. Try browsing for other products.`
            : 'You haven\'t selected any products to compare yet. Add products to your comparison list while browsing.'
          }
        </p>
        <Button asChild>
          <Link href="/search">Browse Products</Link>
        </Button>
      </div>
    );
  }

  // ── Comparison table ───────────────────────────────────────────
  return (
    <div className="container-section py-6 sm:py-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6 sm:mb-8">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight">Compare Products</h1>
          <p className="text-sm text-[#57534E] mt-1">
            Comparing {products.length} product{products.length !== 1 ? 's' : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
          {/* Out-of-stock toggle */}
          <button
            onClick={() => setShowOutOfStock(prev => !prev)}
            className={cn(
              'text-xs font-medium px-4 py-2 min-h-[40px] sm:min-h-0 rounded-full border transition-colors',
              showOutOfStock
                ? 'bg-[#111111] text-white border-[#111111]'
                : 'bg-[#F5F5F4] text-[#57534E] border-[#E7E5E4] hover:border-[#111111]'
            )}
          >
            {showOutOfStock ? 'Showing all offers' : 'In-stock only'}
          </button>
          {products.length < 4 && (
            <Button variant="outline" size="sm" asChild className="h-10 sm:h-9 rounded-full">
              <Link href="/search" className="flex items-center gap-2">
                <Plus className="w-4 h-4" />
                Add another product
              </Link>
            </Button>
          )}
        </div>
      </div>

      {/* Missing slugs warning */}
      {missingSlugs && missingSlugs.length > 0 && (
        <div className="mb-8 p-4 rounded-2xl bg-rose-50 border border-rose-200 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-semibold text-rose-700">Some products couldn&apos;t be found</h3>
            <p className="text-xs text-rose-600 mt-1">
              Could not find: {missingSlugs.join(', ')}
            </p>
          </div>
        </div>
      )}

      {/* Comparison grid */}
      <div className="overflow-x-auto pb-4 -mx-4 px-4 sm:mx-0 sm:px-0">
        <table className="w-full text-sm text-left border-collapse min-w-[640px] border border-[#E7E5E4] rounded-2xl overflow-hidden">
          <thead>
            <tr>
              <th className="w-44 p-4 bg-[#F5F5F4]/80 border-b border-[#E7E5E4] sticky left-0 z-10 backdrop-blur-md"></th>
              {products.map((product) => {
                const storeCount = getProductStoreCount(product);
                return (
                  <th key={product.id} className="w-64 p-4 border-b border-l border-[#E7E5E4] align-top relative bg-white">
                    <button
                      onClick={() => removeProduct(product.slug)}
                      className="absolute top-3 right-3 p-1.5 bg-[#F5F5F4] hover:bg-rose-600 hover:text-white text-[#57534E] rounded-full transition-colors z-10"
                      aria-label={`Remove ${product.name} from comparison`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <Link href={`/products/${product.slug}`} className="block group">
                      <div className="relative w-full aspect-[4/3] bg-[#F5F5F4] rounded-xl mb-3 overflow-hidden p-3">
                        <ProductImage
                          product={product}
                          fill
                          className="object-contain p-3 mix-blend-multiply group-hover:scale-105 transition-transform"
                        />
                      </div>
                      <div className="font-sans font-semibold text-sm text-[#111111] line-clamp-2 pr-6">
                        {product.name}
                      </div>
                    </Link>
                    {storeCount > 0 && (
                      <div
                        className={cn(
                          'mt-2 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border tabular-nums',
                          storeCount >= 2
                            ? 'bg-[#F0FDF4] border-[#16A34A]/20 text-[#16A34A]'
                            : 'bg-[#F5F5F4] border-[#E7E5E4] text-[#78716C]'
                        )}
                      >
                        <Store className="w-2.5 h-2.5" />
                        {storeCount === 1 ? '1 store' : `${storeCount} stores`}
                        {storeCount >= 2 && ' · Multi-store'}
                      </div>
                    )}
                  </th>
                );
              })}
              {products.length < 4 && (
                <th className="w-64 p-4 border-b border-l border-[#E7E5E4] bg-[#F5F5F4]/25">
                  <Link
                    href="/search"
                    className="flex flex-col items-center justify-center aspect-[4/3] rounded-xl border-2 border-dashed border-[#E7E5E4] hover:border-[#111111] transition-colors text-[#78716C] hover:text-[#111111]"
                  >
                    <Plus className="w-7 h-7 mb-2" />
                    <span className="text-xs font-medium">Add Product</span>
                  </Link>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {/* Brand */}
            <CompareRow label="Brand" products={products}>
              {(product) =>
                product.brand ? (
                  <span className="inline-flex items-center gap-2">
                    {product.brand.logo_url && (
                      <Image src={product.brand.logo_url} alt={product.brand.name} width={20} height={20} className="object-contain" />
                    )}
                    <span className="font-semibold text-[#111111]">{product.brand.name}</span>
                  </span>
                ) : <span className="text-[#78716C]">&mdash;</span>
              }
            </CompareRow>

            {/* Category */}
            <CompareRow label="Category" products={products}>
              {(product) =>
                product.category?.name
                  ? <span className="text-[#57534E]">{product.category.name}</span>
                  : <span className="text-[#78716C]">&mdash;</span>
              }
            </CompareRow>

            {/* Pricing & Configurations */}
            <tr>
              <td className="p-4 font-semibold text-sm text-[#111111] bg-[#F5F5F4]/80 border-b border-[#E7E5E4] sticky left-0 z-10 backdrop-blur-md align-top pt-6">
                Pricing &amp; Configurations
              </td>
              {products.map((product) => (
                <td key={product.id} className="p-4 border-b border-l border-[#E7E5E4] align-top bg-white pt-6">
                  <VariantPricing product={product} showOutOfStock={showOutOfStock} />
                </td>
              ))}
              {products.length < 4 && (
                <td className="p-4 border-b border-l border-[#E7E5E4] bg-[#F5F5F4]/25"></td>
              )}
            </tr>

            {/* Model Numbers */}
            <CompareRow label="Model Numbers" products={products}>
              {(product) => {
                const variants = product.variants || [];
                const models = Array.from(new Set(
                  variants.filter((v: any) => v.is_active && v.model_number).map((v: any) => v.model_number)
                ));
                return models.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    {models.map((m: any, i) => (
                      <span key={i} className="text-xs text-[#57534E] font-mono">{m}</span>
                    ))}
                  </div>
                ) : <span className="text-[#78716C]">&mdash;</span>;
              }}
            </CompareRow>

            {/* Store Availability */}
            <CompareRow label="Store Availability" products={products}>
              {(product) => {
                const storeIds = new Set<string>();
                (product.variants || []).forEach((v: any) => {
                  (v.prices || []).forEach((p: any) => {
                    if (p.in_stock && p.store_id) storeIds.add(p.store_id);
                  });
                });
                return storeIds.size > 0 ? (
                  <span className="text-sm font-semibold text-[#111111] tabular-nums">
                    {storeIds.size} store{storeIds.size !== 1 ? 's' : ''}
                  </span>
                ) : <span className="text-[#78716C] text-sm">No stores</span>;
              }}
            </CompareRow>
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Reusable comparison row ─────────────────────────────────────
function CompareRow({
  label,
  products,
  children,
}: {
  label: string;
  products: CompareProduct[];
  children: (product: CompareProduct) => React.ReactNode;
}) {
  return (
    <tr>
      <td className="p-4 font-semibold text-sm text-[#111111] bg-[#F5F5F4]/80 border-b border-[#E7E5E4] sticky left-0 z-10 backdrop-blur-md">
        {label}
      </td>
      {products.map((product) => (
        <td key={product.id} className="p-4 border-b border-l border-[#E7E5E4] bg-white align-top">
          {children(product)}
        </td>
      ))}
      {products.length < 4 && (
        <td className="p-4 border-b border-l border-[#E7E5E4] bg-[#F5F5F4]/25"></td>
      )}
    </tr>
  );
}

// ── Variant-aware pricing display ───────────────────────────────
function VariantPricing({ product, showOutOfStock }: { product: CompareProduct; showOutOfStock: boolean }) {
  const variants = (product.variants || []).filter((v: any) => v.is_active);

  if (variants.length === 0) {
    return <span className="text-[#78716C] text-sm">Price unavailable</span>;
  }

  return (
    <div className="flex flex-col gap-3">
      {variants.map((variant: any) => {
        const allPrices = (variant.prices || []).filter((p: any) => p.price != null);
        const prices = showOutOfStock ? allPrices : allPrices.filter((p: any) => p.in_stock);
        const lowestInStock = allPrices.filter((p: any) => p.in_stock);
        const lowestPrice = lowestInStock.length > 0
          ? Math.min(...lowestInStock.map((p: any) => p.price))
          : (allPrices.length > 0 ? Math.min(...allPrices.map((p: any) => p.price)) : null);
        const highestPrice = lowestInStock.length > 0
          ? Math.max(...lowestInStock.map((p: any) => p.price))
          : null;
        const savings = (highestPrice && lowestPrice && highestPrice > lowestPrice)
          ? highestPrice - lowestPrice
          : null;

        const variantStoreIds = new Set((variant.prices || []).filter((p: any) => p.store_id).map((p: any) => p.store_id));

        const specs: string[] = [];
        if (variant.ram_gb) specs.push(`${variant.ram_gb}GB RAM`);
        if (variant.storage_gb) {
          specs.push(
            variant.storage_gb >= 1024
              ? `${variant.storage_gb / 1024}TB Storage`
              : `${variant.storage_gb}GB Storage`
          );
        }
        if (variant.color) specs.push(variant.color);
        const specString = specs.length > 0 ? specs.join(' · ') : variant.name || 'Standard';

        return (
          <div key={variant.id} className="flex flex-col gap-2 p-3 rounded-xl border border-[#E7E5E4] bg-[#F5F5F4]/40">
            <div className="flex items-center justify-between gap-1 flex-wrap">
              <span className="text-xs font-semibold text-[#111111]">{specString}</span>
              {variantStoreIds.size >= 2 && (
                <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-[#16A34A] uppercase tracking-wide tabular-nums">
                  <Store className="w-2.5 h-2.5" />
                  {variantStoreIds.size} stores
                </span>
              )}
            </div>
            {lowestPrice != null ? (
              <div className="flex flex-col">
                <span className="text-[10px] text-[#78716C] uppercase tracking-wide">
                  {lowestInStock.length > 0 ? 'Lowest In-Stock Price' : 'Lowest Listed Price'}
                </span>
                <span className="font-price text-base font-extrabold text-[#111111] tabular-nums">
                  Rs. {lowestPrice.toLocaleString('en-PK')}
                </span>
                {savings != null && savings >= 100 && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[#16A34A] font-semibold mt-0.5 font-price tabular-nums">
                    <TrendingDown className="w-3 h-3" />
                    Save up to Rs. {savings.toLocaleString('en-PK')} vs highest
                  </span>
                )}
              </div>
            ) : (
              <span className="text-xs text-[#78716C]">Price unavailable</span>
            )}

            {prices.length > 0 && (
              <div className="mt-1 flex flex-col gap-1.5 border-t border-[#E7E5E4] pt-2">
                <span className="text-[10px] font-semibold uppercase text-[#78716C] tracking-wider">
                  Store Offers ({prices.length})
                </span>
                <div className="flex flex-col gap-1">
                  {prices
                    .sort((a: any, b: any) => {
                      if (a.in_stock && !b.in_stock) return -1;
                      if (!a.in_stock && b.in_stock) return 1;
                      return a.price - b.price;
                    })
                    .map((price: any) => {
                      const isLowest = price.in_stock && price.price === lowestPrice && lowestInStock.length > 0;
                      return (
                        <div
                          key={price.id}
                          className={cn(
                            'flex items-center justify-between gap-2 p-2 rounded-lg border text-xs',
                            isLowest
                              ? 'bg-[#F0FDF4] border-[#16A34A]/35'
                              : 'bg-white border-[#E7E5E4]'
                          )}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            {price.store?.logo_url ? (
                              <div className="w-3.5 h-3.5 relative shrink-0">
                                <Image
                                  src={price.store.logo_url}
                                  alt={price.store.name || 'Store'}
                                  fill
                                  className="object-contain"
                                />
                              </div>
                            ) : null}
                            <span className="truncate font-medium text-[#111111] text-[11px]">
                              {price.store?.name || 'Store'}
                            </span>
                            {isLowest && (
                              <Trophy className="w-2.5 h-2.5 text-[#16A34A] shrink-0" />
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={cn(
                                'font-price font-semibold text-[11px] tabular-nums',
                                isLowest ? 'text-[#16A34A]' : 'text-[#111111]'
                              )}
                            >
                              Rs. {price.price.toLocaleString('en-PK')}
                            </span>
                            {/^https?:\/\//i.test(String(price.product_url || '')) ? (
                              <a
                                href={price.product_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[10px] font-semibold text-[#111111] hover:underline"
                              >
                                View
                              </a>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
