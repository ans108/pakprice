import React from 'react';
import Link from 'next/link';
import type { ProductWithRelations } from '@/types';
import ProductImage from './ProductImage';
import { FavoriteButton } from './FavoriteButton';
import { ProductCardCompareToggle } from './ProductCardCompareToggle';
import { cn } from '@/utils/cn';

interface ProductCardProps {
  product: ProductWithRelations;
  /** Total number of active variants for this product */
  variantCount?: number;
  className?: string;
}

/**
 * ProductCard — Pure-White Editorial Jet Black canonical product card.
 * Compact & responsive across 360px mobile 2-col grids and desktop 4-col grids.
 */
export default function ProductCard({ product, variantCount = 0, className }: ProductCardProps) {
  const storeCount = product.store_count ?? 0;
  const lowestPrice = product.lowest_price ?? null;
  const highestPrice = product.highest_price ?? null;
  const savings =
    lowestPrice && highestPrice && highestPrice > lowestPrice
      ? highestPrice - lowestPrice
      : 0;
  const hasMeaningfulSavings = savings >= 100;
  const isTvCategory =
    product.category?.slug === 'tvs' ||
    product.category?.name?.toLowerCase() === 'tvs';
  const variantUnitLabel = isTvCategory ? 'sizes' : 'configs';

  return (
    <Link
      href={`/products/${product.slug}`}
      className={cn(
        'group flex flex-col rounded-xl sm:rounded-2xl border border-[#E7E5E4] bg-white p-2.5 sm:p-3.5 min-w-0',
        'hover:border-[#D6D3D1] hover:shadow-[0_12px_32px_-12px_rgba(17,17,17,0.12)] hover:-translate-y-0.5',
        'transition-all duration-200',
        className
      )}
      aria-label={`View prices for ${product.name}`}
    >
      {/* Top studio image stage */}
      <div className="relative w-full aspect-square sm:aspect-[4/3] rounded-xl sm:rounded-2xl bg-[#F5F5F4] overflow-hidden p-2.5 sm:p-4">
        <ProductImage
          product={product}
          variant={null}
          fallbackImages={product.fallback_images}
          fill
          className="object-contain p-2 sm:p-3 mix-blend-multiply group-hover:scale-[1.03] transition-transform duration-300"
        />
        <div className="absolute top-2 left-2 sm:top-2.5 sm:left-2.5 z-10">
          <ProductCardCompareToggle
            product={{
              id: product.id,
              slug: product.slug,
              name: product.name,
              image_url: product.image_url,
              brand: product.brand,
            }}
          />
        </div>
        <div className="absolute top-2 right-2 sm:top-2.5 sm:right-2.5 z-10">
          <FavoriteButton
            variantId={product.default_variant_id}
            className="w-7 h-7 sm:w-8 sm:h-8"
          />
        </div>
      </div>

      {/* Content */}
      <div className="flex flex-col flex-1 pt-2.5 sm:pt-3.5 min-w-0">
        {/* Row 1: Brand + Store Pill */}
        <div className="h-5 sm:h-6 flex items-center justify-between gap-1.5 min-w-0">
          <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-[#78716C] truncate min-w-0">
            {product.brand?.name || product.category?.name || 'Verified'}
          </span>
          {storeCount > 1 ? (
            <span className="inline-flex items-center px-1.5 sm:px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/15 tabular-nums whitespace-nowrap shrink-0">
              {storeCount} Stores
            </span>
          ) : storeCount === 1 ? (
            <span className="inline-flex items-center px-1.5 sm:px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-medium bg-[#F5F5F4] text-[#78716C] tabular-nums whitespace-nowrap shrink-0">
              1 Store
            </span>
          ) : null}
        </div>

        {/* Row 2: Product title */}
        <h3
          className="mt-1 sm:mt-1.5 font-sans font-semibold text-[13px] sm:text-[15px] leading-snug text-[#111111] line-clamp-2 min-h-[36px] sm:min-h-[42px]"
          title={product.name}
        >
          {product.name}
        </h3>

        {/* Row 3: Price & savings / configs cue */}
        <div className="mt-auto pt-2 sm:pt-3 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 border-t border-[#F5F5F4] min-w-0">
          {lowestPrice ? (
            <span className="font-price font-bold text-sm sm:text-base lg:text-lg text-[#111111] tracking-tight tabular-nums whitespace-nowrap">
              {variantCount > 1 && (
                <span className="text-[10px] sm:text-xs font-medium text-[#78716C] mr-1">From</span>
              )}
              Rs. {lowestPrice.toLocaleString('en-PK')}
            </span>
          ) : (
            <span className="text-xs sm:text-sm font-medium text-[#78716C]">Out of stock</span>
          )}

          {hasMeaningfulSavings ? (
            <span className="inline-flex items-center px-1.5 sm:px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold bg-[#F0FDF4] text-[#16A34A] tabular-nums whitespace-nowrap shrink-0">
              Save Rs. {savings.toLocaleString('en-PK')}
            </span>
          ) : variantCount > 1 ? (
            <span className="inline-flex items-center px-1.5 sm:px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-medium bg-[#F5F5F4] text-[#57534E] tabular-nums whitespace-nowrap shrink-0">
              {variantCount} {variantUnitLabel}
            </span>
          ) : (
            <span className="text-[11px] sm:text-xs font-medium text-[#78716C] group-hover:text-[#111111] transition-colors whitespace-nowrap shrink-0">
              Compare &rarr;
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}
