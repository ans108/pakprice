'use client';

import React, { useState, useMemo, useEffect } from 'react';
import Image from 'next/image';
import type { ProductWithRelations, ProductVariant } from '@/types';

// ── SVG placeholder (inline — no external URL dependency) ────

function ImagePlaceholder({ className }: { className?: string }) {
  return (
    <div
      className={`flex flex-col items-center justify-center bg-muted text-muted-foreground ${className ?? ''}`}
      aria-label="No product image available"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="w-12 h-12 opacity-30"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1}
          d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
        />
      </svg>
      <span className="mt-2 text-xs">No image</span>
    </div>
  );
}

// ── URL validation ────────────────────────────────────────────

/**
 * Returns true only if `url` is a parseable HTTP(S) URL pointing to an actual asset path.
 * Rejects root domains (e.g. "https://images.priceoye.pk/") and non-HTTP(S) schemes.
 */
function isValidHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (!parsed.pathname || parsed.pathname === '/' || parsed.pathname.length <= 1) return false;
    return true;
  } catch {
    return false;
  }
}

function shouldBypassOptimizer(url: string): boolean {
  // Shophive hotlink-protects server/referer requests; direct browser load with no-referrer succeeds reliably
  return /shophive\.com/i.test(url) || url.startsWith('http://');
}

// ── Props ─────────────────────────────────────────────────────

interface ProductImageProps {
  product: Pick<ProductWithRelations, 'name' | 'image_url'> & { fallback_images?: string[] };
  variant?: Pick<ProductVariant, 'image_url' | 'color'> | null;
  /** Optional ordered fallback URLs tried automatically on onError */
  fallbackImages?: Array<string | null | undefined>;
  /** Optional callback fired when a candidate URL fails to load */
  onImageError?: (failedUrl: string) => void;
  className?: string;
  /** Image fill mode — use "fill" inside a positioned container */
  fill?: boolean;
  width?: number;
  height?: number;
  priority?: boolean;
}

/**
 * ProductImage — safe image component with ordered multi-URL fallback:
 *   1. variant.image_url
 *   2. product.image_url
 *   3. fallbackImages / product.fallback_images
 *   4. SVG placeholder (inline — never broken)
 *
 * Always sets referrerPolicy="no-referrer" so external retailer CDNs do not
 * return HTTP 403 due to hotlink Referer blocking.
 */
export default function ProductImage({
  product,
  variant,
  fallbackImages,
  onImageError,
  className = '',
  fill = false,
  width = 400,
  height = 400,
  priority = false,
}: ProductImageProps) {
  const candidates = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const add = (u?: string | null) => {
      if (!isValidHttpUrl(u)) return;
      const trimmed = u.trim();
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        list.push(trimmed);
      }
    };
    add(variant?.image_url);
    add(product.image_url);
    for (const u of fallbackImages ?? []) add(u);
    for (const u of product.fallback_images ?? []) add(u);
    return list;
  }, [variant?.image_url, product.image_url, product.fallback_images, fallbackImages]);

  const candidatesKey = candidates.join('|');
  const [candidateIndex, setCandidateIndex] = useState(0);

  useEffect(() => {
    setCandidateIndex(0);
  }, [candidatesKey]);

  const currentSrc = candidateIndex < candidates.length ? candidates[candidateIndex] : null;

  const handleError = () => {
    if (currentSrc) {
      onImageError?.(currentSrc);
    }
    setCandidateIndex((prev) => prev + 1);
  };

  if (!currentSrc) {
    return (
      <ImagePlaceholder
        className={
          fill
            ? `absolute inset-0 w-full h-full ${className}`
            : `rounded-lg ${className}`
        }
      />
    );
  }

  const altText = variant?.color
    ? `${product.name} — ${variant.color}`
    : product.name;
  const unoptimized = shouldBypassOptimizer(currentSrc);

  if (fill) {
    return (
      <Image
        src={currentSrc}
        alt={altText}
        fill
        unoptimized={unoptimized}
        referrerPolicy="no-referrer"
        className={`object-contain ${className}`}
        onError={handleError}
        priority={priority}
        sizes="(max-width: 768px) 100vw, 50vw"
      />
    );
  }

  return (
    <Image
      src={currentSrc}
      alt={altText}
      width={width}
      height={height}
      unoptimized={unoptimized}
      referrerPolicy="no-referrer"
      className={`object-contain ${className}`}
      onError={handleError}
      priority={priority}
    />
  );
}
