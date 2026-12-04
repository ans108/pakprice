'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { Tag, Copy, Check, ExternalLink, Filter, Loader2, Store, Calendar, ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import apiClient from '@/lib/axios';
import { cn } from '@/utils/cn';

interface CouponItem {
  id: string;
  store_id: string;
  code: string;
  description: string | null;
  discount_type: 'percent' | 'fixed';
  discount_value: number;
  min_order: number | null;
  max_discount: number | null;
  url: string | null;
  valid_from: string | null;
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
}

export default function CouponsPage() {
  const [coupons, setCoupons] = useState<CouponItem[]>([]);
  const [stores, setStores] = useState<StoreItem[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;

    async function loadData() {
      try {
        setLoading(true);
        const [couponsRes, storesRes] = await Promise.all([
          apiClient.get('/api/v1/coupons', {
            params: selectedStoreId !== 'all' ? { storeId: selectedStoreId } : {},
          }),
          apiClient.get('/api/v1/stores'),
        ]);

        if (mounted) {
          setCoupons(couponsRes.data?.data ?? []);
          setStores(storesRes.data?.data ?? []);
        }
      } catch (err) {
        console.error('Failed to load coupons:', err);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    loadData();
    return () => {
      mounted = false;
    };
  }, [selectedStoreId]);

  const copyToClipboard = (code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 2000);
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
          Verified Store Vouchers
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-extrabold text-[#111111] tracking-tight">
          Coupons &amp; Promo Codes
        </h1>
        <p className="text-sm sm:text-base text-[#57534E] mt-2">
          Discover verified store-specific coupons and promo codes to save extra on orders across Pakistan&apos;s top retailers.
        </p>
      </div>

      {/* Store Filter Pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-3 sm:pb-4 mb-6 sm:mb-8 -mx-4 px-4 sm:mx-0 sm:px-0 no-scrollbar">
        <button
          onClick={() => setSelectedStoreId('all')}
          className={cn(
            'px-4 py-2 min-h-[40px] rounded-full text-xs font-medium whitespace-nowrap transition-all border shrink-0',
            selectedStoreId === 'all'
              ? 'bg-[#111111] text-white border-[#111111]'
              : 'bg-[#F5F5F4] border-transparent text-[#57534E] hover:bg-[#E7E5E4] hover:text-[#111111]'
          )}
        >
          All Stores ({coupons.length})
        </button>
        {stores.map((store) => (
          <button
            key={store.id}
            onClick={() => setSelectedStoreId(store.id)}
            className={cn(
              'px-4 py-2 min-h-[40px] rounded-full text-xs font-medium whitespace-nowrap transition-all flex items-center gap-2 border shrink-0',
              selectedStoreId === store.id
                ? 'bg-[#111111] text-white border-[#111111]'
                : 'bg-[#F5F5F4] border-transparent text-[#57534E] hover:bg-[#E7E5E4] hover:text-[#111111]'
            )}
          >
            {store.logo_url && (
              <img src={store.logo_url} alt="" className="w-3.5 h-3.5 object-contain rounded" />
            )}
            {store.name}
          </button>
        ))}
      </div>

      {/* Content */}
      {loading ? (
        <div className="py-20 flex justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#111111]" />
        </div>
      ) : activeCoupons.length === 0 ? (
        <div className="rounded-2xl border border-[#E7E5E4] bg-[#F5F5F4]/40 p-12 text-center max-w-lg mx-auto">
          <Tag className="w-11 h-11 text-[#78716C] mx-auto mb-3" />
          <h3 className="font-display text-lg font-bold text-[#111111]">No active coupons available</h3>
          <p className="text-xs text-[#57534E] mt-1 mb-6">
            There are currently no active promotional coupons for this store. Check back soon for fresh codes!
          </p>
          <Button asChild variant="outline" className="rounded-full">
            <Link href="/search">Browse Best Prices</Link>
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
          {activeCoupons.map((coupon) => {
            const isCopied = copiedCode === coupon.code;
            const discountLabel =
              coupon.discount_type === 'percent'
                ? `${coupon.discount_value}% OFF`
                : `Rs. ${coupon.discount_value.toLocaleString('en-PK')} OFF`;

            const expiryDate = coupon.valid_until
              ? new Date(coupon.valid_until).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })
              : 'Ongoing promotion';

            return (
              <div
                key={coupon.id}
                className="group relative flex flex-col justify-between p-6 rounded-2xl border border-[#E7E5E4] bg-white hover:border-[#D6D3D1] hover:shadow-[0_12px_32px_-12px_rgba(17,17,17,0.1)] transition-all"
              >
                <div>
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="flex items-center gap-2.5">
                      <div className="w-10 h-10 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center p-1 shrink-0 overflow-hidden">
                        {coupon.store?.logo_url ? (
                          <img
                            src={coupon.store.logo_url}
                            alt={coupon.store.name}
                            className="object-contain max-w-full max-h-full"
                          />
                        ) : (
                          <Store className="w-5 h-5 text-[#57534E]" />
                        )}
                      </div>
                      <div>
                        <h4 className="text-xs font-bold text-[#111111]">
                          {coupon.store?.name || 'Partner Store'}
                        </h4>
                        <span className="inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#F0FDF4] text-[#16A34A] mt-0.5">
                          Verified Active
                        </span>
                      </div>
                    </div>

                    <span className="font-price text-base font-extrabold text-[#111111] tabular-nums">
                      {discountLabel}
                    </span>
                  </div>

                  <p className="text-sm font-semibold text-[#111111] mb-1 line-clamp-2">
                    {coupon.description || `Save ${discountLabel} on your purchase.`}
                  </p>

                  <div className="space-y-1 my-3 text-xs text-[#78716C] font-price tabular-nums">
                    {coupon.min_order && (
                      <p>&bull; Min. order: Rs. {coupon.min_order.toLocaleString('en-PK')}</p>
                    )}
                    {coupon.max_discount && (
                      <p>&bull; Max discount: Rs. {coupon.max_discount.toLocaleString('en-PK')}</p>
                    )}
                    <p className="flex items-center gap-1 font-sans">
                      <Calendar className="w-3 h-3 text-[#78716C]" />
                      <span>Expires: {expiryDate}</span>
                    </p>
                  </div>
                </div>

                <div className="mt-4 pt-4 border-t border-[#F5F5F4] flex items-center gap-2">
                  <button
                    onClick={() => copyToClipboard(coupon.code)}
                    className="flex-1 flex items-center justify-between px-3.5 py-2 rounded-full bg-[#F5F5F4] hover:bg-[#E7E5E4] border border-dashed border-[#111111]/30 text-xs font-mono font-bold tracking-wider text-[#111111] transition-colors"
                    title="Click to copy code"
                  >
                    <span className="truncate">{coupon.code}</span>
                    {isCopied ? (
                      <span className="flex items-center gap-1 text-[11px] font-sans text-[#16A34A] font-semibold shrink-0">
                        <Check className="w-3.5 h-3.5" /> Copied
                      </span>
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-[#57534E] group-hover:text-[#111111] shrink-0" />
                    )}
                  </button>

                  {coupon.store?.base_url && (
                    <Button asChild variant="outline" size="icon" className="shrink-0 h-9 w-9 rounded-full">
                      <a
                        href={coupon.url || coupon.store.base_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={`Visit ${coupon.store.name}`}
                      >
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
