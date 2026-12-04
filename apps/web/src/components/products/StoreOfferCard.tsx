import React from 'react';
import { ExternalLink, Clock, Tag, Trophy } from 'lucide-react';
import { Button } from '@/components/ui/button';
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
  /** When true, renders a green highlight border and "Best Deal" chip — marks the cheapest in-stock offer. */
  isLowest?: boolean;
}

export function StoreOfferCard({
  storeName,
  storeLogo,
  price,
  originalPrice,
  discountPercent,
  shippingFee = 0,
  couponDiscount = 0,
  bankDiscount = 0,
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
    : 'Unknown';

  // Stale offers must never be badged as lowest price
  const showLowestBadge = isLowest && inStock && !isStale;

  return (
    <div
      className={cn(
        'flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 sm:p-5 rounded-2xl border transition-all',
        showLowestBadge
          ? 'border-[#16A34A]/50 bg-[#F0FDF4]/50'
          : 'border-[#E7E5E4] bg-white hover:border-[#D6D3D1]'
      )}
    >
      <div className="flex items-center gap-4 w-full sm:w-auto">
        <div
          className={cn(
            'w-12 h-12 rounded-xl flex items-center justify-center p-1.5 shrink-0 border',
            storeLogo
              ? 'bg-white border-[#E7E5E4]'
              : 'bg-[#F5F5F4] border-[#E7E5E4] text-[#111111]'
          )}
        >
          {storeLogo ? (
            <img src={storeLogo} alt={storeName} className="max-w-full max-h-full object-contain" />
          ) : (
            <span className="font-display text-xs font-bold uppercase">{storeName.slice(0, 2)}</span>
          )}
        </div>

        <div className="flex flex-col">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-display font-bold text-sm text-[#111111]">{storeName}</span>
            {showLowestBadge && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/20 text-[11px] font-semibold">
                <Trophy className="w-3 h-3" />
                Lowest Price
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-[#78716C] mt-1">
            <span
              className={cn(
                'flex items-center gap-1.5 font-medium',
                inStock && !isStale
                  ? 'text-[#16A34A]'
                  : isStale
                    ? 'text-[#D97706]'
                    : 'text-rose-600'
              )}
            >
              <span
                className={cn(
                  'w-1.5 h-1.5 rounded-full',
                  inStock && !isStale
                    ? 'bg-[#16A34A]'
                    : isStale
                      ? 'bg-[#D97706]'
                      : 'bg-rose-600'
                )}
              />
              {inStock ? (isStale ? 'In Stock (Stale >72h)' : 'In Stock') : 'Out of Stock'}
            </span>
            <span>&middot;</span>
            <span className="flex items-center gap-1">
              <Clock className="w-3 h-3" />
              {timeAgo}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between w-full sm:w-auto gap-5 sm:gap-7">
        <div className="flex flex-col items-start sm:items-end">
          <div className="flex items-center gap-2">
            <span className="font-price text-xl font-extrabold text-[#111111] tabular-nums">
              Rs. {price.toLocaleString('en-PK')}
            </span>
            {discountPercent && discountPercent > 0 && (
              <span className="flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#FEF3C7] text-[#D97706] uppercase">
                <Tag className="w-2.5 h-2.5" />
                {discountPercent}% OFF
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-[#78716C] mt-0.5">
            {originalPrice && originalPrice > price && (
              <span className="line-through font-price tabular-nums">
                Rs. {originalPrice.toLocaleString('en-PK')}
              </span>
            )}
            <span>&middot;</span>
            <span className={shippingFee === 0 ? 'text-[#16A34A] font-medium' : ''}>
              {shippingFee === 0 ? 'Free Shipping' : `+ Rs. ${shippingFee} Shipping`}
            </span>
          </div>
          {finalPrice && finalPrice < price && (
            <span className="text-[11px] text-[#16A34A] font-semibold mt-0.5 font-price tabular-nums">
              Est. Final: Rs. {finalPrice.toLocaleString('en-PK')}
            </span>
          )}
        </div>

        <Button
          asChild
          size="sm"
          className="shrink-0 rounded-full bg-[#111111] text-white hover:bg-[#27272A] px-5 h-9 font-medium"
          disabled={!inStock}
        >
          <a href={productUrl} target="_blank" rel="noopener noreferrer" className="gap-1.5">
            View at {storeName}
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </Button>
      </div>
    </div>
  );
}
