'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { CreditCard, ExternalLink, Filter, Loader2, Store, Calendar, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import apiClient from '@/lib/axios';
import { cn } from '@/utils/cn';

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
      } catch (err) {
        console.error('Failed to load bank offers:', err);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    loadData();
    return () => {
      mounted = false;
    };
  }, [selectedStoreId, selectedBank]);

  // Derive unique banks for filter
  const uniqueBanks = Array.from(new Set(offers.map((o) => o.bank_name).filter(Boolean)));

  const activeOffers = offers.filter((o) => {
    if (!o.is_active) return false;
    if (o.valid_until && new Date(o.valid_until) < new Date()) return false;
    return true;
  });

  return (
    <div className="container-section py-10 lg:py-14">
      {/* Header */}
      <div className="mb-8 max-w-2xl">
        <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/20 text-xs font-semibold mb-3.5">
          <CreditCard className="w-3.5 h-3.5" />
          Card Discounts &amp; Cashback
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-extrabold text-[#111111] tracking-tight">
          Bank &amp; Card Offers
        </h1>
        <p className="text-sm sm:text-base text-[#57534E] mt-2">
          Save on electronics and online orders when paying with eligible debit and credit cards from leading Pakistani banks.
        </p>
      </div>

      {/* Filter controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mb-6 sm:mb-8">
        <div className="flex items-center gap-2 overflow-x-auto pb-2 sm:pb-0 -mx-4 px-4 sm:mx-0 sm:px-0 no-scrollbar flex-1">
          <button
            onClick={() => setSelectedStoreId('all')}
            className={cn(
              'px-4 py-2 min-h-[40px] rounded-full text-xs font-medium whitespace-nowrap transition-all border shrink-0',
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
              onClick={() => setSelectedStoreId(store.id)}
              className={cn(
                'px-4 py-2 min-h-[40px] rounded-full text-xs font-medium whitespace-nowrap transition-all flex items-center gap-1.5 border shrink-0',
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

      {/* Content */}
      {loading ? (
        <div className="py-20 flex justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#111111]" />
        </div>
      ) : activeOffers.length === 0 ? (
        <div className="rounded-2xl border border-[#E7E5E4] bg-[#F5F5F4]/40 p-12 text-center max-w-lg mx-auto">
          <CreditCard className="w-11 h-11 text-[#78716C] mx-auto mb-3" />
          <h3 className="font-display text-lg font-bold text-[#111111]">No active bank offers available</h3>
          <p className="text-xs text-[#57534E] mt-1 mb-6">
            There are currently no active bank card promotions for the selected filter. Check back soon for updated partner deals!
          </p>
          <Button asChild variant="outline" className="rounded-full">
            <Link href="/search">Browse Products</Link>
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
          {activeOffers.map((offer) => {
            const discountLabel = offer.discount_percent
              ? `${offer.discount_percent}% OFF`
              : offer.cashback_percent
              ? `${offer.cashback_percent}% Cashback`
              : 'Special Discount';

            const expiryDate = offer.valid_until
              ? new Date(offer.valid_until).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })
              : 'Ongoing promotion';

            return (
              <div
                key={offer.id}
                className="group relative flex flex-col justify-between p-6 rounded-2xl border border-[#E7E5E4] bg-white hover:border-[#D6D3D1] hover:shadow-[0_12px_32px_-12px_rgba(17,17,17,0.1)] transition-all"
              >
                <div>
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="flex items-center gap-2.5">
                      <div className="w-10 h-10 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] text-[#111111] flex items-center justify-center shrink-0">
                        <CreditCard className="w-5 h-5" />
                      </div>
                      <div>
                        <h4 className="font-display text-sm font-bold text-[#111111]">{offer.bank_name}</h4>
                        <div className="flex items-center gap-1.5 mt-0.5">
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

                  <p className="text-sm font-semibold text-[#111111] mb-2 line-clamp-2">
                    {offer.description || `Get ${discountLabel} when paying with ${offer.bank_name} cards.`}
                  </p>

                  <div className="space-y-1 my-3 text-xs text-[#78716C] font-price tabular-nums">
                    {offer.min_purchase && (
                      <p>&bull; Min. spend: Rs. {offer.min_purchase.toLocaleString('en-PK')}</p>
                    )}
                    {offer.max_discount && (
                      <p>&bull; Max. savings cap: Rs. {offer.max_discount.toLocaleString('en-PK')}</p>
                    )}
                    <p className="flex items-center gap-1 font-sans">
                      <Calendar className="w-3 h-3 text-[#78716C]" />
                      <span>Valid until: {expiryDate}</span>
                    </p>
                  </div>
                </div>

                <div className="mt-4 pt-4 border-t border-[#F5F5F4] flex items-center justify-between">
                  <div className="flex items-center gap-1 text-[11px] text-[#16A34A] font-semibold">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Verified Bank Partner</span>
                  </div>

                  {offer.store?.base_url && (
                    <Button asChild variant="ghost" size="sm" className="h-8 gap-1 text-xs rounded-full">
                      <a
                        href={offer.store.base_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1"
                      >
                        Visit {offer.store.name}
                        <ExternalLink className="w-3 h-3" />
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
