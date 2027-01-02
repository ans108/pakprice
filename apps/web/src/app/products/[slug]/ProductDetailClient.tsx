'use client';

import React, { useState } from 'react';
import {
  Tag,
  Cpu,
  HardDrive,
  Palette,
  Hash,
  Barcode,
  Bell,
  Monitor,
  Battery,
  Zap,
  Wifi,
  Layers,
  Share2,
  Check,
} from 'lucide-react';
import { ON_DEMAND_STALE_MS, isOfferOlderThan } from '@pakprice/shared';
import type { ProductVariantWithPrices, ProductWithRelations, ProductPriceStats30d } from '@/types';
import { productService } from '@/services/productService';
import { recordRecentProduct } from '@/lib/recentActivity';
import ProductImage from '@/components/products/ProductImage';
import VariantSelector, { formatVariantConfigLabel, getVariantStoreCount, isTvSizeVariantList } from '@/components/products/VariantSelector';
import { StoreOfferMatrix } from '@/components/products/StoreOfferMatrix';
import { PriceHistoryChart } from '@/components/products/PriceHistoryChart';
import { FavoriteButton } from '@/components/products/FavoriteButton';
import { CompareButton } from '@/components/compare/CompareButton';
import { PriceAlertModal } from '@/components/products/PriceAlertModal';
import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';

interface ProductDetailClientProps {
  product: ProductWithRelations;
  variants: ProductVariantWithPrices[];
  priceStats?: ProductPriceStats30d | null;
}

/**
 * ProductDetailClient — balanced 2-zone product detail layout.
 * Left Column (lg:col-span-5): Image gallery, Specifications card, Market Deal Summary.
 * Right Column (lg:col-span-7): Title, actions, Best Price banner, Variant selector, Store Offers.
 * Bottom Zone (Full width): Price Intelligence & Store-by-Store comparison analytics.
 */
/**
 * Pick the default variant on PDP load:
 *  1. Highest count of active store offers (tie-broken by having in-stock offers)
 *  2. Lowest valid in-stock price (or lowest overall price if all offers OOS)
 * Ensures the user never lands on a 1-store orphan variant when another configuration has 2-4 stores.
 */
function pickDefaultVariantId(variants: ProductVariantWithPrices[]): string {
  if (!variants || variants.length === 0) return '';
  const ranked = [...variants].sort((a, b) => {
    const storesA = getVariantStoreCount(a);
    const storesB = getVariantStoreCount(b);
    if (storesA !== storesB) return storesB - storesA;

    const inStockA = (a.prices || []).filter((p: any) => p.in_stock && p.price > 0).map((p: any) => Number(p.price));
    const inStockB = (b.prices || []).filter((p: any) => p.in_stock && p.price > 0).map((p: any) => Number(p.price));

    const hasStockA = inStockA.length > 0 ? 1 : 0;
    const hasStockB = inStockB.length > 0 ? 1 : 0;
    if (hasStockA !== hasStockB) return hasStockB - hasStockA;

    const minA = inStockA.length > 0 ? Math.min(...inStockA) : Math.min(...(a.prices || []).map((p: any) => Number(p.price) || Infinity));
    const minB = inStockB.length > 0 ? Math.min(...inStockB) : Math.min(...(b.prices || []).map((p: any) => Number(p.price) || Infinity));
    if (minA !== minB) return minA - minB;

    return String(a.id).localeCompare(String(b.id));
  });
  return ranked[0]?.id ?? variants[0]?.id ?? '';
}

const BOT_UA_RE =
  /bot|crawl|spider|slurp|lighthouse|headless|bingpreview|googlebot|yandex|duckduckbot|facebookexternalhit|twitterbot|whatsapp/i;

export default function ProductDetailClient({ product, variants, priceStats }: ProductDetailClientProps) {
  const [variantsState, setVariantsState] = useState<ProductVariantWithPrices[]>(variants);
  const [selectedId, setSelectedId] = useState<string>(() => pickDefaultVariantId(variants));
  const [alertModalOpen, setAlertModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isCheckingLive, setIsCheckingLive] = useState(false);
  const [liveUpdatedPriceIds, setLiveUpdatedPriceIds] = useState<Set<string>>(() => new Set());
  const [hydratedNowMs, setHydratedNowMs] = useState<number | null>(null);
  const attemptedRefreshKeysRef = React.useRef<Set<string>>(new Set());
  const activeCheckKeyRef = React.useRef<string | null>(null);
  const variantsStateRef = React.useRef<ProductVariantWithPrices[]>(variants);

  React.useEffect(() => {
    setHydratedNowMs(Date.now());
  }, []);

  React.useEffect(() => {
    variantsStateRef.current = variantsState;
  }, [variantsState]);

  React.useEffect(() => {
    setVariantsState(variants);
    setSelectedId((prev) => (variants.some((v) => v.id === prev) ? prev : pickDefaultVariantId(variants)));
    setLiveUpdatedPriceIds(new Set());
  }, [variants]);

  const selected = variantsState.find((v) => v.id === selectedId) ?? variantsState[0] ?? null;

  React.useEffect(() => {
    recordRecentProduct({
      slug: product.slug,
      name: product.name,
      categorySlug: product.category?.slug,
      brandName: product.brand?.name,
    });
  }, [product.slug, product.name, product.category?.slug, product.brand?.name]);

  // Production-safe 15-minute runtime live refresh (strictly client-side, never SSR/bots).
  // Fires on initial hydration and whenever switching to another variant with offers >15 min old.
  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
    if (BOT_UA_RE.test(navigator.userAgent || '')) return;

    const currentVariantId = selected?.id;
    if (!currentVariantId) return;

    const refreshKey = `${product.slug}:${currentVariantId}`;
    if (attemptedRefreshKeysRef.current.has(refreshKey)) {
      setIsCheckingLive(activeCheckKeyRef.current === refreshKey);
      return;
    }

    const currentVariant = variantsStateRef.current.find((v) => v.id === currentVariantId);
    const hasStaleOffer = (currentVariant?.prices || []).some((p: any) =>
      isOfferOlderThan(p.last_scraped_at, ON_DEMAND_STALE_MS)
    );
    if (!hasStaleOffer) return;

    attemptedRefreshKeysRef.current.add(refreshKey);
    activeCheckKeyRef.current = refreshKey;
    setIsCheckingLive(true);

    let active = true;
    productService
      .refreshIfStale(product.slug, currentVariantId)
      .then((res) => {
        if (!active || !res?.refreshed) return;

        const updatedOffers = res.updatedOffers || [];
        const purgedIds = new Set(res.purgedPriceIds || []);
        if (updatedOffers.length === 0 && purgedIds.size === 0) return;

        const byPriceId = new Map(updatedOffers.map((o) => [o.id, o]));

        setVariantsState((prev) =>
          prev.map((v) => ({
            ...v,
            prices: (v.prices || [])
              .filter((p: any) => !purgedIds.has(p.id))
              .map((p: any) => {
                const upd = byPriceId.get(p.id);
                if (!upd) return p;
                return {
                  ...p,
                  price: upd.price,
                  original_price: upd.original_price,
                  discount_percent: upd.discount_percent,
                  in_stock: upd.in_stock,
                  product_url: upd.product_url || p.product_url,
                  last_scraped_at: upd.last_scraped_at,
                };
              }),
          }))
        );

        if (updatedOffers.length > 0) {
          setLiveUpdatedPriceIds((prev) => {
            const next = new Set(prev);
            for (const o of updatedOffers) next.add(o.id);
            return next;
          });
        }
      })
      .finally(() => {
        if (activeCheckKeyRef.current === refreshKey) {
          activeCheckKeyRef.current = null;
          if (active) setIsCheckingLive(false);
        }
      });

    return () => {
      active = false;
    };
  }, [product.slug, selected?.id]);

  const handleShare = async () => {
    const url = typeof window !== 'undefined' ? window.location.href : '';
    const title = `${product.name} Price in Pakistan | PakPrice`;
    const text = lowestPrice
      ? `Check out ${product.name} starting at Rs. ${lowestPrice.toLocaleString()} on PakPrice!`
      : `Check out ${product.name} price comparison on PakPrice!`;

    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({ title, text, url });
        return;
      } catch {
        // User cancelled or share failed, fallback to clipboard
      }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      } catch {
        // Clipboard failed fallback
      }
    }
  };

  // Best Price selection: strictly fresh eligible in-stock offers with valid product URLs.
  const freshInStockPrices = selected?.prices?.filter((p: any) => {
    if (!p.in_stock || !p.price || p.price <= 0 || !p.product_url) return false;
    const isStale =
      hydratedNowMs !== null && p.last_scraped_at
        ? hydratedNowMs - new Date(p.last_scraped_at).getTime() > 72 * 60 * 60 * 1000
        : false;
    return !isStale;
  }) ?? [];

  const lowestPrice = freshInStockPrices.length > 0
    ? Math.min(...freshInStockPrices.map((p: any) => p.price))
    : null;

  // Stale in-stock prices for informational display only
  const staleInStockPrices = selected?.prices?.filter((p: any) => {
    if (!p.in_stock || !p.price || p.price <= 0 || !p.product_url) return false;
    const isStale =
      hydratedNowMs !== null && p.last_scraped_at
        ? hydratedNowMs - new Date(p.last_scraped_at).getTime() > 72 * 60 * 60 * 1000
        : false;
    return isStale;
  }) ?? [];

  const lowestStalePrice = staleInStockPrices.length > 0
    ? Math.min(...staleInStockPrices.map((p: any) => p.price))
    : null;

  // Extract all distinct valid HTTP(S) image URLs across product and variants
  const allGalleryImages = React.useMemo(() => {
    const urls = new Set<string>();
    const isValid = (u?: string | null) => {
      if (!u) return false;
      const t = u.trim();
      return /^https?:\/\//i.test(t) && t.length > 12;
    };
    if (isValid(product.image_url)) urls.add(product.image_url!.trim());
    for (const v of variantsState) {
      if (isValid(v.image_url)) urls.add(v.image_url!.trim());
    }
    return Array.from(urls);
  }, [product.image_url, variantsState]);

  const [failedUrls, setFailedUrls] = useState<Set<string>>(() => new Set());
  const validGalleryImages = React.useMemo(
    () => allGalleryImages.filter((u) => !failedUrls.has(u)),
    [allGalleryImages, failedUrls]
  );

  const markImageFailed = React.useCallback((badUrl: string) => {
    if (!badUrl) return;
    setFailedUrls((prev) => {
      if (prev.has(badUrl)) return prev;
      const next = new Set(prev);
      next.add(badUrl);
      return next;
    });
  }, []);

  const [activeImageUrl, setActiveImageUrl] = useState<string | null>(null);

  // When selected variant changes, reset active image if variant has a non-failed image
  React.useEffect(() => {
    if (selected?.image_url && !failedUrls.has(selected.image_url)) {
      setActiveImageUrl(selected.image_url);
    } else {
      setActiveImageUrl(null);
    }
  }, [selectedId, selected?.image_url, failedUrls]);

  // Ensure the active displayed image automatically switches to the next valid URL if it fails
  const currentDisplayUrl =
    activeImageUrl && !failedUrls.has(activeImageUrl)
      ? activeImageUrl
      : selected?.image_url && !failedUrls.has(selected.image_url)
        ? selected.image_url
        : product.image_url && !failedUrls.has(product.image_url)
          ? product.image_url
          : validGalleryImages[0] ?? null;

  // Cross-store savings strictly from listed active offer prices (matches Price Intelligence)
  const dealSavings = React.useMemo(() => {
    const active = (selected?.prices || []).filter((p: any) => p.in_stock && p.price > 0);
    const lowest = lowestPrice || lowestStalePrice || 0;
    if (active.length === 0 || lowest === 0) {
      return { highest: lowest, savingsRs: 0, pct: 0 };
    }
    const highest = Math.max(...active.map((p: any) => p.price));
    const savingsRs = Math.max(0, highest - lowest);
    const pct = highest > 0 ? Math.round((savingsRs / highest) * 100) : 0;
    return { highest, savingsRs, pct };
  }, [selected?.prices, lowestPrice, lowestStalePrice]);

  // Rich category-aware specifications
  const richSpecs = React.useMemo(() => {
    const text = `${product.name} ${product.description || ''} ${selected?.name || ''}`;
    const items: Array<{ icon: React.ReactNode; label: string; value: string }> = [];

    if (product.brand?.name) {
      items.push({ icon: <Tag className="w-3.5 h-3.5" />, label: 'Brand', value: product.brand.name });
    }
    if (product.category?.name) {
      items.push({ icon: <Tag className="w-3.5 h-3.5" />, label: 'Category', value: product.category.name });
    }
    if (selected?.model_number) {
      items.push({ icon: <Hash className="w-3.5 h-3.5" />, label: 'Model', value: selected.model_number });
    }
    if (selected?.sku) {
      items.push({ icon: <Barcode className="w-3.5 h-3.5" />, label: 'SKU', value: selected.sku });
    }

    // RAM / Memory
    if (selected?.ram_gb !== null && selected?.ram_gb !== undefined) {
      items.push({ icon: <Cpu className="w-3.5 h-3.5" />, label: 'RAM', value: `${selected.ram_gb} GB` });
    } else {
      const ramM = text.match(/\b(\d{1,2})\s*GB\s*(?:RAM|D5|DDR\d)?\b/i);
      if (ramM) {
        items.push({ icon: <Cpu className="w-3.5 h-3.5" />, label: 'RAM', value: `${ramM[1]} GB` });
      }
    }

    // Storage / SSD
    if (selected?.storage_gb !== null && selected?.storage_gb !== undefined) {
      const val = selected.storage_gb >= 1024 ? `${selected.storage_gb / 1024} TB` : `${selected.storage_gb} GB`;
      items.push({ icon: <HardDrive className="w-3.5 h-3.5" />, label: 'Storage', value: val });
    } else {
      const ssdM = text.match(/\b(\d{1,4})\s*(GB|TB)\s*(?:SSD|Storage|ROM|eMMC|HDD)?\b/i);
      if (ssdM) {
        items.push({ icon: <HardDrive className="w-3.5 h-3.5" />, label: 'Storage', value: `${ssdM[1]} ${ssdM[2].toUpperCase()}` });
      }
    }

    // Display / Size
    const mmM = text.match(/\b(\d{2})\s*mm\b/i);
    const inchM = text.match(/\b(\d{1,2}(?:\.\d{1,2})?)\s*(?:["”]|inch(?:es)?)\s*(AMOLED|OLED|Super AMOLED|Retina|IPS|WQXGA|WUXGA|FHD|HD\+?|2\.5K|3K|Display)?\b/i);
    if (mmM) {
      items.push({ icon: <Monitor className="w-3.5 h-3.5" />, label: 'Case / Size', value: `${mmM[1]} mm` });
    } else if (inchM) {
      items.push({ icon: <Monitor className="w-3.5 h-3.5" />, label: 'Display', value: `${inchM[1]}" ${inchM[2] || ''}`.trim() });
    }

    // Battery Capacity
    const batM = text.match(/\b(\d{3,5})\s*mAh\b/i);
    if (batM) {
      items.push({ icon: <Battery className="w-3.5 h-3.5" />, label: 'Battery', value: `${batM[1]} mAh` });
    }

    // Power / Fast Charging
    const wattM = text.match(/\b(\d{2,3}(?:\.\d)?)\s*W\b/i);
    if (wattM) {
      items.push({ icon: <Zap className="w-3.5 h-3.5" />, label: 'Charging', value: `${wattM[1]}W Fast Charging` });
    }

    // Processor / Chip
    const procM = text.match(/\b(Apple\s+M\d\s+Chip|M\d\s+Chip|A\d+\s+Bionic|A\d+\s+Chip|Intel\s+Core\s+(?:i\d|Ultra\s+\d)[\w\s-]*|Ryzen\s+[3579][\w\s-]*|Snapdragon\s+[\w\s]+)\b/i);
    if (procM) {
      items.push({ icon: <Layers className="w-3.5 h-3.5" />, label: 'Processor', value: procM[1].trim() });
    }

    // Color
    if (selected?.color) {
      items.push({ icon: <Palette className="w-3.5 h-3.5" />, label: 'Color', value: selected.color });
    }

    // Connectivity
    const conn: string[] = [];
    if (/\b5G\b/i.test(text)) conn.push('5G');
    else if (/\b4G(?:\s*LTE)?\b/i.test(text)) conn.push('4G LTE');
    if (/\b(?:Bluetooth|BT)\s*(\d(?:\.\d)?)?\b/i.test(text)) {
      const btVer = text.match(/\b(?:Bluetooth|BT)\s*(\d(?:\.\d)?)\b/i);
      conn.push(btVer ? `Bluetooth ${btVer[1]}` : 'Bluetooth');
    }
    if (/\b(TWS|True\s*Wireless)\b/i.test(text)) conn.push('True Wireless (TWS)');
    if (/\b(ANC|Active\s*Noise\s*Cancellation)\b/i.test(text)) conn.push('ANC');
    if (/\bWi-?Fi\b/i.test(text)) conn.push('Wi-Fi');
    if (/\bGPS\b/i.test(text)) conn.push('GPS');
    if (conn.length > 0) {
      items.push({ icon: <Wifi className="w-3.5 h-3.5" />, label: 'Connectivity', value: Array.from(new Set(conn)).join(', ') });
    }

    return items;
  }, [product, selected]);

  return (
    <div className="flex flex-col gap-6 sm:gap-10">
      {/* ── Top Zone: Balanced 5/7 Grid ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-start">
        {/* ── Left Column (Col 5): Pure-White Gallery + Key Specifications ── */}
        <div className="lg:col-span-5 flex flex-col gap-4 sm:gap-6 min-w-0">
          {/* Product Gallery Card */}
          <div className="rounded-2xl border border-[#E7E5E4] bg-white p-3 sm:p-4">
            <div className="relative w-full aspect-[4/3] sm:aspect-square max-h-[300px] sm:max-h-none rounded-xl overflow-hidden bg-[#F5F5F4] p-3 sm:p-4">
              <ProductImage
                product={{ ...product, image_url: currentDisplayUrl }}
                variant={selected ? { ...selected, image_url: currentDisplayUrl } : null}
                fallbackImages={validGalleryImages}
                onImageError={markImageFailed}
                fill
                priority
                className="object-contain p-4 mix-blend-multiply"
              />
            </div>

            {validGalleryImages.length > 1 && (
              <div className="flex items-center gap-2.5 overflow-x-auto pt-3 px-0.5 no-scrollbar">
                {validGalleryImages.map((imgUrl, idx) => {
                  const isSelected = currentDisplayUrl === imgUrl;
                  return (
                    <button
                      key={imgUrl}
                      type="button"
                      onClick={() => setActiveImageUrl(imgUrl)}
                      className={cn(
                        'relative w-14 h-14 rounded-xl border bg-[#F5F5F4] overflow-hidden shrink-0 transition-all p-1.5 flex items-center justify-center cursor-pointer',
                        isSelected
                          ? 'border-[#16A34A] ring-2 ring-[#16A34A]/20'
                          : 'border-[#E7E5E4] hover:border-[#111111]/40 opacity-75 hover:opacity-100'
                      )}
                      title={`View image ${idx + 1}`}
                      aria-label={`Thumbnail image ${idx + 1}`}
                    >
                      <img
                        src={imgUrl}
                        alt={`${product.name} thumbnail ${idx + 1}`}
                        referrerPolicy="no-referrer"
                        onError={() => markImageFailed(imgUrl)}
                        className="w-full h-full object-contain mix-blend-multiply"
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Key Specifications Card */}
          {selected && (
            <div className="rounded-2xl border border-[#E7E5E4] bg-white p-4 sm:p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-display text-base font-bold text-[#111111]">
                  Key Specifications
                </h2>
                {product.category && (
                  <span className="text-xs text-[#78716C] font-medium">
                    {product.category.name}
                  </span>
                )}
              </div>
              {richSpecs.length > 0 ? (
                <dl className="divide-y divide-[#F1F5F9]">
                  {richSpecs.map((spec, i) => (
                    <SpecRow key={i} label={spec.label} value={spec.value} />
                  ))}
                </dl>
              ) : (
                <dl className="divide-y divide-[#F1F5F9]">
                  {selected.ram_gb !== null && (
                    <SpecRow label="RAM" value={`${selected.ram_gb} GB`} />
                  )}
                  {selected.storage_gb !== null && (
                    <SpecRow
                      label="Storage"
                      value={selected.storage_gb >= 1024 ? `${selected.storage_gb / 1024} TB` : `${selected.storage_gb} GB`}
                    />
                  )}
                  {selected.color && (
                    <SpecRow label="Color" value={selected.color} />
                  )}
                  {selected.model_number && (
                    <SpecRow label="Model" value={selected.model_number} />
                  )}
                  {selected.sku && (
                    <SpecRow label="SKU" value={selected.sku} />
                  )}
                </dl>
              )}
            </div>
          )}
        </div>

        {/* ── Right Column (Col 7): Header + Best Verified Price + Variants + Compare Store Offers ── */}
        <div className="lg:col-span-7 flex flex-col gap-5 sm:gap-6 min-w-0">
          {/* Brand, Title & Utility Pills */}
          <div className="space-y-3 sm:space-y-3.5">
            <div className="flex flex-wrap items-center gap-2">
              {product.brand && (
                <span className="text-xs font-bold uppercase tracking-wider text-[#16A34A]">
                  {product.brand.name}
                </span>
              )}
              {product.brand && product.category && (
                <span className="text-xs text-[#D6D3D1]">&middot;</span>
              )}
              {product.category && (
                <span className="text-xs font-medium text-[#78716C]">
                  {product.category.name}
                </span>
              )}
            </div>

            <h1 className="font-display text-xl sm:text-[32px] font-extrabold text-[#111111] tracking-tight leading-tight">
              {product.name}
            </h1>

            {/* White-bordered utility pills */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <CompareButton product={product} variant="labeled" className="h-10 sm:h-9" />
              <Button
                variant="outline"
                size="sm"
                onClick={() => setAlertModalOpen(true)}
                className="gap-1.5 text-xs font-medium h-10 sm:h-9 px-3.5 rounded-full border-[#E7E5E4] bg-white text-[#111111] hover:bg-[#F5F5F4]"
                disabled={!selected}
                title="Set price drop alert"
              >
                <Bell className="w-3.5 h-3.5" />
                <span>Price Alert</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleShare}
                className={cn(
                  'gap-1.5 text-xs font-medium h-10 sm:h-9 px-3.5 rounded-full border-[#E7E5E4] bg-white text-[#111111] hover:bg-[#F5F5F4] transition-colors',
                  copied && 'text-[#15803D] border-[#BBF7D0] bg-[#F0FDF4]'
                )}
                title={copied ? 'Link copied to clipboard!' : 'Share deal'}
                aria-label="Share deal"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#15803D]" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Share</span>
                  </>
                )}
              </Button>
              <FavoriteButton variantId={selectedId} className="w-10 h-10 sm:w-9 sm:h-9" />
            </div>
          </div>

          {/* Best Verified Price Banner (Soft Mint) */}
          {(() => {
            const verifiedOffers = selected?.prices?.filter((p: any) => {
              if (!p.in_stock || !p.price || p.price <= 0 || !p.product_url) return false;
              const isStale =
                hydratedNowMs !== null && p.last_scraped_at
                  ? hydratedNowMs - new Date(p.last_scraped_at).getTime() > 72 * 60 * 60 * 1000
                  : false;
              return !isStale;
            }) ?? [];
            const verifiedStoreCount = new Set(verifiedOffers.map((p: any) => p.store_id || p.store?.id || p.store?.slug)).size;
            const totalSelectedStores = selected ? getVariantStoreCount(selected) : 0;

            const staleOffers = selected?.prices?.filter((p: any) => {
              if (!p.in_stock || !p.price || p.price <= 0) return false;
              const isStale =
                hydratedNowMs !== null && p.last_scraped_at
                  ? hydratedNowMs - new Date(p.last_scraped_at).getTime() > 72 * 60 * 60 * 1000
                  : false;
              return isStale;
            }) ?? [];
            const staleStoreCount = new Set(staleOffers.map((p: any) => p.store_id || p.store?.id || p.store?.slug)).size;

            const selectedConfigLabel = selected ? formatVariantConfigLabel(selected) : '';
            const otherConfigLabels = variantsState.length > 1
              ? Array.from(
                  new Set(
                    variantsState
                      .filter((v) => v.id !== selected?.id)
                      .map((v) => formatVariantConfigLabel(v))
                      .filter((lbl) => lbl && lbl !== selectedConfigLabel)
                  )
                )
              : [];

            return (
              <div
                className={cn(
                  'rounded-2xl border px-4 py-4 sm:px-6 sm:py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4',
                  lowestPrice
                    ? 'bg-[#F0FDF4] border-[#BBF7D0]'
                    : 'bg-[#F5F5F4] border-[#E7E5E4]'
                )}
              >
                <div>
                  {lowestPrice ? (
                    <>
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#15803D] block mb-1">
                        Best Verified Price
                      </span>
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="font-price text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight tabular-nums">
                          Rs. {lowestPrice.toLocaleString('en-PK')}
                        </span>
                        <span className="text-xs sm:text-sm font-medium text-[#15803D]">
                          {totalSelectedStores > verifiedStoreCount
                            ? <>&mdash; Best in-stock price ({verifiedStoreCount} of {totalSelectedStores} stores in stock)</>
                            : <>&mdash; Best price across {verifiedStoreCount} {verifiedStoreCount === 1 ? 'store' : 'stores'}</>}
                        </span>
                      </div>
                    </>
                  ) : lowestStalePrice ? (
                    <>
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#D97706] block mb-1">
                        Last Recorded Price (Stale &gt;72h)
                      </span>
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="font-price text-2xl sm:text-3xl font-extrabold text-[#111111] tracking-tight tabular-nums">
                          Rs. {lowestStalePrice.toLocaleString('en-PK')}
                        </span>
                        <span className="text-xs sm:text-sm font-medium text-[#78716C]">
                          &mdash; {staleStoreCount} {staleStoreCount === 1 ? 'stale offer' : 'stale offers'}
                        </span>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#78716C] block mb-1">
                        Availability Status
                      </span>
                      <span className="font-display text-lg font-bold text-[#111111]">
                        {totalSelectedStores > 0
                          ? `Currently out of stock across ${totalSelectedStores} tracked ${totalSelectedStores === 1 ? 'store' : 'stores'}`
                          : 'Currently out of stock across tracked stores'}
                      </span>
                    </>
                  )}
                  {variantsState.length > 1 && selectedConfigLabel && (
                    <p className="text-xs text-[#57534E] mt-1.5">
                      Showing <span className="font-semibold text-[#111111]">{selectedConfigLabel}</span> ({totalSelectedStores} {totalSelectedStores === 1 ? 'store' : 'stores'})
                      {otherConfigLabels.length > 0 && (
                        <> &middot; Also available in {otherConfigLabels.join(', ')}</>
                      )}
                    </p>
                  )}
                </div>

                {lowestPrice && (
                  <div className="flex flex-col items-start sm:items-end gap-1.5 shrink-0">
                    {dealSavings.savingsRs >= 100 && (
                      <span className="bg-white border border-[#BBF7D0] text-[#15803D] rounded-full px-3.5 py-1 text-xs font-semibold font-price tabular-nums whitespace-nowrap">
                        Save up to Rs. {dealSavings.savingsRs.toLocaleString('en-PK')}
                      </span>
                    )}
                    {priceStats &&
                      priceStats.pointCount >= 2 &&
                      (!priceStats.variantId || priceStats.variantId === selected?.id) && (
                        priceStats.isLowest30d ? (
                          <span className="bg-[#16A34A] text-white rounded-full px-3 py-0.5 text-[11px] font-semibold whitespace-nowrap">
                            Lowest in 30 days
                          </span>
                        ) : priceStats.savingsVsAvg30d && priceStats.savingsVsAvg30d >= 500 ? (
                          <span className="bg-white border border-[#BBF7D0] text-[#15803D] rounded-full px-3 py-0.5 text-[11px] font-semibold font-price tabular-nums whitespace-nowrap">
                            Rs. {priceStats.savingsVsAvg30d.toLocaleString('en-PK')} below 30-day avg
                          </span>
                        ) : null
                      )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Description */}
          {product.description && (
            <p className="text-sm text-[#57534E] leading-relaxed">{product.description}</p>
          )}

          {/* Variant Selector */}
          {variantsState.length > 1 && (
            <div>
              <h2 className="font-display text-sm font-bold text-[#111111] mb-3">
                {isTvSizeVariantList(variantsState, (product.category as any)?.slug || '')
                  ? 'Select Screen Size'
                  : variantsState.some((v) => v.ram_gb || v.storage_gb)
                    ? 'Select Storage / Configuration'
                    : 'Select Finish / Color'}
              </h2>
              <VariantSelector
                variants={variantsState}
                selectedId={selectedId}
                onChange={setSelectedId}
                categorySlug={(product.category as any)?.slug || ''}
              />
            </div>
          )}

          {/* Available Store Offers (Matrix) */}
          {selected && (
            <StoreOfferMatrix
              selectedVariant={selected}
              productName={product.name}
              categorySlug={(product.category as any)?.slug || ''}
              lowestPrice={lowestPrice}
              isCheckingLive={isCheckingLive}
              liveUpdatedPriceIds={liveUpdatedPriceIds}
              hydratedNowMs={hydratedNowMs}
            />
          )}
        </div>
      </div>

      {/* ── Bottom Full-Width Zone: Price Intelligence Component ── */}
      {selected && (
        <div className="w-full mt-4">
          <PriceHistoryChart
            prices={selected.prices}
            productName={product.name}
            productSlug={product.slug}
            variantId={selected.id}
            hydratedNowMs={hydratedNowMs}
          />
        </div>
      )}

      {/* Price Alert Modal */}
      <PriceAlertModal
        isOpen={alertModalOpen}
        onClose={() => setAlertModalOpen(false)}
        variantId={selected?.id || ''}
        variantName={selected?.name || 'Standard'}
        productName={product.name}
        currentPrice={lowestPrice}
      />
    </div>
  );
}

// ── Spec row helper ───────────────────────────────────────────

interface SpecRowProps {
  label: string;
  value: string;
}

function SpecRow({ label, value }: SpecRowProps) {
  return (
    <div className="py-2.5 flex items-center justify-between gap-4 text-xs sm:text-sm">
      <dt className="text-[#78716C] shrink-0">{label}</dt>
      <dd className="text-[#111111] font-medium text-right truncate">{value}</dd>
    </div>
  );
}
