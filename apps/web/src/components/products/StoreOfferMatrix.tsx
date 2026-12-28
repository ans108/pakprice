import React from 'react';
import { ExternalLink } from 'lucide-react';
import { StoreOfferCard } from './StoreOfferCard';
import { safeExternalUrl } from '@/utils/url';
import {
  CONFIGURED_STORES,
  ConfiguredStoreDefinition,
} from '@pakprice/shared';

export type ConfiguredStoreMeta = ConfiguredStoreDefinition;
export const ALL_CONFIGURED_STORES = CONFIGURED_STORES;

interface StoreOfferMatrixProps {
  selectedVariant: any;
  productName?: string;
  categorySlug?: string;
  lowestPrice: number | null;
  isCheckingLive?: boolean;
  liveUpdatedPriceIds?: Set<string>;
  hydratedNowMs?: number | null;
}

/**
 * Generates direct search link for each of the 5 core monitored stores
 */
export function getStoreSearchUrl(storeSlug: string, productName: string): string {
  const cleaned = (productName || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(Dual\s*Sim|Official\s*Warranty|Pin\s*Pack|PTA\s*Approved|Non\s*PTA|Global\s*Version|Box\s*Pack|1\s*Year\s*Warranty)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const q = encodeURIComponent(cleaned || productName);

  switch (storeSlug) {
    case 'priceoye':
      return `https://priceoye.pk/search?q=${q}`;
    case 'telemart':
      return `https://www.telemart.pk/search?q=${q}`;
    case 'shophive':
      return `https://www.shophive.com/catalogsearch/result/?q=${q}`;
    case 'naheed':
      return `https://www.naheed.pk/catalogsearch/result/?q=${q}`;
    case 'al-fatah':
    case 'alfatah':
      return `https://www.alfatah.com.pk/?s=${q}&post_type=product`;
    default:
      return `https://www.google.com/search?q=${encodeURIComponent(`${storeSlug} ${cleaned}`)}`;
  }
}

export function StoreOfferMatrix({
  selectedVariant,
  productName = '',
  lowestPrice,
  isCheckingLive = false,
  liveUpdatedPriceIds,
  hydratedNowMs = null,
}: StoreOfferMatrixProps) {
  const prices: any[] = selectedVariant?.prices || [];

  const storeStatuses = CONFIGURED_STORES.map((store) => {
    const priceRow = prices.find(
      (p) =>
        (p.store_id && p.store?.slug === store.slug) ||
        (p.store?.name && p.store.name.toLowerCase() === store.name.toLowerCase()) ||
        p.store_slug === store.slug ||
        (p.product_url && p.product_url.toLowerCase().includes(store.slug))
    );

    if (priceRow && typeof priceRow.price === 'number' && priceRow.price > 0) {
      if (!priceRow.in_stock) {
        return {
          store,
          status: 'out_of_stock' as const,
          priceRow,
          searchUrl: priceRow.product_url || getStoreSearchUrl(store.slug, productName),
        };
      }

      const isStale =
        hydratedNowMs !== null && priceRow.last_scraped_at
          ? hydratedNowMs - new Date(priceRow.last_scraped_at).getTime() > 72 * 60 * 60 * 1000
          : false;

      return {
        store,
        status: isStale ? ('stale' as const) : ('verified' as const),
        priceRow,
        searchUrl: priceRow.product_url || getStoreSearchUrl(store.slug, productName),
      };
    }

    return {
      store,
      status: 'no_listing' as const,
      priceRow: null,
      searchUrl: getStoreSearchUrl(store.slug, productName),
    };
  });

  const activeOffers = storeStatuses
    .filter((s) => s.priceRow !== null)
    .sort((a, b) => {
      const order = { verified: 0, stale: 1, out_of_stock: 2, no_listing: 3 };
      const diff = order[a.status] - order[b.status];
      if (diff !== 0) return diff;
      return (a.priceRow?.price || 0) - (b.priceRow?.price || 0);
    });

  const unavailableStores = storeStatuses.filter((s) => s.priceRow === null);
  const inStockCount = activeOffers.filter((s) => s.priceRow?.in_stock).length;

  return (
    <div
      data-testid="available-offers-section"
      className="rounded-2xl border border-[#E7E5E4] bg-white overflow-hidden"
    >
      {/* Card Header */}
      <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <h2 className="font-display text-base sm:text-lg font-bold text-[#111111] truncate">
            Compare Store Offers
          </h2>
          {isCheckingLive && (
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#F0FDF4] border border-[#BBF7D0] text-[11px] font-medium text-[#15803D] whitespace-nowrap shrink-0"
              role="status"
              aria-live="polite"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A] animate-pulse" aria-hidden="true" />
              Checking live prices...
            </span>
          )}
        </div>
        <span className="text-xs font-medium text-[#78716C] font-price tabular-nums shrink-0">
          {activeOffers.length > 0
            ? inStockCount < activeOffers.length
              ? `${activeOffers.length} ${activeOffers.length === 1 ? 'store' : 'stores'} (${inStockCount} in stock)`
              : `${activeOffers.length} ${activeOffers.length === 1 ? 'verified store' : 'verified stores'}`
            : '0 store offers'}
        </span>
      </div>

      {/* Hairline-Divided Offer Rows */}
      {activeOffers.length > 0 ? (
        <div className="divide-y divide-[#F1F5F9]">
          {activeOffers.map(({ store, status, priceRow }) => {
            const isLowest =
              status === 'verified' &&
              lowestPrice !== null &&
              priceRow.price === lowestPrice;

            return (
              <StoreOfferCard
                key={priceRow.id || store.slug}
                storeName={priceRow.store?.name || store.name}
                storeLogo={priceRow.store?.logo_url || store.logo_url}
                price={priceRow.price}
                originalPrice={priceRow.original_price}
                discountPercent={priceRow.discount_percent}
                shippingFee={priceRow.shipping_fee ?? 0}
                couponDiscount={priceRow.coupon_discount ?? 0}
                bankDiscount={priceRow.bank_discount ?? 0}
                finalPrice={priceRow.final_price ?? priceRow.price}
                inStock={priceRow.in_stock}
                productUrl={priceRow.product_url || ''}
                lastScrapedAt={priceRow.last_scraped_at || ''}
                isLowest={isLowest}
                lowestInStockPrice={lowestPrice}
                isLiveJustNow={Boolean(priceRow.id && liveUpdatedPriceIds?.has(priceRow.id))}
                hydratedNowMs={hydratedNowMs}
              />
            );
          })}
        </div>
      ) : (
        <div className="p-6 text-center">
          <p className="font-semibold text-[#111111] text-sm">Currently unavailable</p>
          <p className="text-xs text-[#78716C] mt-1">
            No active offers are currently listed across the 5 core stores for this configuration.
          </p>
        </div>
      )}

      {/* Honest Muted Footer for Other Monitored Stores */}
      {unavailableStores.length > 0 && (
        <div className="px-4 sm:px-6 py-3.5 bg-[#FAFAFA] border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2.5">
          <span className="text-xs text-[#78716C]">
            Not listed at remaining tracked stores:
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {unavailableStores.map(({ store, searchUrl }) => {
              const safeSearchHref = safeExternalUrl(searchUrl) || '#';
              return (
                <a
                  key={store.slug}
                  href={safeSearchHref}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="inline-flex items-center gap-1 px-3 py-1.5 sm:px-2.5 sm:py-1 rounded-full border border-[#E7E5E4] bg-white text-[11px] font-medium text-[#57534E] hover:text-[#111111] hover:border-[#111111]/40 transition-colors"
                >
                  <span>{store.name}</span>
                  <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
                </a>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export default StoreOfferMatrix;
