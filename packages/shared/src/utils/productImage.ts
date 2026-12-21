/**
 * Helpers for replacing missing or legacy WooCommerce `/wp-content/uploads/`
 * product images with verified Shopify CDN `images[0].src` URLs during store
 * refresh and redirect repair flows.
 */

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'fbclid',
  'gclid',
]);

const MAX_IMAGE_URL_LENGTH = 2048;

/**
 * Returns true when an image URL is missing, empty, or matches a known dead /
 * legacy / placeholder pattern (Al-Fatah WooCommerce `/wp-content/uploads/`,
 * legacy `telemart.pk/media/`, `data:` URIs, SVG placeholders, no-image tokens).
 */
export function isDeadOrLegacyImageUrl(currentImageUrl: string | null | undefined): boolean {
  const trimmed = typeof currentImageUrl === 'string' ? currentImageUrl.trim() : '';
  if (!trimmed) return true;
  if (/^data:/i.test(trimmed)) return true;
  if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('//')) return true;
  if (/\/wp-content\/uploads\//i.test(trimmed)) return true;
  if (/telemart\.pk\/media\//i.test(trimmed)) return true;
  if (/\.svg(?:[?#]|$)/i.test(trimmed)) return true;
  if (/(?:no[-_ ]?image|placeholder|default[-_ ]?(?:product|image)|image[-_ ]?not[-_ ]?available)/i.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Returns true when a product's current `image_url` is missing/blank or still
 * points to a legacy WooCommerce `/wp-content/uploads/` or dead/placeholder path.
 */
export function shouldReplaceProductImageUrl(currentImageUrl: string | null | undefined): boolean {
  return isDeadOrLegacyImageUrl(currentImageUrl);
}

/**
 * Validates and normalizes an external image URL, rejecting invalid schemes,
 * oversized payloads, and legacy `/wp-content/uploads/` URLs.
 */
export function sanitizeShopifyImageUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== 'string') return null;
  let cleaned = rawUrl.trim();
  if (!cleaned) return null;

  if (cleaned.startsWith('//')) {
    cleaned = `https:${cleaned}`;
  }
  if (cleaned.length > MAX_IMAGE_URL_LENGTH) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (/\/wp-content\/uploads\//i.test(parsed.pathname)) {
    return null;
  }

  let stripped = false;
  for (const key of Array.from(parsed.searchParams.keys())) {
    if (TRACKING_QUERY_PARAMS.has(key) || key.startsWith('utm_')) {
      parsed.searchParams.delete(key);
      stripped = true;
    }
  }

  return stripped ? parsed.href : cleaned;
}

/**
 * Extracts the primary image URL from a Shopify `/products.json`, `.js`,
 * `.json`, or `/search/suggest.json` product payload (`images[0].src` first).
 */
export function extractShopifyPrimaryImageUrl(rawProduct: any): string | null {
  if (!rawProduct || typeof rawProduct !== 'object') return null;

  const firstImg = Array.isArray(rawProduct.images) ? rawProduct.images[0] : undefined;
  const candidates: unknown[] = [
    firstImg && typeof firstImg === 'object' ? firstImg.src : undefined,
    typeof firstImg === 'string' ? firstImg : undefined,
    rawProduct.image && typeof rawProduct.image === 'object' ? rawProduct.image.src : undefined,
    rawProduct.featured_image && typeof rawProduct.featured_image === 'object'
      ? rawProduct.featured_image.url
      : rawProduct.featured_image,
    typeof rawProduct.image === 'string' ? rawProduct.image : undefined,
  ];

  for (const candidate of candidates) {
    const normalized = sanitizeShopifyImageUrl(typeof candidate === 'string' ? candidate : null);
    if (normalized) return normalized;
  }
  return null;
}

/**
 * Returns the replacement Shopify CDN image URL when `currentImageUrl` is missing
 * or `/wp-content/uploads/` and `liveImageUrl` is a valid non-legacy image URL;
 * otherwise returns null so good existing images are never overwritten.
 */
export function resolveProductImageUpgrade(
  currentImageUrl: string | null | undefined,
  liveImageUrl: string | null | undefined
): string | null {
  if (!shouldReplaceProductImageUrl(currentImageUrl)) return null;
  return sanitizeShopifyImageUrl(liveImageUrl);
}
