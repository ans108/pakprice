import { safeExternalUrl } from '@/utils/url';

const PLACEHOLDER_BRAND_RE = /^(?:unknown|generic|n\/?a|none|unbranded|no\s*brand|other|misc|item)$/i;
const LEADING_PLACEHOLDER_PREFIX_RE = /^(?:unknown|generic|n\/?a|unbranded)\s+/i;

export function getCanonicalSiteUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_SITE_URL || '').trim();
  if (!raw || /localhost|127\.0\.0\.1/i.test(raw)) {
    return 'https://pakprice.vercel.app';
  }
  return raw.replace(/\/+$/, '');
}

export function cleanBrandName(raw?: string | null): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || PLACEHOLDER_BRAND_RE.test(trimmed)) return null;
  return trimmed;
}

export function cleanProductDisplayName(raw?: string | null): string {
  let text = (raw || '').trim();
  while (LEADING_PLACEHOLDER_PREFIX_RE.test(text)) {
    text = text.replace(LEADING_PLACEHOLDER_PREFIX_RE, '').trim();
  }
  return text || (raw || '').trim();
}

export function buildProductDisplayTitle(productName: string, rawBrand?: string | null): string {
  const cleanName = cleanProductDisplayName(productName);
  const brand = cleanBrandName(rawBrand);
  if (!brand) return cleanName;
  if (cleanName.toLowerCase().startsWith(brand.toLowerCase())) return cleanName;
  return `${brand} ${cleanName}`;
}

function isValidProductImageUrl(raw?: string | null): raw is string {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed) || trimmed.length <= 12) return false;
  if (/\/wp-content\/uploads\//i.test(trimmed)) return false;
  if (/^data:/i.test(trimmed) || /\.svg(?:[?#]|$)/i.test(trimmed)) return false;
  if (/\b(?:placeholder|no[-_]?image|default[-_]?image)\b/i.test(trimmed)) return false;
  return true;
}

function storeSlugToName(slug?: string | null): string {
  const map: Record<string, string> = {
    priceoye: 'PriceOye',
    telemart: 'Telemart',
    shophive: 'Shophive',
    naheed: 'Naheed',
    'al-fatah': 'Al-Fatah',
  };
  const key = (slug || '').toLowerCase().trim();
  if (map[key]) return map[key];
  return key
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

export function extractProductOfferSummary(product: any, variants: any[]) {
  const allOffers = (variants ?? []).flatMap((v: any) =>
    Array.isArray(v?.prices) ? v.prices : []
  );
  const pricedOffers = allOffers.filter(
    (p: any) => typeof p?.price === 'number' && Number.isFinite(p.price) && p.price > 0
  );
  const inStockOffers = pricedOffers.filter((p: any) => Boolean(p?.in_stock));
  const pool = inStockOffers.length > 0 ? inStockOffers : pricedOffers;

  const lowestPrice =
    pool.length > 0
      ? Math.min(...pool.map((p: any) => Number(p.price)))
      : typeof product?.lowest_price === 'number' && Number.isFinite(product.lowest_price) && product.lowest_price > 0
        ? Number(product.lowest_price)
        : null;

  const uniqueStoreCount =
    pool.length > 0
      ? new Set(pool.map((p: any) => p.store_id || p.store?.id || p.store?.slug || p.product_url)).size
      : Number(product?.store_count) || 0;

  return { pricedOffers, inStockOffers, pool, lowestPrice, uniqueStoreCount };
}

export function buildProductJsonLd(product: any, variants: any[]) {
  const siteUrl = getCanonicalSiteUrl();
  const productUrl = `${siteUrl}/products/${product.slug}`;
  const displayName = cleanProductDisplayName(product.name);
  const brandName = cleanBrandName(product.brand?.name);

  // Deduplicated valid image URLs across product and variants
  const imageSet = new Set<string>();
  if (isValidProductImageUrl(product.image_url)) imageSet.add(product.image_url.trim());
  for (const v of variants ?? []) {
    if (isValidProductImageUrl(v?.image_url)) imageSet.add(v.image_url.trim());
  }
  const images = Array.from(imageSet);

  const { pool, inStockOffers } = extractProductOfferSummary(product, variants);
  const descriptionRaw = typeof product.description === 'string' ? product.description.trim() : '';
  const description = descriptionRaw
    ? cleanProductDisplayName(descriptionRaw).slice(0, 300)
    : `Compare prices for ${displayName} across Pakistan's top stores including PriceOye, Telemart, Shophive, Naheed, and Al-Fatah.`;

  const jsonLd: Record<string, any> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: displayName,
    description,
    url: productUrl,
  };

  if (images.length > 0) jsonLd.image = images;
  if (brandName) {
    jsonLd.brand = {
      '@type': 'Brand',
      name: brandName,
    };
  }
  if (product.category?.name) {
    jsonLd.category = product.category.name;
  }

  // Deduplicate individual offers for nested schema.org/Offer entries
  const seenOfferKeys = new Set<string>();
  const offerItems: Array<Record<string, any>> = [];
  for (const p of pool) {
    const priceNum = Number(p.price);
    if (!Number.isFinite(priceNum) || priceNum <= 0) continue;
    const storeSlug = p.store?.slug || '';
    const storeName = (p.store?.name || storeSlugToName(storeSlug)).trim();
    const offerUrl = safeExternalUrl(p.product_url) || productUrl;
    const dedupKey = `${p.store_id || storeSlug}|${offerUrl}|${priceNum}`;
    if (seenOfferKeys.has(dedupKey)) continue;
    seenOfferKeys.add(dedupKey);

    const offerObj: Record<string, any> = {
      '@type': 'Offer',
      price: priceNum,
      priceCurrency: 'PKR',
      availability: p.in_stock
        ? 'https://schema.org/InStock'
        : 'https://schema.org/OutOfStock',
      url: offerUrl,
    };
    if (storeName) {
      offerObj.seller = {
        '@type': 'Organization',
        name: storeName,
      };
    }
    offerItems.push(offerObj);
  }

  if (offerItems.length >= 2) {
    const prices = offerItems.map((o) => Number(o.price));
    jsonLd.offers = {
      '@type': 'AggregateOffer',
      priceCurrency: 'PKR',
      lowPrice: Math.min(...prices),
      highPrice: Math.max(...prices),
      offerCount: offerItems.length,
      url: productUrl,
      availability:
        inStockOffers.length > 0
          ? 'https://schema.org/InStock'
          : 'https://schema.org/OutOfStock',
      offers: offerItems,
    };
  } else if (offerItems.length === 1) {
    jsonLd.offers = offerItems[0];
  } else if (
    typeof product.lowest_price === 'number' &&
    Number.isFinite(product.lowest_price) &&
    product.lowest_price > 0
  ) {
    const low = Number(product.lowest_price);
    const high =
      typeof product.highest_price === 'number' &&
      Number.isFinite(product.highest_price) &&
      product.highest_price > low
        ? Number(product.highest_price)
        : low;
    const count = Number(product.store_count) || 1;
    jsonLd.offers =
      count >= 2 && high > low
        ? {
            '@type': 'AggregateOffer',
            priceCurrency: 'PKR',
            lowPrice: low,
            highPrice: high,
            offerCount: count,
            url: productUrl,
            availability: 'https://schema.org/OutOfStock',
          }
        : {
            '@type': 'Offer',
            price: low,
            priceCurrency: 'PKR',
            availability: 'https://schema.org/OutOfStock',
            url: productUrl,
          };
  }

  return jsonLd;
}

export function buildBreadcrumbJsonLd(product: any) {
  const siteUrl = getCanonicalSiteUrl();
  const displayName = cleanProductDisplayName(product.name);
  const items: Array<Record<string, any>> = [
    {
      '@type': 'ListItem',
      position: 1,
      name: 'Home',
      item: siteUrl,
    },
  ];

  if (product.category?.name && product.category?.slug) {
    items.push({
      '@type': 'ListItem',
      position: 2,
      name: product.category.name,
      item: `${siteUrl}/search?category=${encodeURIComponent(product.category.slug)}`,
    });
  }

  items.push({
    '@type': 'ListItem',
    position: items.length + 1,
    name: displayName,
    item: `${siteUrl}/products/${product.slug}`,
  });

  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items,
  };
}
