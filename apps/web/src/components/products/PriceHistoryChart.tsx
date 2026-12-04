'use client';

import React, { useMemo } from 'react';
import { Store, ExternalLink } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface PriceHistoryChartProps {
  productSlug?: string;
  variantId?: string;
  prices?: any[];
  productName?: string;
}

/**
 * Pure-White Editorial 2-Column Price Intelligence & Store Comparison Card.
 */
export function PriceHistoryChart({
  prices = [],
  productName = 'Product',
}: PriceHistoryChartProps) {
  const activeOffers = useMemo(() => {
    if (!Array.isArray(prices) || prices.length === 0) return [];
    return prices
      .filter((p) => p && p.in_stock && typeof p.price === 'number' && p.price > 0)
      .map((p) => {
        const storeName = p.store?.name || p.store_name || p.store?.slug || 'Verified Store';
        const isStale = p.last_scraped_at
          ? Date.now() - new Date(p.last_scraped_at).getTime() > 72 * 60 * 60 * 1000
          : false;

        return {
          id: p.id,
          storeName,
          price: p.price as number,
          originalPrice: p.original_price && p.original_price > p.price ? p.original_price : null,
          productUrl: p.product_url || '',
          lastScrapedAt: p.last_scraped_at || '',
          isStale,
        };
      })
      .sort((a, b) => a.price - b.price);
  }, [prices]);

  const stats = useMemo(() => {
    if (activeOffers.length === 0) return null;

    const pricesList = activeOffers.map((o) => o.price);
    const lowest = pricesList[0];
    const highestListed = pricesList[pricesList.length - 1];

    const mrpCandidates = activeOffers
      .map((o) => o.originalPrice)
      .filter((p): p is number => typeof p === 'number' && p > lowest);
    const highest = mrpCandidates.length > 0 ? Math.max(...mrpCandidates, highestListed) : highestListed;

    const avg = Math.round(pricesList.reduce((acc, p) => acc + p, 0) / pricesList.length);
    const winningStore = activeOffers[0].storeName;
    const storeCount = new Set(activeOffers.map((o) => o.storeName.toLowerCase())).size;

    const savingsRs = Math.max(0, highest - lowest);
    const savingsPct = highest > 0 ? Math.round((savingsRs / highest) * 100) : 0;

    let badgeText = 'Lowest Verified Price';
    let summary = `Currently available across ${storeCount} verified ${storeCount === 1 ? 'store' : 'stores'} for ${productName}.`;
    if (savingsRs > 0) {
      badgeText = savingsPct >= 10 ? `Save ${savingsPct}% vs Highest` : `Save Rs. ${savingsRs.toLocaleString('en-PK')}`;
      summary = `${winningStore} leads at Rs. ${lowest.toLocaleString('en-PK')} — up to Rs. ${savingsRs.toLocaleString('en-PK')} below highest market offer.`;
    }

    const span = Math.max(1, highest - lowest);
    const avgPct = Math.min(92, Math.max(8, Math.round(((avg - lowest) / span) * 100)));

    return {
      lowest,
      average: avg,
      highest,
      winningStore,
      storeCount,
      savingsRs,
      badgeText,
      summary,
      avgPct,
    };
  }, [activeOffers, productName]);

  if (!stats || activeOffers.length === 0) {
    return (
      <div className="rounded-2xl border border-[#E7E5E4] bg-white p-7 text-center">
        <Store className="w-7 h-7 text-[#78716C] mx-auto mb-2.5" />
        <h3 className="font-display text-sm font-bold text-[#111111]">Price Intelligence</h3>
        <p className="text-xs text-[#78716C] mt-1 max-w-md mx-auto">
          Store spread and comparison analytics will appear once active stock offers are recorded for this variant.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-[#E7E5E4] bg-white p-6 grid grid-cols-1 lg:grid-cols-2 gap-8">
      {/* ── Left Column: Price Intelligence ───────────────────── */}
      <div className="flex flex-col justify-between gap-6">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-[#111111]">
              Price Intelligence
            </h2>
            <span className="inline-flex items-center px-3 py-1 rounded-full bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D] text-xs font-semibold font-price tabular-nums">
              {stats.badgeText}
            </span>
          </div>

          <p className="text-sm text-[#57534E] leading-relaxed">
            {stats.summary}
          </p>

          {/* Minimal Price Spread Visual */}
          <div className="pt-2 space-y-2.5">
            <div className="relative w-full h-2 rounded-full bg-[#F5F5F4] overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#16A34A] via-[#111111] to-[#D97706]"
                style={{ width: '100%' }}
              />
            </div>

            <div className="grid grid-cols-3 gap-3 pt-1">
              <div className="rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] p-3">
                <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#15803D]">
                  Low
                </span>
                <span className="font-price text-sm sm:text-base font-extrabold text-[#111111] tabular-nums block mt-0.5">
                  Rs. {stats.lowest.toLocaleString('en-PK')}
                </span>
              </div>
              <div className="rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] p-3">
                <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">
                  Average
                </span>
                <span className="font-price text-sm sm:text-base font-extrabold text-[#111111] tabular-nums block mt-0.5">
                  Rs. {stats.average.toLocaleString('en-PK')}
                </span>
              </div>
              <div className="rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] p-3">
                <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">
                  High
                </span>
                <span className="font-price text-sm sm:text-base font-extrabold text-[#111111] tabular-nums block mt-0.5">
                  Rs. {stats.highest.toLocaleString('en-PK')}
                </span>
              </div>
            </div>
          </div>
        </div>

        <p className="text-xs text-[#78716C] border-t border-[#F1F5F9] pt-4">
          Verified against active retail listings across Pakistan&apos;s top stores. Click any store link to verify availability before checkout.
        </p>
      </div>

      {/* ── Right Column: Hairline-Divided Store Comparison Table ─ */}
      <div className="lg:border-l lg:border-[#F1F5F9] lg:pl-8">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-lg font-bold text-[#111111]">
            Store Comparison
          </h2>
          <span className="text-xs text-[#78716C] font-price tabular-nums">
            {activeOffers.length} {activeOffers.length === 1 ? 'store' : 'stores'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-[#E7E5E4] text-[11px] font-semibold uppercase tracking-wider text-[#78716C]">
                <th className="pb-2.5 pr-3 font-semibold">Store</th>
                <th className="pb-2.5 px-3 font-semibold">Stock</th>
                <th className="pb-2.5 px-3 font-semibold">vs. Lowest</th>
                <th className="pb-2.5 px-3 font-semibold">Verified</th>
                <th className="pb-2.5 pl-3 text-right font-semibold">Price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {activeOffers.map((offer, idx) => {
                const isLowest = idx === 0;
                const delta = offer.price - stats.lowest;
                const verifiedDate = offer.lastScrapedAt
                  ? new Date(offer.lastScrapedAt).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                    })
                  : 'Today';

                return (
                  <tr key={offer.id || idx} className="hover:bg-[#FAFAFA] transition-colors">
                    <td className="py-3 pr-3 font-semibold text-[#111111] whitespace-nowrap">
                      {offer.productUrl ? (
                        <a
                          href={offer.productUrl}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          className="inline-flex items-center gap-1 hover:underline"
                        >
                          <span>{offer.storeName}</span>
                          <ExternalLink className="w-3 h-3 text-[#78716C]" aria-hidden="true" />
                        </a>
                      ) : (
                        offer.storeName
                      )}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span
                        className={cn(
                          'text-xs font-medium',
                          offer.isStale ? 'text-[#D97706]' : 'text-[#16A34A]'
                        )}
                      >
                        {offer.isStale ? 'Stale' : 'In Stock'}
                      </span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap font-price tabular-nums">
                      {isLowest ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#F0FDF4] text-[#15803D] text-[11px] font-semibold">
                          Lowest
                        </span>
                      ) : (
                        <span className="text-xs text-[#78716C]">
                          +Rs. {delta.toLocaleString('en-PK')}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-xs text-[#78716C] whitespace-nowrap">
                      {verifiedDate}
                    </td>
                    <td className="py-3 pl-3 text-right font-price font-bold text-[#111111] tabular-nums whitespace-nowrap">
                      Rs. {offer.price.toLocaleString('en-PK')}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default PriceHistoryChart;
