'use client';

import React from 'react';
import Link from 'next/link';
import { Loader2, Trash2, Heart, Store } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useFavorites } from '@/contexts/FavoritesContext';
import { cn } from '@/utils/cn';

export function FavoritesList() {
  const { favorites, loading, removeFavorite } = useFavorites();

  if (loading) {
    return (
      <div className="bg-white border border-[#E7E5E4] rounded-2xl p-12 flex justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-[#111111]" />
      </div>
    );
  }

  if (favorites.length === 0) {
    return (
      <div className="bg-white border border-[#E7E5E4] rounded-2xl px-6 py-14 flex flex-col items-center justify-center text-center">
        <div className="w-14 h-14 rounded-2xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center mb-4">
          <Heart className="w-6 h-6 text-[#57534E]" aria-hidden="true" />
        </div>
        <h2 className="font-display text-lg font-bold text-[#111111]">No saved favorites yet</h2>
        <p className="text-sm text-[#57534E] mt-1.5 mb-6 max-w-sm">
          Tap the heart icon on any product to track prices across stores here.
        </p>
        <Button
          asChild
          className="h-10 px-6 rounded-full bg-[#111111] text-white hover:bg-[#27272A] text-sm font-semibold"
        >
          <Link href="/search">Explore Products</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#E7E5E4] rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b border-[#F5F5F4] flex items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-[#111111]">Saved Favorites</h2>
          <p className="text-xs text-[#78716C] mt-0.5">
            Products you&apos;re keeping an eye on across 5 stores.
          </p>
        </div>
        <span className="text-xs font-medium text-[#78716C] font-price tabular-nums shrink-0">
          {favorites.length} {favorites.length === 1 ? 'item' : 'items'}
        </span>
      </div>

      <div className="divide-y divide-[#F5F5F4]">
        {favorites.map((fav) => {
          const product = fav.product;
          if (!product) return null;

          return (
            <div
              key={fav.id}
              className="px-6 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 hover:bg-[#FAFAFA] transition-colors"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-14 h-14 bg-[#F5F5F4] rounded-xl border border-[#E7E5E4] shrink-0 flex items-center justify-center overflow-hidden p-1.5">
                  {product.image_url ? (
                    <img
                      src={product.image_url}
                      alt={product.name}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                      className="object-contain w-full h-full mix-blend-multiply"
                    />
                  ) : (
                    <div className="w-full h-full bg-[#F5F5F4]" />
                  )}
                </div>

                <div className="min-w-0">
                  <Link
                    href={`/products/${product.slug}`}
                    className="font-semibold text-sm text-[#111111] hover:underline transition-colors line-clamp-1"
                  >
                    {product.name}
                  </Link>
                  <div className="text-xs text-[#78716C] mt-0.5">
                    Variant: <span className="font-medium text-[#57534E]">{fav.variant?.name || 'Default'}</span>
                  </div>

                  {fav.source_store && (
                    <div className="flex items-center gap-1.5 text-xs text-[#78716C] mt-1">
                      <Store className="w-3 h-3 text-[#78716C]" aria-hidden="true" />
                      <span>
                        Best at <span className="font-medium text-[#111111]">{fav.source_store.name}</span>
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between sm:justify-end w-full sm:w-auto gap-4 pl-[72px] sm:pl-0 shrink-0">
                <div className="flex flex-col sm:items-end">
                  {fav.lowest_price !== null && fav.lowest_price !== undefined ? (
                    <span className="font-price text-sm sm:text-base font-bold text-[#111111] tabular-nums whitespace-nowrap">
                      Rs. {fav.lowest_price.toLocaleString('en-PK')}
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-[#78716C]">No current price</span>
                  )}

                  <span
                    className={cn(
                      'text-[11px] font-medium mt-0.5',
                      fav.in_stock ? 'text-[#16A34A]' : 'text-[#DC2626]'
                    )}
                  >
                    {fav.in_stock ? 'In Stock' : 'Out of Stock'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <Button
                    asChild
                    variant="outline"
                    size="sm"
                    className="h-8 px-3.5 text-xs rounded-full border-[#E7E5E4]"
                  >
                    <Link href={`/products/${product.slug}`}>View</Link>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-[#78716C] hover:text-[#DC2626] hover:bg-[#FEF2F2] rounded-full"
                    onClick={() => removeFavorite(fav.variant_id)}
                    aria-label="Remove from favorites"
                    title="Remove favorite"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
