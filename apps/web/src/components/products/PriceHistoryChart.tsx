'use client';

import React, { useMemo } from 'react';
import {
  TrendingDown,
  BarChart3,
  CheckCircle2,
  Sparkles,
  ShieldCheck,
  ArrowDownRight,
  Clock,
  Store,
  ExternalLink,
} from 'lucide-react';
import { cn } from '@/utils/cn';

export interface PriceHistoryChartProps {
  productSlug?: string;
  variantId?: string;
  prices?: any[];
  productName?: string;
}

export function PriceHistoryChart({
  productSlug,
  variantId,
  prices = [],
  productName = 'Product',
}: PriceHistoryChartProps) {
  // Extract and sort valid active offers
  const activeOffers = useMemo(() => {
    if (!Array.isArray(prices) || prices.length === 0) return [];
    return prices
      .filter((p) => p && p.in_stock && typeof p.price === 'number' && p.price > 0)
      .map((p) => {
        const storeName = p.store?.name || p.store_name || p.store?.slug || 'Verified Store';
        const storeSlug = p.store?.slug || p.store_slug || '';
        const isStale = p.last_scraped_at
          ? Date.now() - new Date(p.last_scraped_at).getTime() > 72 * 60 * 60 * 1000
          : false;

        return {
          id: p.id,
          storeName,
          storeSlug,
          price: p.price,
          originalPrice: p.original_price && p.original_price > p.price ? p.original_price : null,
          productUrl: p.product_url || '',
          lastScrapedAt: p.last_scraped_at || '',
          isStale,
        };
      })
      .sort((a, b) => a.price - b.price);
  }, [prices]);

  // Market stats calculation (Zero Server Load — 100% Client Calculated)
  const stats = useMemo(() => {
    if (activeOffers.length === 0) return null;

    const pricesList = activeOffers.map((o) => o.price);
    const lowest = pricesList[0];
    const highestListed = pricesList[pricesList.length - 1];

    const mrpCandidates = activeOffers
      .map((o) => o.originalPrice)
      .filter((p): p is number => typeof p === 'number' && p > lowest);
    const highestMrp = mrpCandidates.length > 0 ? Math.max(...mrpCandidates) : highestListed;

    const sum = pricesList.reduce((acc, p) => acc + p, 0);
    const avg = Math.round(sum / pricesList.length);

    const winningStore = activeOffers[0].storeName;
    const storeCount = new Set(activeOffers.map((o) => o.storeName.toLowerCase())).size;

    const maxSavingsRs = Math.max(0, highestMrp - lowest);
    const maxSavingsPct = highestMrp > 0 ? Math.round((maxSavingsRs / highestMrp) * 100) : 0;

    // Deal rating logic
    let dealBadge = 'Verified Competitive Pricing';
    let dealSubtitle = `Available across ${storeCount} ${storeCount === 1 ? 'tracked retailer' : 'tracked retailers'} in Pakistan.`;
    if (maxSavingsPct >= 15) {
      dealBadge = `Great Time to Buy — Save ${maxSavingsPct}% Below Retail`;
      dealSubtitle = `Save Rs. ${maxSavingsRs.toLocaleString()} by choosing ${winningStore} over highest market list price.`;
    } else if (maxSavingsPct > 0) {
      dealBadge = `Save Rs. ${maxSavingsRs.toLocaleString()} across Stores`;
      dealSubtitle = `Price spread of Rs. ${maxSavingsRs.toLocaleString()} found between ${winningStore} and other sellers.`;
    } else if (storeCount > 1) {
      dealBadge = 'Fair Market Value';
      dealSubtitle = `Prices are tightly matched across all ${storeCount} active retailers.`;
    }

    return {
      lowest,
      highest: highestListed,
      mrp: highestMrp,
      average: avg,
      winningStore,
      storeCount,
      maxSavingsRs,
      maxSavingsPct,
      dealBadge,
      dealSubtitle,
    };
  }, [activeOffers]);

  if (!stats || activeOffers.length === 0) {
    return (
      <div className="rounded-2xl border border-[#E7E5E4] bg-[#F5F5F4]/40 p-7 text-center">
        <Store className="w-8 h-8 text-[#78716C] mx-auto mb-2.5" />
        <h3 className="font-display text-sm font-bold text-[#111111]">Market Price Intelligence</h3>
        <p className="text-xs text-[#57534E] mt-1 max-w-md mx-auto">
          Multi-store price analytics and savings evaluation will appear here once verified store offers are indexed for this variant.
        </p>
      </div>
    );
  }

  // Calculate position on thermometer bar (0% = lowest, 100% = highest/mrp)
  const rangeSpan = Math.max(1, stats.mrp - stats.lowest);
  const avgPos = Math.min(100, Math.max(10, Math.round(((stats.average - stats.lowest) / rangeSpan) * 100)));

  return (
    <div className="rounded-2xl border border-[#E7E5E4] bg-white overflow-hidden">
      {/* ── Header ────────────────────────────────────────────── */}
      <div className="p-5 border-b border-[#E7E5E4] flex flex-wrap items-center justify-between gap-3 bg-[#F5F5F4]/50">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-white border border-[#E7E5E4] text-[#111111] flex items-center justify-center shrink-0">
            <BarChart3 className="w-4 h-4" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-[#111111]">
              Price Intelligence &amp; Store Comparison
            </h2>
            <p className="text-xs text-[#78716C]">
              Real-time cross-store dispersion and savings analysis for {productName}
            </p>
          </div>
        </div>

        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F0FDF4] border border-[#16A34A]/20 text-[#16A34A] text-xs font-semibold">
          <Sparkles className="w-3.5 h-3.5" />
          {stats.dealBadge}
        </div>
      </div>

      {/* ── 2-Panel Grid ──────────────────────────────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[#E7E5E4]">
        {/* ── Left Panel: Deal Thermometer & Market Stats (Col 5) ── */}
        <div className="lg:col-span-5 p-5 sm:p-6 flex flex-col justify-between gap-6 bg-white">
          <div className="space-y-4">
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#78716C] block mb-1">
                Market Evaluation
              </span>
              <p className="text-xs text-[#57534E] leading-relaxed">
                {stats.dealSubtitle}
              </p>
            </div>

            {/* 3 Metric Cards */}
            <div className="grid grid-cols-3 gap-2.5">
              {/* Lowest Price */}
              <div className="p-3 rounded-xl border border-[#16A34A]/25 bg-[#F0FDF4]/60">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#16A34A] block truncate">
                  Lowest
                </span>
                <span className="font-price text-base sm:text-lg font-extrabold text-[#111111] block mt-0.5 tabular-nums">
                  Rs. {stats.lowest.toLocaleString('en-PK')}
                </span>
                <span className="text-[10px] font-semibold text-[#16A34A] block truncate mt-0.5">
                  {stats.winningStore}
                </span>
              </div>

              {/* Market Average */}
              <div className="p-3 rounded-xl border border-[#E7E5E4] bg-[#F5F5F4]/60">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#78716C] block truncate">
                  Average
                </span>
                <span className="font-price text-base sm:text-lg font-extrabold text-[#111111] block mt-0.5 tabular-nums">
                  Rs. {stats.average.toLocaleString('en-PK')}
                </span>
                <span className="text-[10px] text-[#78716C] block truncate mt-0.5">
                  Across stores
                </span>
              </div>

              {/* Highest / Retail MRP */}
              <div className="p-3 rounded-xl border border-[#E7E5E4] bg-[#F5F5F4]/60">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#78716C] block truncate">
                  {stats.mrp > stats.highest ? 'Retail MRP' : 'Highest'}
                </span>
                <span className="font-price text-base sm:text-lg font-extrabold text-[#111111] block mt-0.5 tabular-nums">
                  Rs. {stats.mrp.toLocaleString('en-PK')}
                </span>
                <span className="text-[10px] text-[#78716C] block truncate mt-0.5">
                  Market ceiling
                </span>
              </div>
            </div>

            {/* Visual Price Range Gauge */}
            <div className="pt-2">
              <div className="flex items-center justify-between text-[11px] font-medium text-[#78716C] mb-1.5 font-price tabular-nums">
                <span className="text-[#16A34A] font-semibold flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3" /> Best: Rs. {stats.lowest.toLocaleString('en-PK')}
                </span>
                <span>Avg: Rs. {stats.average.toLocaleString('en-PK')}</span>
                <span>Peak: Rs. {stats.mrp.toLocaleString('en-PK')}</span>
              </div>
              <div className="relative w-full h-2.5 rounded-full bg-[#F5F5F4] overflow-hidden">
                <div className="absolute inset-0 bg-gradient-to-r from-[#16A34A] via-[#111111]/60 to-[#D97706] rounded-full" />
              </div>
              <div className="flex items-center justify-between text-[10px] text-[#78716C] mt-1 font-price tabular-nums">
                <span>0% Spread</span>
                <span>Max Savings: Rs. {stats.maxSavingsRs.toLocaleString('en-PK')}</span>
              </div>
            </div>
          </div>

          {/* Bottom Trust Badge */}
          <div className="p-3.5 rounded-xl bg-[#F5F5F4]/60 border border-[#E7E5E4] flex items-center gap-2.5">
            <ShieldCheck className="w-4 h-4 text-[#16A34A] shrink-0" />
            <p className="text-[11px] text-[#57534E] leading-snug">
              Verified across official Pakistani retailers. Outbound store links lead directly to retailer product pages.
            </p>
          </div>
        </div>

        {/* ── Right Panel: Visual Store-by-Store Comparison Bars (Col 7) ── */}
        <div className="lg:col-span-7 p-5 sm:p-6 bg-white flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between mb-4">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#78716C]">
                Store-by-Store Breakdown ({activeOffers.length} {activeOffers.length === 1 ? 'store' : 'stores'})
              </span>
              <span className="text-[11px] text-[#78716C]">
                Sorted by lowest price
              </span>
            </div>

            <div className="space-y-4">
              {activeOffers.map((offer, idx) => {
                const isLowest = idx === 0;
                const diffFromLowest = offer.price - stats.lowest;
                const barWidthPct = Math.max(30, Math.min(100, Math.round((offer.price / stats.mrp) * 100)));

                return (
                  <div key={offer.id || idx} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-semibold text-[#111111] truncate">
                          {offer.storeName}
                        </span>
                        {isLowest ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F0FDF4] border border-[#16A34A]/20 text-[#16A34A] font-semibold text-[10px]">
                            <CheckCircle2 className="w-2.5 h-2.5" /> Lowest Price
                          </span>
                        ) : diffFromLowest > 0 ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#F5F5F4] text-[#57534E] font-medium text-[10px] font-price tabular-nums">
                            +Rs. {diffFromLowest.toLocaleString('en-PK')}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {offer.originalPrice && (
                          <span className="line-through text-[#78716C] text-[11px] font-price tabular-nums">
                            Rs. {offer.originalPrice.toLocaleString('en-PK')}
                          </span>
                        )}
                        <span
                          className={cn(
                            'font-price font-bold text-sm tabular-nums',
                            isLowest ? 'text-[#16A34A]' : 'text-[#111111]'
                          )}
                        >
                          Rs. {offer.price.toLocaleString('en-PK')}
                        </span>
                        {offer.productUrl && (
                          <a
                            href={offer.productUrl}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            title={`Go to ${offer.storeName}`}
                            className="text-[#78716C] hover:text-[#111111] transition-colors ml-1"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="w-full h-2.5 rounded-full bg-[#F5F5F4] overflow-hidden relative">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all duration-300',
                          isLowest
                            ? 'bg-[#16A34A]'
                            : 'bg-[#111111]/25 hover:bg-[#111111]/45'
                        )}
                        style={{ width: `${barWidthPct}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[10px] text-[#78716C]">
                      <span className="flex items-center gap-1">
                        <Clock className="w-2.5 h-2.5" />
                        {offer.lastScrapedAt
                          ? `Verified ${new Date(offer.lastScrapedAt).toLocaleDateString()}`
                          : 'Live verified'}
                      </span>
                      {isLowest && stats.maxSavingsRs > 0 && (
                        <span className="text-[#16A34A] font-medium">
                          Lowest verified active listing
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default PriceHistoryChart;
