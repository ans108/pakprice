import React from 'react';
import { Clock, ExternalLink, Tag } from 'lucide-react';
import { cn } from '@/utils/cn';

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
}: StoreOfferCardProps) {
  const isStale = lastScrapedAt
    ? Date.now() - new Date(lastScrapedAt).getTime() > 72 * 60 * 60 * 1000
    : true;

  const timeAgo = lastScrapedAt
    ? new Date(lastScrapedAt).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '';

  const showLowestBadge = isLowest && inStock && !isStale;

  const shippingLabel =
    shippingFee === 0 ? 'Free Shipping' : `+ Rs. ${shippingFee.toLocaleString('en-PK')} Shipping`;

  return (
    <div
      className={cn(
        'flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 sm:px-6 py-4 transition-colors',
        showLowestBadge ? 'bg-[#F0FDF4]/35' : 'bg-white hover:bg-[#FAFAFA]'
      )}
    >
      {/* Left: Store Name, Lowest Pill & 1-Line Status */}
      <div className="flex items-center gap-3.5 min-w-0">
        <div className="w-10 h-10 rounded-xl border border-[#E7E5E4] bg-[#F5F5F4] flex items-center justify-center p-1.5 shrink-0">
          {storeLogo ? (
            <img src={storeLogo} alt={storeName} className="max-w-full max-h-full object-contain" />
          ) : (
            <span className="font-display text-xs font-bold uppercase text-[#111111]">
              {storeName.slice(0, 2)}
            </span>
          )}
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-display font-bold text-sm sm:text-[15px] text-[#111111]">
              {storeName}
            </span>
            {showLowestBadge && (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#F0FDF4] text-[#15803D] border border-[#BBF7D0] text-[11px] font-semibold">
                Lowest Price
              </span>
            )}
            {discountPercent && discountPercent > 0 ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#D97706] text-[10px] font-bold uppercase">
                <Tag className="w-2.5 h-2.5" />
                {discountPercent}% OFF
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#78716C] mt-0.5">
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
            {timeAgo && (
              <>
                <span className="hidden sm:inline">&middot;</span>
                <span className="hidden sm:inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  {timeAgo}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Right: Bold Tabular PKR Price + CTA */}
      <div className="flex items-center justify-between sm:justify-end gap-4 sm:gap-5 shrink-0">
        <div className="text-left sm:text-right">
          <div className="flex items-baseline gap-2 sm:justify-end">
            <span className="font-price text-lg sm:text-xl font-extrabold text-[#111111] tabular-nums whitespace-nowrap">
              Rs. {price.toLocaleString('en-PK')}
            </span>
          </div>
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

        <a
          href={productUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-disabled={!inStock}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-lg px-4 h-9 text-xs font-semibold transition-colors whitespace-nowrap shrink-0',
            !inStock && 'pointer-events-none opacity-50',
            showLowestBadge
              ? 'bg-[#059669] hover:bg-[#047857] text-white'
              : 'bg-[#F4F4F5] text-[#111111] hover:bg-[#111111] hover:text-white'
          )}
        >
          <span>View at {storeName}</span>
          <ExternalLink className="w-3 h-3" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}
