import React from 'react';
import { Clock, ExternalLink, Tag } from 'lucide-react';
import { cn } from '@/utils/cn';
import { safeExternalUrl } from '@/utils/url';

import { formatRelativeFreshness } from '@pakprice/shared';

interface StoreOfferCardProps {
  storeName: string;
  storeLogo?: string | null;
  price: number;
  originalPrice?: number | null;
  discountPercent?: number | null;
  shippingFee?: number;
  couponDiscount?: number;
  bankDiscount?: number;
  finalPrice?: number;
  inStock: boolean;
  productUrl: string;
  lastScrapedAt: string;
  /** When true, marks the cheapest fresh in-stock offer row. */
  isLowest?: boolean;
  /** Lowest eligible in-stock price for rendering honest +Rs. X diff. */
  lowestInStockPrice?: number | null;
  /** True when updated client-side during the current page session. */
  isLiveJustNow?: boolean;
  /** Hydrated client clock timestamp to avoid SSR vs client hydration mismatch. */
  hydratedNowMs?: number | null;
}

/**
 * Pure-White Editorial StoreOfferCard — renders a single crisp hairline-divided
 * store offer row inside the unified Compare Store Offers container.
 */
export function StoreOfferCard({
  storeName,
  storeLogo,
  price,
  originalPrice,
  discountPercent,
  shippingFee = 0,
  finalPrice,
  inStock,
  productUrl,
  lastScrapedAt,
  isLowest = false,
  lowestInStockPrice = null,
  isLiveJustNow = false,
  hydratedNowMs = null,
}: StoreOfferCardProps) {
  const isStale =
    hydratedNowMs !== null && lastScrapedAt
      ? hydratedNowMs - new Date(lastScrapedAt).getTime() > 72 * 60 * 60 * 1000
      : false;

  const exactTimestamp = lastScrapedAt
    ? new Date(lastScrapedAt).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'Asia/Karachi',
      })
    : '';
  const relativeFreshness =
    hydratedNowMs !== null ? formatRelativeFreshness(lastScrapedAt, hydratedNowMs) : '';
  const safeHref = safeExternalUrl(productUrl);

  const showLowestBadge = isLowest && inStock && !isStale;
  const priceDiff =
    inStock && lowestInStockPrice !== null && lowestInStockPrice > 0 && price > lowestInStockPrice
      ? price - lowestInStockPrice
      : 0;

  const shippingLabel =
    shippingFee === 0 ? 'Free Shipping' : `+ Rs. ${shippingFee.toLocaleString('en-PK')} Shipping`;

  return (
    <div
      className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto] sm:flex sm:items-center sm:justify-between gap-x-3 gap-y-3 px-4 sm:px-6 py-4 transition-colors',
        showLowestBadge ? 'bg-[#F0FDF4]/35' : 'bg-white hover:bg-[#FAFAFA]'
      )}
    >
      {/* Left: Store Name, Lowest Pill & 1-Line Status */}
      <div className="flex items-center gap-3 sm:gap-3.5 min-w-0 sm:flex-1">
        <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl border border-[#E7E5E4] bg-[#F5F5F4] flex items-center justify-center p-1.5 shrink-0">
          {storeLogo ? (
            <img src={storeLogo} alt={storeName} referrerPolicy="no-referrer" className="max-w-full max-h-full object-contain" />
          ) : (
            <span className="font-display text-xs font-bold uppercase text-[#111111]">
              {storeName.slice(0, 2)}
            </span>
          )}
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
            <span className="font-display font-bold text-sm sm:text-[15px] text-[#111111] truncate">
              {storeName}
            </span>
            {showLowestBadge && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#F0FDF4] text-[#15803D] border border-[#BBF7D0] text-[10px] sm:text-[11px] font-semibold whitespace-nowrap">
                Lowest Price
              </span>
            )}
            {discountPercent && discountPercent > 0 ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#D97706] text-[10px] font-bold uppercase whitespace-nowrap">
                <Tag className="w-2.5 h-2.5" />
                {discountPercent}% OFF
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs text-[#78716C] mt-0.5">
            <span
              className={cn(
                'font-medium',
                inStock && !isStale
                  ? 'text-[#16A34A]'
                  : isStale
                    ? 'text-[#D97706]'
                    : 'text-rose-600'
              )}
            >
              {inStock ? (isStale ? 'In Stock (Stale >72h)' : 'In Stock') : 'Out of Stock'}
            </span>
            <span>&middot;</span>
            <span>{shippingLabel}</span>
            {isLiveJustNow ? (
              <span
                className="inline-flex items-center gap-1 whitespace-nowrap font-semibold text-[#15803D]"
                title={exactTimestamp}
              >
                <span>&middot;</span>
                <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" aria-hidden="true" />
                Live &middot; Just now
              </span>
            ) : relativeFreshness ? (
              <span
                className="hidden sm:inline-flex items-center gap-1 whitespace-nowrap"
                title={exactTimestamp}
              >
                <span>&middot;</span>
                <Clock className="w-3 h-3" />
                {relativeFreshness}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* Price (Row 1 right on mobile, inline on desktop) */}
      <div className="text-right shrink-0">
        <div className="flex items-baseline gap-2 justify-end">
          <span className="font-price text-base sm:text-xl font-extrabold text-[#111111] tabular-nums whitespace-nowrap">
            Rs. {price.toLocaleString('en-PK')}
          </span>
        </div>
        {priceDiff > 0 && (
          <span className="block text-[11px] font-medium text-[#78716C] font-price tabular-nums whitespace-nowrap">
            +Rs. {priceDiff.toLocaleString('en-PK')}
          </span>
        )}
        {originalPrice && originalPrice > price && (
          <span className="block text-[11px] text-[#78716C] line-through font-price tabular-nums">
            Rs. {originalPrice.toLocaleString('en-PK')}
          </span>
        )}
        {finalPrice && finalPrice < price && (
          <span className="block text-[11px] text-[#15803D] font-semibold font-price tabular-nums">
            Est. Final: Rs. {finalPrice.toLocaleString('en-PK')}
          </span>
        )}
      </div>

      {/* CTA Button (Full-width bottom row on mobile, inline on desktop) */}
      <div className="col-span-2 sm:col-span-1 shrink-0 sm:ml-2">
        {safeHref ? (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={!inStock}
            className={cn(
              'inline-flex items-center justify-center gap-1.5 w-full sm:w-auto rounded-xl sm:rounded-lg px-4 h-11 sm:h-9 text-xs font-semibold transition-colors whitespace-nowrap',
              !inStock && 'pointer-events-none opacity-50',
              showLowestBadge
                ? 'bg-[#059669] hover:bg-[#047857] text-white'
                : 'bg-[#F4F4F5] text-[#111111] hover:bg-[#111111] hover:text-white'
            )}
          >
            <span>View at {storeName}</span>
            <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </a>
        ) : (
          <span
            aria-disabled="true"
            className="inline-flex items-center justify-center gap-1.5 w-full sm:w-auto rounded-xl sm:rounded-lg px-4 h-11 sm:h-9 text-xs font-semibold whitespace-nowrap bg-[#F4F4F5] text-[#78716C] opacity-60"
          >
            <span>Link unavailable</span>
          </span>
        )}
      </div>
    </div>
  );
}
