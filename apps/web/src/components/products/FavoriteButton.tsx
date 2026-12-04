'use client';

import React, { useState } from 'react';
import { Heart } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useFavorites } from '@/contexts/FavoritesContext';
import { cn } from '@/utils/cn';

interface FavoriteButtonProps {
  variantId?: string | null;
  className?: string;
  size?: 'sm' | 'default' | 'icon';
}

export function FavoriteButton({ variantId, className, size = 'icon' }: FavoriteButtonProps) {
  const { isFavorited, toggleFavorite } = useFavorites();
  const [submitting, setSubmitting] = useState(false);

  const favorited = isFavorited(variantId);

  const handleToggle = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    if (!variantId || submitting) return;

    try {
      setSubmitting(true);
      await toggleFavorite(variantId);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Button
      variant="ghost"
      size={size}
      className={cn(
        'w-8 h-8 rounded-full bg-white/95 border border-[#E7E5E4] shadow-sm hover:bg-white hover:border-[#D6D3D1] transition-all active:scale-95',
        className
      )}
      onClick={handleToggle}
      disabled={!variantId || submitting}
      aria-label={favorited ? 'Remove from favorites' : 'Add to favorites'}
      title={!variantId ? 'No variant available to favorite' : favorited ? 'Remove from favorites' : 'Add to favorites'}
    >
      <Heart
        className={cn(
          'w-4 h-4 transition-colors',
          favorited ? 'fill-rose-500 text-rose-500' : 'text-[#57534E] hover:text-[#111111]'
        )}
      />
    </Button>
  );
}
