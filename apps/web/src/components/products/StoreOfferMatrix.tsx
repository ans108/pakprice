import React from 'react';
import {
  Store,
  CheckCircle2,
  ExternalLink,
} from 'lucide-react';
import { StoreOfferCard } from './StoreOfferCard';
import { cn } from '@/utils/cn';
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
}: StoreOfferMatrixProps) {
  const prices: any[] = selectedVariant?.prices || [];

  // Match all 5 core configured stores into one of 3 honest states
  const storeStatuses = CONFIGURED_STORES.map((store) => {
    const priceRow = prices.find(
      (p) =>
        (p.store_id && p.store?.slug === store.slug) ||
        (p.store?.name && p.store.name.toLowerCase() === store.name.toLowerCase()) ||
        p.store_slug === store.slug ||
        (p.product_url && p.product_url.toLowerCase().includes(store.slug))
    );

    // State 1 — Product Is Available & Verified (genuine price row in DB)
    if (priceRow && typeof priceRow.price === 'number' && priceRow.price > 0 && priceRow.in_stock) {
      const isStale = priceRow.last_scraped_at
        ? Date.now() - new Date(priceRow.last_scraped_at).getTime() > 72 * 60 * 60 * 1000
        : false;

      return {
        store,
        status: isStale ? ('stale' as const) : ('verified' as const),
        statusLabel: isStale ? 'Stale Offer' : 'Verified Offer',
        subtext: isStale ? `Last verified Rs. ${priceRow.price.toLocaleString()}` : 'Direct in-stock offer',
        buttonLabel: 'Verified Offer ↗',
        priceRow,
        isStale,
        searchUrl: priceRow.product_url || getStoreSearchUrl(store.slug, productName),
      };
    }

    // State 2 — Store Was Checked & Product Is Not Available in That Store (no_listing)
    return {
      store,
      status: 'no_listing' as const,
      statusLabel: 'Not Available',
      subtext: 'Product not available in this store',
      buttonLabel: 'Manual Search ↗',
      priceRow: null,
      isStale: false,
      searchUrl: getStoreSearchUrl(store.slug, productName),
    };
  });

  // Active offers for top price comparison cards
  const activeOffers = storeStatuses
    .filter((s) => s.priceRow !== null)
    .sort((a, b) => {
      const order = { verified: 0, stale: 1, no_listing: 2, search_restricted: 3 };
      const diff = (order[a.status] || 0) - (order[b.status] || 0);
      if (diff !== 0) return diff;
      return (a.priceRow?.price || 0) - (b.priceRow?.price || 0);
    });

  const verifiedCount = storeStatuses.filter((s) => s.priceRow !== null).length;
  const totalOffersCount = activeOffers.length;

  return (
    <div className="flex flex-col gap-6">
      {/* ── Active Offers Section ──────────────────────────────── */}
      <div data-testid="available-offers-section">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-foreground">Available Offers</h2>
            <span className="text-xs text-muted-foreground font-normal">
              ({totalOffersCount} {totalOffersCount === 1 ? 'store offer' : 'store offers'})
            </span>
          </div>

          {verifiedCount >= 2 && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold">
              <CheckCircle2 className="w-3 h-3" />
              Multi-store verified · {verifiedCount} stores
            </span>
          )}
        </div>

        {activeOffers.length > 0 ? (
          <div className="flex flex-col gap-3">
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
                />
              );
            })}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border bg-muted/20 p-5 text-center">
            <p className="font-semibold text-foreground text-sm">Currently unavailable</p>
            <p className="text-xs text-muted-foreground mt-1">
              We couldn&apos;t find any active offers for this configuration across verified stores.
            </p>
          </div>
        )}
      </div>

      {/* ── 5 Core Monitored Stores Coverage Bar ───────────────────── */}
      <div className="rounded-2xl border border-border bg-card/60 p-4">
        <div className="flex items-center justify-between pb-3 border-b border-border/60 mb-3">
          <div className="flex items-center gap-2">
            <Store className="w-4 h-4 text-primary" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">
              5 Core Stores Coverage Status
            </h3>
          </div>
          <span className="text-[11px] text-muted-foreground font-semibold">
            {verifiedCount} Direct {verifiedCount === 1 ? 'Price' : 'Prices'} · {CONFIGURED_STORES.length - verifiedCount} Monitored / Manual
          </span>
        </div>

        {/* 2-Column Spacious Grid — Zero Name Truncation */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {storeStatuses.map(({ store, status, subtext, priceRow, searchUrl }) => {
            const isVerified = status === 'verified';
            const isStale = status === 'stale';
            const hasDirectOffer = Boolean(priceRow && priceRow.price > 0);

            return (
              <a
                key={store.slug}
                href={searchUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                title={hasDirectOffer ? `View offer on ${store.name}` : `Check live search on ${store.name}`}
                className={cn(
                  'group flex items-center justify-between p-3 rounded-xl border transition-all text-xs cursor-pointer',
                  isVerified
                    ? 'border-emerald-500/30 bg-emerald-500/5 hover:border-emerald-500/60 hover:bg-emerald-500/10'
                    : isStale
                      ? 'border-amber-500/30 bg-amber-500/5 hover:border-amber-500/50 hover:bg-amber-500/10'
                      : 'border-border/50 bg-background/50 hover:border-primary/40 hover:bg-muted/20 text-muted-foreground'
                )}
              >
                {/* Store Name & Logo Badge */}
                <div className="flex items-center gap-2.5 min-w-0 flex-1 pr-2">
                  <div
                    className={cn(
                      'w-7 h-7 rounded-lg flex items-center justify-center text-[10px] font-bold shrink-0 uppercase tracking-tight',
                      isVerified
                        ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-400'
                        : isStale
                          ? 'bg-amber-500/20 text-amber-700 dark:text-amber-400'
                          : 'bg-muted text-muted-foreground group-hover:bg-primary/10 group-hover:text-primary transition-colors'
                    )}
                  >
                    {store.name.slice(0, 2)}
                  </div>
                  <div className="flex flex-col min-w-0">
                    <span className={cn(
                      'font-semibold text-xs truncate',
                      isVerified ? 'text-foreground font-bold' : 'text-foreground/90 group-hover:text-primary transition-colors'
                    )}>
                      {store.name}
                    </span>
                    <span
                      className="text-[10px] text-muted-foreground/80 truncate"
                      title={hasDirectOffer ? 'Direct in-stock offer' : subtext}
                    >
                      {hasDirectOffer ? 'Direct in-stock offer' : subtext}
                    </span>
                  </div>
                </div>

                {/* Right Badge / Action */}
                <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap ml-2">
                  {hasDirectOffer ? (
                    <div className="text-right">
                      <span className={cn(
                        'font-bold text-xs block leading-tight',
                        isVerified ? 'text-emerald-600 dark:text-emerald-400 font-extrabold' : 'text-amber-600'
                      )}>
                        Rs. {priceRow.price.toLocaleString()}
                      </span>
                      <span className="text-[9px] text-muted-foreground font-medium flex items-center justify-end gap-0.5">
                        Verified Offer
                        <ExternalLink className="w-2.5 h-2.5 text-muted-foreground/60 group-hover:text-primary transition-colors" />
                      </span>
                    </div>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-muted/50 group-hover:bg-muted text-[11px] font-medium text-muted-foreground group-hover:text-foreground border border-border/40 transition-all shrink-0 whitespace-nowrap">
                      Manual Search ↗
                    </span>
                  )}
                </div>
              </a>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default StoreOfferMatrix;
