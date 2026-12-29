'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  Tag,
  Copy,
  Check,
  ExternalLink,
  Loader2,
  Store,
  Clock,
  ArrowRight,
  Percent,
  ShieldCheck,
} from 'lucide-react';
import { formatRelativeFreshness } from '@pakprice/shared';
import { Button } from '@/components/ui/button';
import ProductImage from '@/components/products/ProductImage';
import apiClient from '@/lib/axios';
import { cn } from '@/utils/cn';
import { safeExternalUrl } from '@/utils/url';
import type { ProductWithRelations } from '@/types';

interface CouponItem {
  id: string;
  store_id: string;
  code: string;
  description: string | null;
  discount_type: 'percent' | 'fixed';
  discount_value: number;
  min_order: number | null;
  max_discount: number | null;
  url?: string | null;
  source_url?: string | null;
  last_verified_at?: string | null;
  auto_scraped?: boolean;
  valid_until: string | null;
  is_active: boolean;
  store?: {
    id: string;
    name: string;
    slug: string;
    logo_url: string | null;
    base_url: string;
  };
}

interface StoreItem {
  id: string;
  name: string;
  slug: string;
  logo_url: string | null;
  base_url?: string;
}

const OFFICIAL_DEAL_LINKS: ReadonlyArray<{ slug: string; name: string; href: string }> = [
  { slug: 'priceoye', name: 'PriceOye', href: 'https://priceoye.pk/deals' },
  { slug: 'telemart', name: 'Telemart', href: 'https://www.telemart.pk/collections/sale' },
  { slug: 'shophive', name: 'Shophive', href: 'https://www.shophive.com/deals' },
  { slug: 'naheed', name: 'Naheed', href: 'https://www.naheed.pk/promotions' },
  { slug: 'al-fatah', name: 'Al-Fatah', href: 'https://alfatah.com.pk/collections/all' },
];

export default function CouponsPage() {
  const [coupons, setCoupons] = useState<CouponItem[]>([]);
  const [stores, setStores] = useState<StoreItem[]>([]);
  const [liveDeals, setLiveDeals] = useState<ProductWithRelations[]>([]);
  const [selectedStoreSlug, setSelectedStoreSlug] = useState<string>('all');
  const [loadingCoupons, setLoadingCoupons] = useState(true);
  const [loadingDeals, setLoadingDeals] = useState(true);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiClient
      .get('/api/v1/stores')
      .then((res) => {
        if (active) setStores(res.data?.data ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const matchedStore = stores.find((s) => s.slug === selectedStoreSlug);

    async function loadCoupons() {
      setLoadingCoupons(true);
      try {
        const res = await apiClient.get('/api/v1/coupons', {
          params: selectedStoreSlug !== 'all' && matchedStore ? { storeId: matchedStore.id } : {},
        });
        if (active) setCoupons(res.data?.data ?? []);
      } catch {
        if (active) setCoupons([]);
      } finally {
        if (active) setLoadingCoupons(false);
      }
    }

    async function loadLiveDeals() {
      setLoadingDeals(true);
      try {
        const res = await apiClient.get('/api/v1/products', {
          params: {
            sort: 'discount_desc',
            inStock: 'true',
            limit: 24,
            ...(selectedStoreSlug !== 'all' ? { store: selectedStoreSlug } : {}),
          },
        });
        const items: ProductWithRelations[] = res.data?.data ?? [];
        const withImgFirst = [...items].sort((a, b) => {
          const aHas = Boolean(a.image_url && !/\/wp-content\/uploads\//i.test(a.image_url));
          const bHas = Boolean(b.image_url && !/\/wp-content\/uploads\//i.test(b.image_url));
          return (aHas ? 0 : 1) - (bHas ? 0 : 1);
        });
        if (active) setLiveDeals(withImgFirst);
      } catch {
        if (active) setLiveDeals([]);
      } finally {
        if (active) setLoadingDeals(false);
      }
    }

    loadCoupons();
    loadLiveDeals();
    return () => {
      active = false;
    };
  }, [selectedStoreSlug, stores]);

  const copyToClipboard = async (code: string) => {
    try {
      await navigator.clipboard?.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      // Clipboard API unavailable or permission denied
    }
  };

  const activeCoupons = coupons.filter((c) => {
    if (!c.is_active) return false;
    if (c.valid_until && new Date(c.valid_until) < new Date()) return false;
    return true;
  });

  return (
    <div className="container-section py-8 sm:py-10 lg:py-14">
      {/* Header */}
      <div className="mb-6 sm:mb-8 max-w-2xl">
        <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/20 text-xs font-semibold mb-3.5">
          <Tag className="w-3.5 h-3.5" />
          Auto-Checked Daily Across 5 Stores
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-extrabold text-[#111111] tracking-tight">
          Coupons &amp; Live Deals
        </h1>
        <p className="text-sm sm:text-base text-[#57534E] mt-2">
          Live-verified promo codes plus today&apos;s biggest real price drops across PriceOye, Telemart, Shophive, Naheed, and Al-Fatah.
        </p>
      </div>

      {/* Store Filter Pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-3 sm:pb-4 mb-6 sm:mb-8 -mx-4 px-4 sm:mx-0 sm:px-0 no-scrollbar">
        <button
          type="button"
          onClick={() => setSelectedStoreSlug('all')}
          className={cn(
            'px-4 py-2 min-h-[40px] rounded-full text-xs font-medium whitespace-nowrap transition-all border shrink-0 cursor-pointer',
            selectedStoreSlug === 'all'
              ? 'bg-[#111111] text-white border-[#111111]'
              : 'bg-[#F5F5F4] border-transparent text-[#57534E] hover:bg-[#E7E5E4] hover:text-[#111111]'
          )}
        >
          All Stores
        </button>
        {stores.map((store) => (
          <button
            key={store.id}
            type="button"
            onClick={() => setSelectedStoreSlug(store.slug)}
            className={cn(
              'px-4 py-2 min-h-[40px] rounded-full text-xs font-medium whitespace-nowrap transition-all flex items-center gap-2 border shrink-0 cursor-pointer',
              selectedStoreSlug === store.slug
                ? 'bg-[#111111] text-white border-[#111111]'
                : 'bg-[#F5F5F4] border-transparent text-[#57534E] hover:bg-[#E7E5E4] hover:text-[#111111]'
            )}
          >
            {store.logo_url && (
              <img src={store.logo_url} alt="" referrerPolicy="no-referrer" className="w-3.5 h-3.5 object-contain rounded" />
            )}
            {store.name}
          </button>
        ))}
      </div>

      {/* ── Section 1: Verified Store Promo Codes ── */}
      <section className="mb-12" aria-labelledby="promo-codes-heading">
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 id="promo-codes-heading" className="font-display text-xl sm:text-2xl font-bold text-[#111111]">
            Verified Store Promo Codes
          </h2>
          <span className="text-xs font-medium text-[#78716C] tabular-nums">
            {loadingCoupons ? 'Checking...' : `${activeCoupons.length} active`}
          </span>
        </div>

        {loadingCoupons ? (
          <div className="py-12 flex justify-center rounded-2xl border border-[#E7E5E4] bg-[#FAFAFA]">
            <Loader2 className="w-6 h-6 animate-spin text-[#111111]" />
          </div>
        ) : activeCoupons.length === 0 ? (
          <div className="rounded-2xl border border-[#E7E5E4] bg-[#F5F5F4]/40 p-6 sm:p-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="max-w-xl">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D] mb-1.5">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Zero fake or expired codes</span>
                </div>
                <h3 className="font-display text-base sm:text-lg font-bold text-[#111111]">
                  No public storewide promo codes published today — checked automatically across all 5 stores
                </h3>
                <p className="text-xs sm:text-sm text-[#57534E] mt-1">
                  We never list placeholder voucher codes. Check each retailer&apos;s official deals page below or explore live verified price drops right underneath.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 shrink-0">
                {OFFICIAL_DEAL_LINKS.map((s) => (
                  <a
                    key={s.slug}
                    href={s.href}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white border border-[#E7E5E4] text-xs font-medium text-[#111111] hover:border-[#111111] transition-colors"
                  >
                    <span>{s.name} Deals</span>
                    <ExternalLink className="w-3 h-3 text-[#78716C]" />
                  </a>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
            {activeCoupons.map((coupon) => {
              const isCopied = copiedCode === coupon.code;
              const discountLabel =
                coupon.discount_type === 'percent'
                  ? `${coupon.discount_value}% OFF`
                  : `Rs. ${coupon.discount_value.toLocaleString('en-PK')} OFF`;
              const verifiedLabel = coupon.last_verified_at
                ? formatRelativeFreshness(coupon.last_verified_at)
                : '';
              const verifyUrl =
                safeExternalUrl(coupon.source_url) ||
                safeExternalUrl(coupon.url) ||
                safeExternalUrl(coupon.store?.base_url);

              return (
                <div
                  key={coupon.id}
                  className="group relative flex flex-col justify-between p-5 rounded-2xl border border-[#E7E5E4] bg-white hover:border-[#D6D3D1] hover:shadow-[0_12px_32px_-12px_rgba(17,17,17,0.1)] transition-all"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3 mb-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-10 h-10 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center p-1 shrink-0 overflow-hidden">
                          {coupon.store?.logo_url ? (
                            <img src={coupon.store.logo_url} alt={coupon.store.name} referrerPolicy="no-referrer" className="object-contain max-w-full max-h-full" />
                          ) : (
                            <Store className="w-5 h-5 text-[#57534E]" />
                          )}
                        </div>
                        <div>
                          <h4 className="text-xs font-bold text-[#111111]">
                            {coupon.store?.name || 'Partner Store'}
                          </h4>
                          <span className="inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#F0FDF4] text-[#16A34A] mt-0.5">
                            Live Verified
                          </span>
                        </div>
                      </div>
                      <span className="font-price text-base font-extrabold text-[#111111] tabular-nums">
                        {discountLabel}
                      </span>
                    </div>

                    <p className="text-sm font-medium text-[#111111] mb-2 line-clamp-2">
                      {coupon.description || `Save ${discountLabel} on your purchase.`}
                    </p>

                    <div className="space-y-1 text-xs text-[#78716C] font-price tabular-nums">
                      {coupon.min_order && (
                        <p>&bull; Min. order: Rs. {coupon.min_order.toLocaleString('en-PK')}</p>
                      )}
                      {verifiedLabel && (
                        <p className="flex items-center gap-1 font-sans">
                          <Clock className="w-3 h-3 text-[#78716C]" />
                          <span>{verifiedLabel}</span>
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 pt-3.5 border-t border-[#F5F5F4] flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyToClipboard(coupon.code)}
                      className="flex-1 flex items-center justify-between px-3.5 py-2 rounded-full bg-[#F5F5F4] hover:bg-[#E7E5E4] border border-dashed border-[#111111]/30 text-xs font-mono font-bold tracking-wider text-[#111111] transition-colors cursor-pointer"
                    >
                      <span className="truncate">{coupon.code}</span>
                      {isCopied ? (
                        <span className="flex items-center gap-1 text-[11px] font-sans text-[#16A34A] font-semibold shrink-0">
                          <Check className="w-3.5 h-3.5" /> Copied
                        </span>
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-[#57534E] shrink-0" />
                      )}
                    </button>

                    {verifyUrl && (
                      <a
                        href={verifyUrl}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="inline-flex items-center gap-1 px-3 py-2 rounded-full border border-[#E7E5E4] text-[11px] font-semibold text-[#111111] hover:bg-[#111111] hover:text-white transition-colors shrink-0"
                      >
                        <span>Verify on Store</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ── Section 2: Live Verified Store Price Drops & Discounts ── */}
      <section aria-labelledby="live-discounts-heading">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-6">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#16A34A] mb-1">
              <Percent className="w-3.5 h-3.5" />
              <span>Always Fresh &middot; Updated Daily</span>
            </div>
            <h2 id="live-discounts-heading" className="font-display text-xl sm:text-2xl font-extrabold text-[#111111] tracking-tight">
              Live Verified Store Price Drops &amp; Discounts
            </h2>
            <p className="text-xs sm:text-sm text-[#57534E] mt-1">
              Real in-stock markdowns verified straight from retailer listings — no promo code needed.
            </p>
          </div>

          <Button asChild variant="outline" size="sm" className="rounded-full self-start sm:self-auto">
            <Link
              href={`/search?sort=discount_desc&inStock=true${selectedStoreSlug !== 'all' ? `&store=${encodeURIComponent(selectedStoreSlug)}` : ''}`}
            >
              <span>View all discounts</span>
              <ArrowRight className="w-3.5 h-3.5 ml-1.5" />
            </Link>
          </Button>
        </div>

        {loadingDeals ? (
          <div className="py-16 flex justify-center">
            <Loader2 className="w-7 h-7 animate-spin text-[#111111]" />
          </div>
        ) : liveDeals.length === 0 ? (
          <div className="rounded-2xl border border-[#E7E5E4] bg-[#F5F5F4]/40 p-10 text-center">
            <p className="text-sm text-[#57534E]">No live discounted products found for this filter right now.</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
            {liveDeals.map((product) => {
              const lowest = product.lowest_price ?? null;
              const highest = product.highest_price ?? null;
              const hasDiff = Boolean(lowest && highest && highest > lowest);
              const pctOff = hasDiff && highest ? Math.round(((highest - lowest!) / highest) * 100) : null;

              return (
                <Link
                  key={product.id}
                  href={`/products/${product.slug}`}
                  className="group flex flex-col rounded-xl sm:rounded-2xl border border-[#E7E5E4] bg-white p-2.5 sm:p-3.5 hover:border-[#D6D3D1] hover:shadow-[0_12px_32px_-12px_rgba(17,17,17,0.12)] transition-all min-w-0"
                >
                  <div className="relative w-full aspect-square sm:aspect-[4/3] rounded-xl sm:rounded-2xl bg-[#F5F5F4] overflow-hidden p-2.5 sm:p-4">
                    <ProductImage
                      product={product}
                      fill
                      className="object-contain p-2 sm:p-3 mix-blend-multiply group-hover:scale-[1.03] transition-transform duration-300"
                    />
                    {pctOff && pctOff > 0 ? (
                      <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[#16A34A] text-white text-[10px] font-bold tabular-nums">
                        {pctOff}% OFF
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-col flex-1 pt-2.5 sm:pt-3 min-w-0">
                    <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-[#78716C] truncate">
                      {product.brand?.name || product.category?.name || 'Verified'}
                    </span>
                    <h3 className="mt-1 font-sans font-semibold text-[13px] sm:text-[15px] leading-snug text-[#111111] line-clamp-2 min-h-[36px] sm:min-h-[42px]">
                      {product.name}
                    </h3>
                    <div className="mt-auto pt-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 border-t border-[#F5F5F4]">
                      {lowest ? (
                        <div className="flex items-baseline gap-1.5 flex-wrap">
                          <span className="font-price font-bold text-sm sm:text-base text-[#111111] tabular-nums whitespace-nowrap">
                            Rs. {lowest.toLocaleString('en-PK')}
                          </span>
                          {hasDiff && highest && (
                            <span className="font-price text-[11px] text-[#78716C] line-through tabular-nums whitespace-nowrap">
                              Rs. {highest.toLocaleString('en-PK')}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-[#78716C]">Check price</span>
                      )}
                      <span className="text-[11px] font-semibold text-[#16A34A] whitespace-nowrap">
                        Compare &rarr;
                      </span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
