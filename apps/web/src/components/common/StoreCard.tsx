import React from 'react';
import { ExternalLink } from 'lucide-react';
import { cn } from '@/utils/cn';
import { safeExternalUrl } from '@/utils/url';
import type { Store } from '@/types';

interface StoreCardProps {
  store: Store;
  className?: string;
}

/** Generate consistent initials-based avatar for stores without a logo */
function StoreInitials({ name }: { name: string }) {
  const initials = name
    .split(/[\s.\-_]/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

  return (
    <div className="w-11 h-11 rounded-xl bg-[#F5F5F4] text-[#111111] flex items-center justify-center font-display font-bold text-sm flex-shrink-0 border border-[#E7E5E4]">
      {initials}
    </div>
  );
}

/**
 * Displays a single store card.
 * Image handling: if logo_url is null or fails to load, shows text initials fallback.
 * Per design rules: never display broken or empty image URLs.
 */
export default function StoreCard({ store, className }: StoreCardProps) {
  const safeHref = safeExternalUrl(store.base_url) || '#';
  return (
    <a
      href={safeHref}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'group flex items-center gap-4 p-4 rounded-2xl border border-[#E7E5E4] bg-white',
        'hover:border-[#111111]/40 hover:shadow-[0_8px_24px_-8px_rgba(17,17,17,0.1)]',
        'transition-all duration-200 cursor-pointer',
        className
      )}
      aria-label={`Visit ${store.name}`}
    >
      {/* Store logo or initials fallback */}
      <StoreInitials name={store.name} />

      {/* Store info */}
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-sm text-[#111111] truncate">{store.name}</p>
        <p className="text-xs text-[#78716C] truncate mt-0.5">
          {store.base_url.replace(/^https?:\/\//, '')}
        </p>
      </div>

      {/* External link indicator */}
      <ExternalLink
        className="w-4 h-4 text-[#78716C] group-hover:text-[#111111] transition-colors flex-shrink-0"
        aria-hidden="true"
      />
    </a>
  );
}
