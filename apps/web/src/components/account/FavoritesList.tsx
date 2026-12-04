'use client';

import React from 'react';
import Link from 'next/link';
import { Loader2, Trash2, HeartCrack, Store, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useFavorites } from '@/contexts/FavoritesContext';
import { cn } from '@/utils/cn';

export function FavoritesList() {
  const { favorites, loading, removeFavorite } = useFavorites();

  if (loading) {
    return (
      <div className="flex justify-center p-12">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (favorites.length === 0) {
    return (
      <div className="bg-card border border-border rounded-2xl p-12 flex flex-col items-center justify-center text-center shadow-sm">
        <HeartCrack className="w-14 h-14 text-muted-foreground/30 mb-4" />
        <h2 className="text-xl font-bold text-foreground mb-2">No favorites yet</h2>
        <p className="text-sm text-muted-foreground mb-6 max-w-sm">
          Save products and configurations to your favorites to monitor prices across stores.
        </p>
        <Button asChild>
          <Link href="/search">Browse Products</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="bg-card border border-border rounded-2xl p-6 shadow-sm">
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-bold text-foreground">My Favorites</h2>
        <span className="text-xs text-[#78716C] font-price tabular-nums">
          {favorites.length} {favorites.length === 1 ? 'item' : 'items'} saved
        </span>
      </div>

      <div className="divide-y divide-[#E7E5E4]">
        {favorites.map((fav) => {
          const product = fav.product;
          if (!product) return null;

          return (
            <div
              key={fav.id}
              className="py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 group"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-16 h-16 bg-[#F5F5F4] rounded-xl border border-[#E7E5E4] shrink-0 flex items-center justify-center overflow-hidden p-1.5">
                  {product.image_url ? (
                    <img
                      src={product.image_url}
                      alt={product.name}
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
                      <Store className="w-3 h-3 text-[#78716C]" />
                      <span>Best offer at <span className="font-medium text-[#111111]">{fav.source_store.name}</span></span>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between sm:justify-end w-full sm:w-auto gap-4 pl-20 sm:pl-0">
                <div className="flex flex-col sm:items-end">
                  {fav.lowest_price !== null && fav.lowest_price !== undefined ? (
                    <>
                      <span className="text-[11px] text-[#78716C]">From</span>
                      <span className="font-price text-base font-bold text-[#111111] tabular-nums">
                        Rs. {fav.lowest_price.toLocaleString('en-PK')}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs font-medium text-[#78716C]">No current price</span>
                  )}

                  <span
                    className={cn(
                      'text-[10px] font-semibold mt-0.5',
                      fav.in_stock ? 'text-[#16A34A]' : 'text-rose-600'
                    )}
                  >
                    {fav.in_stock ? 'In Stock' : 'Out of Stock'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <Button asChild variant="outline" size="sm" className="h-8 px-3.5 text-xs rounded-full">
                    <Link href={`/products/${product.slug}`}>View</Link>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-[#78716C] hover:text-rose-600 hover:bg-rose-50 rounded-full"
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
