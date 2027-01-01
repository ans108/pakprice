'use client';

import React from 'react';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { FavoritesList } from '@/components/account/FavoritesList';
import { AccountListSkeleton } from '@/components/skeletons';

export default function AccountFavoritesPage() {
  return (
    <AuthGuard
      fallback={
        <div className="container-section py-8 sm:py-12 max-w-4xl">
          <AccountListSkeleton rows={4} />
        </div>
      }
    >
      <div className="container-section py-8 sm:py-12 max-w-4xl">
        <div className="mb-8">
          <Link
            href="/account"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#78716C] hover:text-[#111111] transition-colors mb-3"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            Back to Account Dashboard
          </Link>
          <h1 className="font-display text-3xl font-extrabold text-[#111111] tracking-tight">Saved Favorites</h1>
          <p className="text-sm text-[#57534E] mt-1">
            Track and compare the lowest listed prices for your saved products and configurations.
          </p>
        </div>

        <FavoritesList />
      </div>
    </AuthGuard>
  );
}
