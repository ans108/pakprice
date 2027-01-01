'use client';

import React from 'react';
import { extractTvSizeInchesFromVariant } from '@pakprice/shared';
import type { ProductVariantWithPrices } from '@/types';
import { cn } from '@/utils/cn';

interface VariantSelectorProps {
  variants: ProductVariantWithPrices[];
  selectedId: string | null;
  onChange: (variantId: string) => void;
  categorySlug?: string;
}

export function getVariantStoreCount(variant: ProductVariantWithPrices): number {
  const storeKeys = new Set<string>();
  for (const p of variant.prices || []) {
    if (!p || typeof p.price !== 'number' || p.price <= 0) continue;
    const key = String((p as any).store_id || (p as any).store?.id || (p as any).store?.slug || p.id);
    storeKeys.add(key);
  }
  return storeKeys.size;
}

export function isTvSizeVariantList(
  variants: ProductVariantWithPrices[],
  categorySlug?: string
): boolean {
  if ((categorySlug || '').toLowerCase() !== 'tvs') return false;
  return variants.some((v) => extractTvSizeInchesFromVariant(v) !== null);
}

export function formatVariantConfigLabel(
  variant: ProductVariantWithPrices,
  includeColor = false,
  categorySlug?: string
): string {
  if ((categorySlug || '').toLowerCase() === 'tvs') {
    const inches = extractTvSizeInchesFromVariant(variant);
    if (inches !== null) return `${inches}"`;
  }
  const parts: string[] = [];
  if (variant.ram_gb !== null && variant.ram_gb !== undefined) {
    parts.push(`${variant.ram_gb}GB`);
  }
  if (variant.storage_gb !== null && variant.storage_gb !== undefined) {
    parts.push(
      variant.storage_gb >= 1024
        ? `${variant.storage_gb / 1024}TB`
        : `${variant.storage_gb}GB`
    );
  }
  const baseSpec = parts.join(' / ');
  if (baseSpec) {
    if (includeColor && variant.color && variant.color.trim()) {
      return `${baseSpec} (${variant.color.trim()})`;
    }
    return baseSpec;
  }
  if (variant.color && variant.color.trim()) return variant.color.trim();
  return variant.name && variant.name !== 'Default' ? variant.name : 'Standard';
}

/**
 * VariantSelector — Pure-White Editorial Jet Black configuration pill bar.
 *
 * Displays every available variant as a touch-friendly 44px+ pill with its exact
 * RAM/Storage or TV Screen Size label (`32"`, `40"`, `43"`, `50"`) and store offer count badge.
 */
export default function VariantSelector({
  variants,
  selectedId,
  onChange,
  categorySlug,
}: VariantSelectorProps) {
  if (variants.length === 0) return null;

  const isTvSizes = isTvSizeVariantList(variants, categorySlug);

  if (variants.length === 1) {
    const count = getVariantStoreCount(variants[0]);
    const label = formatVariantConfigLabel(variants[0], true, categorySlug);
    return (
      <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full border border-[#E7E5E4] bg-[#F5F5F4]/70 text-xs sm:text-sm font-medium text-[#111111]">
        <span>{label}</span>
        {count > 0 && (
          <span className="px-2 py-0.5 rounded-full bg-white border border-[#E7E5E4] text-[11px] font-semibold text-[#57534E] tabular-nums">
            {count} {count === 1 ? 'store' : 'stores'}
          </span>
        )}
      </div>
    );
  }

  // Detect whether multiple variants share identical base labels so we never render duplicate ambiguous pills.
  const baseLabelCounts = new Map<string, number>();
  for (const v of variants) {
    const lbl = formatVariantConfigLabel(v, false, categorySlug);
    baseLabelCounts.set(lbl, (baseLabelCounts.get(lbl) || 0) + 1);
  }

  const ordered = [...variants].sort((a, b) => {
    if (isTvSizes) {
      const sizeA = extractTvSizeInchesFromVariant(a) ?? Number.MAX_SAFE_INTEGER;
      const sizeB = extractTvSizeInchesFromVariant(b) ?? Number.MAX_SAFE_INTEGER;
      if (sizeA !== sizeB) return sizeA - sizeB;
      return getVariantStoreCount(b) - getVariantStoreCount(a);
    }
    const stoA = a.storage_gb ?? Number.MAX_SAFE_INTEGER;
    const stoB = b.storage_gb ?? Number.MAX_SAFE_INTEGER;
    if (stoA !== stoB) return stoA - stoB;
    const ramA = a.ram_gb ?? Number.MAX_SAFE_INTEGER;
    const ramB = b.ram_gb ?? Number.MAX_SAFE_INTEGER;
    if (ramA !== ramB) return ramA - ramB;
    return getVariantStoreCount(b) - getVariantStoreCount(a);
  });

  const selected = ordered.find((v) => v.id === selectedId) ?? ordered[0];

  const getDistinctLabel = (variant: ProductVariantWithPrices): string => {
    const base = formatVariantConfigLabel(variant, false, categorySlug);
    if ((baseLabelCounts.get(base) || 0) <= 1) return base;
    const vName = (variant.name || '').toLowerCase();
    if (/\bnon[\s-]*pta\b/i.test(vName)) return `${base} (Non-PTA)`;
    if (/\bjv\b/i.test(vName)) return `${base} (JV)`;
    if (/\bpta\b/i.test(vName)) return `${base} (PTA)`;
    if (variant.color && variant.color.trim()) return `${base} (${variant.color.trim()})`;
    if (variant.model_number && variant.model_number.trim() && !/^tm-/i.test(variant.model_number.trim())) {
      return `${base} (${variant.model_number.trim()})`;
    }
    return base;
  };

  return (
    <div
      className="flex flex-wrap gap-2"
      role="radiogroup"
      aria-label={isTvSizes ? 'Select screen size' : 'Select configuration'}
    >
      {ordered.map((variant) => {
        const isActive = variant.id === selected.id;
        const label = getDistinctLabel(variant);
        const storeCount = getVariantStoreCount(variant);

        return (
          <button
            key={variant.id}
            type="button"
            role="radio"
            aria-checked={isActive}
            onClick={() => onChange(variant.id)}
            className={cn(
              'inline-flex items-center gap-2 px-4 py-2 min-h-[44px] rounded-full border text-sm font-medium transition-all cursor-pointer',
              isActive
                ? 'border-[#111111] bg-[#111111] text-white shadow-sm'
                : 'border-[#E7E5E4] bg-white text-[#111111] hover:border-[#111111]'
            )}
          >
            <span className="whitespace-nowrap tabular-nums">{label}</span>
            <span
              className={cn(
                'px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums whitespace-nowrap',
                isActive
                  ? 'bg-white/15 text-white'
                  : 'bg-[#F5F5F4] text-[#78716C]'
              )}
            >
              {storeCount} {storeCount === 1 ? 'store' : 'stores'}
            </span>
          </button>
        );
      })}
    </div>
  );
}
