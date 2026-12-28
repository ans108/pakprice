'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { CreditCard, ExternalLink, Loader2, Clock, ShieldCheck } from 'lucide-react';
import { formatRelativeFreshness } from '@pakprice/shared';
import { Button } from '@/components/ui/button';
import apiClient from '@/lib/axios';
import { cn } from '@/utils/cn';
import { safeExternalUrl } from '@/utils/url';

interface BankOfferItem {
  id: string;
  store_id: string;
  bank_name: string;
  card_type: string | null;
  discount_percent: number | null;
  cashback_percent: number | null;
  min_purchase: number | null;
  max_discount: number | null;
  description: string | null;
  source_url?: string | null;
  last_verified_at?: string | null;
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

const OFFICIAL_BANK_PROMOS: ReadonlyArray<{ slug: string; name: string; href: string; note: string }> = [
  { slug: 'priceoye', name: 'PriceOye', href: 'https://priceoye.pk/bank-discounts', note: 'Bank discounts & 0% installment plans' },
  { slug: 'naheed', name: 'Naheed', href: 'https://www.naheed.pk/promotions', note: 'Official card promos & seasonal offers' },
  { slug: 'telemart', name: 'Telemart', href: 'https://www.telemart.pk/', note: 'Partner bank & installment banners' },
  { slug: 'al-fatah', name: 'Al-Fatah', href: 'https://alfatah.com.pk/', note: 'Storefront bank & payment offers' },
  { slug: 'shophive', name: 'Shophive', href: 'https://www.shophive.com/', note: 'Official credit card & deal promos' },
];

export default function BankOffersPage() {
  const [offers, setOffers] = useState<BankOfferItem[]>([]);
  const [stores, setStores] = useState<StoreItem[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('all');
  const [selectedBank, setSelectedBank] = useState<string>('all');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;

    async function loadData() {
      try {
        setLoading(true);
        const [offersRes, storesRes] = await Promise.all([
          apiClient.get('/api/v1/bank-offers', {
            params: {
              ...(selectedStoreId !== 'all' ? { storeId: selectedStoreId } : {}),
              ...(selectedBank !== 'all' ? { bankName: selectedBank } : {}),
            },
          }),
          apiClient.get('/api/v1/stores'),
        ]);

        if (mounted) {
          setOffers(offersRes.data?.data ?? []);
          setStores(storesRes.data?.data ?? []);
        }
      } catch {
        if (mounted) setOffers([]);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    loadData();
    return () => {
      mounted = false;
    };
  }, [selectedStoreId, selectedBank]);

  const uniqueBanks = Array.from(new Set(offers.map((o) => o.bank_name).filter(Boolean)));
  const activeOffers = offers.filter((o) => {
    if (!o.is_active) return false;
    if (o.valid_until && new Date(o.valid_until) < new Date()) return false;
    return true;
  });

  const activeStoreSlugs = new Set(activeOffers.map((o) => o.store?.slug).filter(Boolean));
  const directoryStores = OFFICIAL_BANK_PROMOS.filter(
    (s) => selectedStoreId === 'all' || !activeStoreSlugs.has(s.slug)
  );

  return (
    <div className="container-section py-10 lg:py-14">
      {/* Header */}
      <div className="mb-8 max-w-2xl">
        <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/20 text-xs font-semibold mb-3.5">
          <CreditCard className="w-3.5 h-3.5" />
          Live-Verified Card Discounts &amp; Cashback
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-extrabold text-[#111111] tracking-tight">
          Bank &amp; Card Offers
        </h1>
        <p className="text-sm sm:text-base text-[#57534E] mt-2">
          Only real, live-verified bank card discounts published on Pakistan&apos;s top 5 stores — checked automatically daily with zero expired placeholders.
        </p>
      </div>

      {/* Filter controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mb-6 sm:mb-8">
        <div className="flex items-center gap-2 overflow-x-auto pb-2 sm:pb-0 -mx-4 px-4 sm:mx-0 sm:px-0 no-scrollbar flex-1">
          <button
            type="button"
            onClick={() => setSelectedStoreId('all')}
            className={cn(
              'px-4 py-2 min-h-[40px] rounded-full text-xs font-medium whitespace-nowrap transition-all border shrink-0 cursor-pointer',
              selectedStoreId === 'all'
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
              onClick={() => setSelectedStoreId(store.id)}
              className={cn(
                'px-4 py-2 min-h-[40px] rounded-full text-xs font-medium whitespace-nowrap transition-all flex items-center gap-1.5 border shrink-0 cursor-pointer',
                selectedStoreId === store.id
                  ? 'bg-[#111111] text-white border-[#111111]'
                  : 'bg-[#F5F5F4] border-transparent text-[#57534E] hover:bg-[#E7E5E4] hover:text-[#111111]'
              )}
            >
              {store.name}
            </button>
          ))}
        </div>

        {uniqueBanks.length > 0 && (
          <select
            value={selectedBank}
            onChange={(e) => setSelectedBank(e.target.value)}
            className="h-11 sm:h-9 px-4 bg-white border border-[#E7E5E4] rounded-full text-base sm:text-xs font-medium text-[#111111] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10"
          >
            <option value="all">All Banks</option>
            {uniqueBanks.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Live Verified Cards */}
      {loading ? (
        <div className="py-16 flex justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#111111]" />
        </div>
      ) : activeOffers.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6 mb-12">
          {activeOffers.map((offer) => {
            const discountLabel = offer.discount_percent
              ? `${offer.discount_percent}% OFF`
              : offer.cashback_percent
                ? `${offer.cashback_percent}% Cashback`
                : 'Special Discount';
            const verifiedLabel = offer.last_verified_at
              ? formatRelativeFreshness(offer.last_verified_at)
              : '';
            const sourceHref = safeExternalUrl(offer.source_url) || safeExternalUrl(offer.store?.base_url);

            return (
              <div
                key={offer.id}
                className="group flex flex-col justify-between p-6 rounded-2xl border border-[#E7E5E4] bg-white hover:border-[#D6D3D1] hover:shadow-[0_12px_32px_-12px_rgba(17,17,17,0.1)] transition-all"
              >
                <div>
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="flex items-center gap-2.5">
                      <div className="w-10 h-10 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] text-[#111111] flex items-center justify-center shrink-0">
                        <CreditCard className="w-5 h-5" />
                      </div>
                      <div>
                        <h4 className="font-display text-sm font-bold text-[#111111]">{offer.bank_name}</h4>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          {offer.card_type && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#F5F5F4] text-[#57534E]">
                              {offer.card_type}
                            </span>
                          )}
                          <span className="text-[11px] text-[#78716C]">
                            at {offer.store?.name || 'Partner Store'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <span className="font-price text-base font-extrabold text-[#16A34A] shrink-0 tabular-nums">
                      {discountLabel}
                    </span>
                  </div>

                  <p className="text-sm font-medium text-[#111111] mb-3 line-clamp-3">
                    {offer.description || `Get ${discountLabel} when paying with ${offer.bank_name} cards.`}
                  </p>

                  {verifiedLabel && (
                    <p className="flex items-center gap-1 text-xs text-[#78716C]">
                      <Clock className="w-3 h-3" />
                      <span>{verifiedLabel}</span>
                    </p>
                  )}
                </div>

                <div className="mt-4 pt-4 border-t border-[#F5F5F4] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 text-[11px] text-[#16A34A] font-semibold">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Live Verified</span>
                  </div>

                  {sourceHref && (
                    <Button asChild variant="outline" size="sm" className="h-8 gap-1 text-xs rounded-full">
                      <a href={sourceHref} target="_blank" rel="noopener noreferrer nofollow">
                        Verify on Store
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-[#E7E5E4] bg-[#F5F5F4]/40 p-8 mb-10">
          <div className="flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-[#16A34A] shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-[#111111]">
                No live bank card promos published for this filter today
              </h2>
              <p className="text-xs sm:text-sm text-[#57534E] mt-1">
                We removed all outdated placeholder bank offers so you only ever see real, active promotions verified directly from retailer pages. Check the official links below or browse live price drops.
              </p>
              <Button asChild variant="default" size="sm" className="rounded-full mt-4 bg-[#111111] text-white hover:bg-[#27272A]">
                <Link href="/coupons">Explore Live Price Drops</Link>
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Honest Official Bank & Card Promos Directory */}
      {directoryStores.length > 0 && (
        <section aria-labelledby="official-bank-directory">
          <h2 id="official-bank-directory" className="font-display text-lg sm:text-xl font-bold text-[#111111] mb-4">
            Check Official Bank &amp; Card Promos
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
            {directoryStores.map((s) => (
              <a
                key={s.slug}
                href={s.href}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="flex items-center justify-between gap-3 p-4 rounded-2xl border border-[#E7E5E4] bg-white hover:border-[#111111] transition-colors"
              >
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold text-[#111111]">{s.name}</p>
                  <p className="text-xs text-[#78716C] mt-0.5">{s.note}</p>
                </div>
                <ExternalLink className="w-4 h-4 text-[#57534E] shrink-0" />
              </a>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
