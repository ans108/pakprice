'use client';

import React, { useMemo, useEffect, useState } from 'react';
import { Store, ExternalLink } from 'lucide-react';
import { productService } from '@/services/productService';
import type { PriceHistoryPoint } from '@/types';
import { cn } from '@/utils/cn';
import { safeExternalUrl } from '@/utils/url';

export interface PriceHistoryChartProps {
  productSlug?: string;
  variantId?: string;
  prices?: any[];
  productName?: string;
  hydratedNowMs?: number | null;
}

interface ChartPoint {
  label: string;
  price: number;
  sublabel?: string;
}

/**
 * Pure-White Editorial 2-Column Price Intelligence & Store Comparison Card.
 * Computes Low, Avg, and High strictly from active variant offers so left stats
 * always match the Store Comparison table on the right, and plots either real
 * recorded price_history timestamps or real sorted store-to-store market spread.
 */
export function PriceHistoryChart({
  productSlug,
  variantId,
  prices = [],
  productName = 'Product',
  hydratedNowMs = null,
}: PriceHistoryChartProps) {
  const [historyPoints, setHistoryPoints] = useState<PriceHistoryPoint[]>([]);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  useEffect(() => {
    setHoveredIdx(null);
    if (!productSlug) {
      setHistoryPoints([]);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    productService
      .getPriceHistory(productSlug, '30d', variantId, controller.signal)
      .then((res) => {
        if (!cancelled) {
          setHistoryPoints(Array.isArray(res?.points) ? res.points : []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHistoryPoints([]);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [productSlug, variantId]);

  // Extract and sort valid active offers strictly matching Store Comparison
  const activeOffers = useMemo(() => {
    if (!Array.isArray(prices) || prices.length === 0) return [];
    return prices
      .filter((p) => p && p.in_stock && typeof p.price === 'number' && p.price > 0)
      .map((p) => {
        const storeName = p.store?.name || p.store_name || p.store?.slug || 'Verified Store';
        const isStale =
          hydratedNowMs !== null && p.last_scraped_at
            ? hydratedNowMs - new Date(p.last_scraped_at).getTime() > 72 * 60 * 60 * 1000
            : false;

        return {
          id: p.id,
          storeName,
          price: p.price as number,
          productUrl: safeExternalUrl(p.product_url) || '',
          lastScrapedAt: p.last_scraped_at || '',
          isStale,
        };
      })
      .sort((a, b) => a.price - b.price);
  }, [prices, hydratedNowMs]);

  // Consistent High / Avg / Low directly from activeOffers
  const offerStats = useMemo(() => {
    if (activeOffers.length === 0) return null;
    const pricesList = activeOffers.map((o) => o.price);
    const lowest = pricesList[0];
    const highest = pricesList[pricesList.length - 1];
    const avg = Math.round(pricesList.reduce((acc, p) => acc + p, 0) / pricesList.length);
    const winningStore = activeOffers[0].storeName;
    const storeCount = new Set(activeOffers.map((o) => o.storeName.toLowerCase())).size;
    const savingsRs = Math.max(0, highest - lowest);
    const savingsPct = highest > 0 ? Math.round((savingsRs / highest) * 100) : 0;

    return {
      lowest,
      average: avg,
      highest,
      winningStore,
      storeCount,
      savingsRs,
      savingsPct,
    };
  }, [activeOffers]);

  // Build real chart series:
  // 1) Chronological daily lowest if 2+ distinct calendar days / timestamps exist in price_history
  // 2) Otherwise real sorted store-to-store market spread (highest store down to lowest store)
  const series = useMemo(() => {
    if (!offerStats || activeOffers.length === 0) return null;

    const validHistory = historyPoints
      .filter((pt) => pt && typeof pt.price === 'number' && pt.price > 0 && pt.date)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    // Group real recorded price_history points by distinct timestamp bucket (day)
    const byDay = new Map<string, ChartPoint>();
    for (const pt of validHistory) {
      const dayKey = pt.date.slice(0, 10);
      const formattedDate = new Date(pt.date).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        timeZone: 'Asia/Karachi',
      });
      const existing = byDay.get(dayKey);
      if (!existing || pt.price < existing.price) {
        byDay.set(dayKey, {
          label: formattedDate,
          price: pt.price,
          sublabel: pt.storeName ? `Lowest at ${pt.storeName}` : undefined,
        });
      }
    }

    const chronological = Array.from(byDay.values());
    const distinctTimestamps = new Set(validHistory.map((h) => h.date)).size;

    if (chronological.length >= 2 && distinctTimestamps >= 2) {
      const historyMin = Math.min(...chronological.map((c) => c.price));
      const atRecordedLow = offerStats.lowest <= historyMin;
      return {
        mode: 'history' as const,
        points: chronological,
        badge: atRecordedLow ? 'At lowest recorded' : '30-day trend',
        caption: `Chronological lowest daily price across ${chronological.length} recorded snapshots`,
        summary: offerStats.savingsRs >= 100
          ? `${offerStats.winningStore} leads at Rs. ${offerStats.lowest.toLocaleString('en-PK')} — Save up to Rs. ${offerStats.savingsRs.toLocaleString('en-PK')} vs highest listed store.`
          : `Lowest verified offer for ${productName} is currently Rs. ${offerStats.lowest.toLocaleString('en-PK')} at ${offerStats.winningStore}.`,
      };
    }

    // Mode B: Store-to-store curve from highest offer down to lowest offer (no fake dates)
    if (activeOffers.length >= 2) {
      const descending = [...activeOffers].sort((a, b) => b.price - a.price);
      return {
        mode: 'spread' as const,
        points: descending.map((o) => ({
          label: o.storeName,
          price: o.price,
          sublabel: o.isStale ? 'Stale (>72h)' : 'In Stock',
        })),
        badge: offerStats.savingsPct >= 5 ? `Save ${offerStats.savingsPct}%` : 'Market Spread',
        caption: 'Sorted store offers from highest to lowest price',
        summary: `${offerStats.winningStore} leads at Rs. ${offerStats.lowest.toLocaleString('en-PK')} — Rs. ${offerStats.savingsRs.toLocaleString('en-PK')} below the highest store price.`,
      };
    }

    // Mode C: Single verified offer reference line
    return {
      mode: 'single' as const,
      points: [
        {
          label: activeOffers[0].storeName,
          price: activeOffers[0].price,
          sublabel: 'In Stock',
        },
        {
          label: activeOffers[0].storeName,
          price: activeOffers[0].price,
          sublabel: 'Verified Offer',
        },
      ],
      badge: 'Single Verified Offer',
      caption: `Currently offered by ${activeOffers[0].storeName}`,
      summary: `${activeOffers[0].storeName} currently offers ${productName} in stock at Rs. ${offerStats.lowest.toLocaleString('en-PK')}.`,
    };
  }, [activeOffers, historyPoints, offerStats, productName]);

  // SVG Geometry
  const svgGeometry = useMemo(() => {
    if (!series || series.points.length === 0) return null;

    const width = 360;
    const height = 88;
    const padX = 14;
    const padY = 14;
    const plotW = width - padX * 2;
    const plotH = height - padY * 2;

    const pts = series.points;
    const values = pts.map((p) => p.price);
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const range = maxVal - minVal;

    const coords = pts.map((pt, i) => {
      const x = pts.length === 1 ? width / 2 : padX + (i / (pts.length - 1)) * plotW;
      const y =
        range === 0
          ? height / 2
          : padY + ((maxVal - pt.price) / range) * plotH;
      return { x, y, ...pt };
    });

    const linePath = buildSmoothSvgPath(coords);
    const areaPath =
      coords.length >= 2
        ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${height} L ${coords[0].x.toFixed(1)} ${height} Z`
        : '';

    return { width, height, coords, linePath, areaPath };
  }, [series]);

  if (!offerStats || !series || !svgGeometry || activeOffers.length === 0) {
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

  const activePoint =
    hoveredIdx !== null && svgGeometry.coords[hoveredIdx]
      ? svgGeometry.coords[hoveredIdx]
      : null;

  const endCoord = svgGeometry.coords[svgGeometry.coords.length - 1];

  return (
    <div className="rounded-2xl border border-[#E7E5E4] bg-white p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8">
      {/* ── Left Column: Price Intelligence + Minimalist SVG Sparkline ── */}
      <div className="flex flex-col justify-between gap-4 sm:gap-5 min-w-0">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base sm:text-lg font-bold text-[#111111]">
              Price Intelligence
            </h2>
            <span className="inline-flex items-center px-3 py-1 rounded-full bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D] text-xs font-semibold font-price tabular-nums">
              {series.badge}
            </span>
          </div>

          <p className="text-xs sm:text-sm text-[#57534E] leading-relaxed">
            {series.summary}
          </p>

          {/* Soft-Surface Minimalist Sparkline Container */}
          <div className="rounded-xl bg-[#F8FAFC] border border-[#F1F5F9] px-3.5 sm:px-5 py-3.5 sm:py-4 overflow-hidden">
            <div className="flex items-center justify-between gap-2 mb-2 min-h-[20px]">
              <span className="text-[11px] font-medium text-[#64748B]">
                {activePoint ? activePoint.label : series.caption}
              </span>
              {activePoint && (
                <span className="font-price text-xs font-bold text-[#059669] tabular-nums">
                  Rs. {activePoint.price.toLocaleString('en-PK')}
                  {activePoint.sublabel ? ` · ${activePoint.sublabel}` : ''}
                </span>
              )}
            </div>

            <svg
              viewBox={`0 0 ${svgGeometry.width} ${svgGeometry.height}`}
              className="w-full h-24 overflow-visible"
              role="img"
              aria-label={`${series.mode === 'history' ? 'Historical price trend' : 'Store price spread'} for ${productName}`}
            >
              <defs>
                <linearGradient id="pakprice-spark-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#059669" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#059669" stopOpacity="0" />
                </linearGradient>
              </defs>

              {svgGeometry.areaPath && (
                <path d={svgGeometry.areaPath} fill="url(#pakprice-spark-fill)" />
              )}

              {svgGeometry.linePath && (
                <path
                  d={svgGeometry.linePath}
                  fill="none"
                  stroke="#059669"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}

              {/* End highlight dot */}
              {endCoord && (
                <circle
                  cx={endCoord.x}
                  cy={endCoord.y}
                  r={3.5}
                  fill="#059669"
                  stroke="#FFFFFF"
                  strokeWidth={1.5}
                />
              )}

              {/* Subtle interactive hover dots */}
              {svgGeometry.coords.map((pt, idx) => {
                const isHovered = hoveredIdx === idx;
                return (
                  <g key={idx}>
                    {isHovered && (
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={4.5}
                        fill="#059669"
                        stroke="#FFFFFF"
                        strokeWidth={2}
                      />
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={12}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx(null)}
                    />
                  </g>
                );
              })}
            </svg>

            {/* Consistent Tabular Footer (matches Store Comparison table) */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] sm:text-xs pt-3 mt-1 border-t border-[#E2E8F0]/70 font-price tabular-nums">
              <span className="text-[#64748B]">
                High:{' '}
                <strong className="font-semibold text-[#111111]">
                  Rs. {offerStats.highest.toLocaleString('en-PK')}
                </strong>
              </span>
              <span className="text-[#64748B]">
                Avg:{' '}
                <strong className="font-semibold text-[#111111]">
                  Rs. {offerStats.average.toLocaleString('en-PK')}
                </strong>
              </span>
              <span className="font-bold text-[#059669]">
                Low: Rs. {offerStats.lowest.toLocaleString('en-PK')}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Right Column: Hairline-Divided Store Comparison Table ─ */}
      <div className="lg:border-l lg:border-[#F1F5F9] lg:pl-8 min-w-0">
        <div className="flex items-center justify-between mb-3 sm:mb-4">
          <h2 className="font-display text-base sm:text-lg font-bold text-[#111111]">
            Store Comparison
          </h2>
          <span className="text-xs text-[#78716C] font-price tabular-nums">
            {activeOffers.length} {activeOffers.length === 1 ? 'store' : 'stores'}
          </span>
        </div>

        <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-[#E7E5E4] text-[11px] font-semibold uppercase tracking-wider text-[#78716C]">
                <th className="pb-2.5 pr-2 sm:pr-3 font-semibold">Store</th>
                <th className="pb-2.5 px-2 sm:px-3 font-semibold">Stock</th>
                <th className="pb-2.5 px-2 sm:px-3 font-semibold">vs. Lowest</th>
                <th className="hidden sm:table-cell pb-2.5 px-3 font-semibold">Verified</th>
                <th className="pb-2.5 pl-2 sm:pl-3 text-right font-semibold">Price</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {activeOffers.map((offer, idx) => {
                const isLowest = idx === 0;
                const delta = offer.price - offerStats.lowest;
                const verifiedDate = offer.lastScrapedAt
                  ? new Date(offer.lastScrapedAt).toLocaleDateString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      timeZone: 'Asia/Karachi',
                    })
                  : 'Today';

                return (
                  <tr key={offer.id || idx} className="hover:bg-[#FAFAFA] transition-colors">
                    <td className="py-3 pr-2 sm:pr-3 font-semibold text-[#111111] whitespace-nowrap">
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
                    <td className="py-3 px-2 sm:px-3 whitespace-nowrap">
                      <span
                        className={cn(
                          'text-xs font-medium',
                          offer.isStale ? 'text-[#D97706]' : 'text-[#16A34A]'
                        )}
                      >
                        {offer.isStale ? 'Stale' : 'In Stock'}
                      </span>
                    </td>
                    <td className="py-3 px-2 sm:px-3 whitespace-nowrap font-price tabular-nums">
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
                    <td className="hidden sm:table-cell py-3 px-3 text-xs text-[#78716C] whitespace-nowrap">
                      {verifiedDate}
                    </td>
                    <td className="py-3 pl-2 sm:pl-3 text-right font-price font-bold text-[#111111] tabular-nums whitespace-nowrap">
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

/** Builds a smooth cubic Bezier curve through SVG coordinates without overshoot artifacts */
function buildSmoothSvgPath(coords: Array<{ x: number; y: number }>): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  if (coords.length === 2) {
    return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)} L ${coords[1].x.toFixed(1)} ${coords[1].y.toFixed(1)}`;
  }

  let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const midX = (p0.x + p1.x) / 2;
    d += ` C ${midX.toFixed(1)} ${p0.y.toFixed(1)}, ${midX.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

export default PriceHistoryChart;
