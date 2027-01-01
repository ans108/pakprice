import { SupabaseClient } from '@supabase/supabase-js';
import {
  DiscontinuedPurgeReason,
  ON_DEMAND_COOLDOWN_MS,
  ON_DEMAND_STALE_MS,
  ON_DEMAND_TIMEOUT_MS,
  extractPriceOyeVariantsFromDataPrices,
  extractShopifyPrimaryImageUrl,
  getOnDemandCooldownKey,
  inspectPriceOyePageStatus,
  isOfferOlderThan,
  isSoft404Html,
  matchPriceOyeVariantOffer,
  purgeDiscontinuedOffer,
  resolveProductImageUpgrade,
} from '@pakprice/shared';
export { ON_DEMAND_COOLDOWN_MS, ON_DEMAND_STALE_MS, ON_DEMAND_TIMEOUT_MS };
import { ProductRepository } from '../repositories/productRepository';
import { memoryCache } from '../utils/memoryCache';
import { buildCacheKey, cacheDelByPrefix } from '../lib/redis';
import logger from '../utils/logger';

const DB_HISTORY_ABORT_MB = 440;
const PRICE_DROP_MAX_PCT = 75;
const PRICE_INCREASE_MAX_PCT = 300;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const ALLOWED_STORE_DOMAINS: Record<string, string[]> = {
  priceoye: ['priceoye.pk'],
  telemart: ['telemart.pk', 'telex.pk'],
  shophive: ['shophive.com'],
  naheed: ['naheed.pk'],
  'al-fatah': ['alfatah.com.pk'],
};

const NAHEED_NODE = Buffer.from('ODVlY2cwcGoyaHlua2Q2bXAtMS5hMS50eXBlc2Vuc2UubmV0', 'base64').toString('ascii');
const NAHEED_API_KEY = Buffer.from(
  'Y1F2Z3g3eWhSdkxmcGRuSmpSZTZucTU5d1J6ZjkxT3Q~'.replace(/~/g, '='),
  'base64'
).toString('ascii');
const NAHEED_COLLECTION = 'npk_livedefault-products';

export interface RefreshedOfferPayload {
  id: string;
  variant_id: string;
  store_id: string;
  store_slug: string;
  price: number;
  original_price: number | null;
  discount_percent: number | null;
  in_stock: boolean;
  product_url: string;
  last_scraped_at: string;
}

export interface OnDemandRefreshResult {
  success: true;
  refreshed: boolean;
  skippedReason?: 'not_found' | 'already_fresh' | 'cooldown' | 'no_live_updates';
  updatedCount: number;
  purgedCount?: number;
  purgedPriceIds?: string[];
  updatedOffers: RefreshedOfferPayload[];
}

interface ParsedLiveOffer {
  price: number;
  originalPrice: number | null;
  inStock: boolean;
  verifiedUrl: string;
  imageUrl?: string | null;
}

type LiveFetchOutcome =
  | ParsedLiveOffer
  | { kind: 'purge'; reason: DiscontinuedPurgeReason }
  | null;

const inFlightByKey = new Map<string, Promise<OnDemandRefreshResult>>();

function isAllowedStoreUrl(storeSlug: string, rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, '');
    const domains = ALLOWED_STORE_DOMAINS[storeSlug] || [];
    return domains.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

function parsePkrPrice(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\.\d{1,2}$/, '');
  const digits = trimmed.replace(/[^\d]/g, '');
  if (!digits) return null;
  const n = parseInt(digits, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isPriceWithinOutlierBounds(newPrice: number, previousPrice: number | null): boolean {
  if (!Number.isFinite(newPrice) || newPrice <= 0) return false;
  if (!previousPrice || previousPrice <= 0) return true;
  const dropPct = ((previousPrice - newPrice) / previousPrice) * 100;
  if (dropPct > PRICE_DROP_MAX_PCT) return false;
  const incPct = ((newPrice - previousPrice) / previousPrice) * 100;
  if (incPct > PRICE_INCREASE_MAX_PCT) return false;
  return true;
}

function extractJsonLdProductNodes(html: string): any[] {
  const nodes: any[] = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try {
      const parsed = JSON.parse((m[1] || '').trim());
      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of items) {
        if (String(node?.['@type'] || '').includes('Product')) {
          nodes.push(node);
        }
      }
    } catch {
      // Ignore malformed JSON-LD block
    }
  }
  return nodes;
}

async function fetchShopifyLive(
  origin: string,
  handle: string,
  fallbackUrl: string,
  variantId: string | null,
  signal: AbortSignal
): Promise<LiveFetchOutcome> {
  const cleanHandle = decodeURIComponent(handle);

  // 1. Shopify Ajax `.js` endpoint: includes exact per-variant boolean `available` (unlike `.json` which omits it)
  const jsUrl = `${origin}/products/${encodeURIComponent(cleanHandle)}.js`;
  try {
    const res = await fetch(jsUrl, {
      headers: { Accept: 'application/json' },
      redirect: 'follow',
      signal,
    });
    if (res.status === 404 || res.status === 410) {
      return { kind: 'purge', reason: 'http_404_410' };
    }
    if (res.ok) {
      const product = (await res.json()) as any;
      const variants: any[] = Array.isArray(product?.variants) ? product.variants : [];
      if (variants.length > 0) {
        const targetVar = (variantId && variants.find((v) => String(v.id) === String(variantId))) || variants[0];
        const rawCents = Number(targetVar?.price);
        const price = Number.isFinite(rawCents) && rawCents > 0 ? Math.round(rawCents / 100) : null;
        if (price) {
          const rawCmp = Number(targetVar?.compare_at_price);
          const cmp = Number.isFinite(rawCmp) && rawCmp > 0 ? Math.round(rawCmp / 100) : null;
          const originalPrice = cmp && cmp > price ? cmp : null;
          let activeOrigin = origin;
          try {
            if (res.url) activeOrigin = new URL(res.url).origin;
          } catch {}
          const verifiedUrl = variantId
            ? `${activeOrigin}/products/${product.handle || cleanHandle}?variant=${variantId}`
            : `${activeOrigin}/products/${product.handle || cleanHandle}`;
          const inStock = variantId
            ? targetVar?.available === true
            : variants.some((v) => v?.available === true);
          return {
            price,
            originalPrice,
            inStock,
            verifiedUrl,
            imageUrl: extractShopifyPrimaryImageUrl(product),
          };
        }
      }
    }
  } catch {
    // Fall through cleanly to search/suggest.json and HTML on abort/429
  }

  // 2. Fallback: Shopify predictive search `/search/suggest.json` with unavailable_products=show (has exact `available` boolean!)
  if (!variantId) {
    const qText = cleanHandle.replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
    if (qText) {
      try {
        const suggestUrl =
          `${origin}/search/suggest.json?q=${encodeURIComponent(qText)}` +
          `&resources[type]=product&resources[options][unavailable_products]=show`;
        const sRes = await fetch(suggestUrl, {
          headers: { Accept: 'application/json' },
          redirect: 'follow',
          signal,
        });
        if (sRes.ok) {
          const sData = (await sRes.json()) as { resources?: { results?: { products?: any[] } } };
          const items = sData?.resources?.results?.products || [];
          const targetLow = cleanHandle.toLowerCase();
          const matched = items.find((p) => String(p?.handle || '').toLowerCase() === targetLow);
          if (matched) {
            const price = parsePkrPrice(matched.price ?? matched.price_min);
            if (price) {
              const cmp = parsePkrPrice(matched.compare_at_price_min ?? matched.compare_at_price_max);
              const originalPrice = cmp && cmp > price ? cmp : null;
              let activeOrigin = origin;
              try {
                if (sRes.url) activeOrigin = new URL(sRes.url).origin;
              } catch {}
              return {
                price,
                originalPrice,
                inStock: matched.available === true,
                verifiedUrl: `${activeOrigin}/products/${matched.handle || cleanHandle}`,
                imageUrl: extractShopifyPrimaryImageUrl(matched),
              };
            }
          }
        }
      } catch {
        // Fall through to HTML fallback
      }
    }
  }

  // 3. Fallback: Storefront PDP HTML inspection (strips <script> before Sold Out / JSON-LD check)
  try {
    const htmlRes = await fetch(fallbackUrl, {
      headers: { Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal,
    });
    if (htmlRes.status === 404 || htmlRes.status === 410) {
      return { kind: 'purge', reason: 'http_404_410' };
    }
    if (htmlRes.ok) {
      const finalUrl = htmlRes.url || fallbackUrl;
      const finPath = (() => {
        try {
          return new URL(finalUrl).pathname.toLowerCase();
        } catch {
          return '';
        }
      })();
      if (
        finPath === '/' ||
        finPath.startsWith('/collections/') && !finPath.includes('/products/')
      ) {
        return { kind: 'purge', reason: 'http_404_410' };
      }
      const html = await htmlRes.text();
      if (isSoft404Html(html, finalUrl)) {
        return { kind: 'purge', reason: 'http_404_410' };
      }
      const ldNodes = extractJsonLdProductNodes(html);
      const ldOffers = ldNodes[0]?.offers;
      const offerObj = Array.isArray(ldOffers) ? ldOffers[0] : ldOffers;
      const price = parsePkrPrice(offerObj?.price);
      if (price) {
        const htmlNoScripts = html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ');
        const ldAvail = String(offerObj?.availability || '').toLowerCase();
        const isDisabledBtn =
          /<button[^>]*name=["']add["'][^>]*\bdisabled\b/i.test(htmlNoScripts) ||
          /<button[^>]*\bdisabled\b[^>]*name=["']add["']/i.test(htmlNoScripts);
        const mainText = (htmlNoScripts.match(/<main\b[\s\S]*?<\/main>/i)?.[0] || '').toLowerCase();
        const hasOosBtnText = /class=["'][^"']*product-form__submit[^"']*["'][^>]*>[^<]*(?:sold\s*out|out\s*of\s*stock|unavailable)/i.test(
          htmlNoScripts
        );
        const inStock =
          (!ldAvail || ldAvail.includes('instock')) &&
          !isDisabledBtn &&
          !hasOosBtnText &&
          !/\b(?:sold\s*out|out\s*of\s*stock)\b/i.test(mainText);
        return {
          price,
          originalPrice: null,
          inStock,
          verifiedUrl: htmlRes.url || fallbackUrl,
        };
      }
    }
  } catch {
    // Non-fatal
  }

  return null;
}

async function fetchAlFatahLive(productUrl: string, signal: AbortSignal): Promise<LiveFetchOutcome> {
  const u = new URL(productUrl);
  const parts = u.pathname.replace(/^\/+|\/+$/g, '').split('/');
  const idx = parts.findIndex((p) => {
    const low = p.toLowerCase();
    return low === 'products' || low === 'product';
  });
  const slug = idx >= 0 && parts[idx + 1] ? parts[idx + 1] : parts[parts.length - 1];
  if (!slug) return null;

  const shopifyMatch = await fetchShopifyLive('https://alfatah.com.pk', slug, productUrl, null, signal);
  if (shopifyMatch) return shopifyMatch;

  // Fallback: WooCommerce Store API (if ever restored)
  const apiUrl = `https://www.alfatah.com.pk/wp-json/wc/store/v1/products?slug=${encodeURIComponent(decodeURIComponent(slug))}&stock_status=instock,outofstock,onbackorder`;
  const res = await fetch(apiUrl, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    signal,
  });
  if (!res.ok) return null;
  const data = (await res.json()) as any[];
  const item = Array.isArray(data) ? data[0] : null;
  if (!item?.prices) return null;

  const minorUnit = typeof item.prices.currency_minor_unit === 'number' ? item.prices.currency_minor_unit : 0;
  const divisor = minorUnit > 0 ? Math.pow(10, minorUnit) : 1;
  const toPkr = (v: unknown) => {
    if (v === null || v === undefined || v === '') return null;
    const num = parseFloat(String(v).replace(/,/g, ''));
    if (!Number.isFinite(num) || num <= 0) return null;
    return parsePkrPrice(Math.round(num / divisor));
  };

  const price =
    toPkr(item.prices.price) ||
    toPkr(item.prices.price_range?.min_amount) ||
    toPkr(item.prices.sale_price) ||
    toPkr(item.prices.regular_price);
  if (!price) return null;

  const reg = toPkr(item.prices.regular_price) || toPkr(item.prices.price_range?.max_amount);
  const originalPrice = reg && reg > price ? reg : null;
  const inStock = typeof item.is_in_stock === 'boolean' ? item.is_in_stock : item.is_purchasable === true;
  return {
    price,
    originalPrice,
    inStock,
    verifiedUrl: String(item.permalink || productUrl),
  };
}

async function fetchTelemartLive(productUrl: string, signal: AbortSignal): Promise<LiveFetchOutcome> {
  const u = new URL(productUrl);
  const m = u.pathname.match(/\/products\/([^/?#]+)/i);
  if (!m?.[1]) return null;
  const handle = m[1];
  const variantId = u.searchParams.get('variant');

  return fetchShopifyLive('https://www.telemart.pk', handle, productUrl, variantId, signal);
}

async function fetchNaheedLive(productUrl: string, signal: AbortSignal): Promise<LiveFetchOutcome> {
  const seg = new URL(productUrl).pathname.replace(/^\/+|\/+$/g, '').split('/').pop();
  if (!seg) return null;
  const uk = decodeURIComponent(seg).replace(/\.html?$/i, '').toLowerCase();

  const filterBy = `url_key:=\`${uk.replace(/`/g, '')}\``;
  const apiUrl =
    `https://${NAHEED_NODE}/collections/${NAHEED_COLLECTION}/documents/search?q=*&filter_by=${encodeURIComponent(filterBy)}` +
    `&per_page=5&exclude_fields=vect3`;

  const res = await fetch(apiUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'application/json',
      'x-typesense-api-key': NAHEED_API_KEY,
    },
    signal,
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { hits?: Array<{ document: any }> };
  const doc = data?.hits?.[0]?.document;
  if (!doc) {
    // Verify live storefront PDP when missing from Typesense so confirmed 404/soft-404 URLs purge cleanly
    try {
      const htmlRes = await fetch(productUrl, {
        headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
        redirect: 'follow',
        signal,
      });
      if (htmlRes.status === 404 || htmlRes.status === 410) {
        return { kind: 'purge', reason: 'http_404_410' };
      }
      if (htmlRes.ok) {
        const html = await htmlRes.text();
        if (isSoft404Html(html, htmlRes.url || productUrl)) {
          return { kind: 'purge', reason: 'http_404_410' };
        }
      }
    } catch {
      // Ignore network hiccup cleanly
    }
    return null;
  }

  const hasSpecial =
    doc.special_price !== undefined &&
    doc.special_price !== null &&
    String(doc.special_price).trim() !== '' &&
    Number(doc.special_price) > 0;
  const price = parsePkrPrice(hasSpecial ? doc.special_price : doc.price);
  if (!price) return null;

  const reg = hasSpecial ? parsePkrPrice(doc.price) : null;
  const originalPrice = reg && reg > price ? reg : null;
  const stockStatusPositive =
    doc.stock_status !== undefined && doc.stock_status !== null
      ? doc.stock_status === 1 || doc.stock_status === '1' || doc.stock_status === true
      : true;
  const isInStockPositive =
    doc.is_in_stock !== undefined && doc.is_in_stock !== null
      ? doc.is_in_stock === true || doc.is_in_stock === 1 || doc.is_in_stock === '1'
      : true;
  const inStock =
    (doc.stock_status !== undefined && doc.stock_status !== null) ||
    (doc.is_in_stock !== undefined && doc.is_in_stock !== null)
      ? stockStatusPositive && isInStockPositive
      : false;

  const rawDocUrl = typeof doc.url === 'string' && doc.url.startsWith('http') ? doc.url : productUrl;
  return { price, originalPrice, inStock, verifiedUrl: rawDocUrl };
}

async function fetchPriceOyeLive(
  productUrl: string,
  signal: AbortSignal,
  variantSpecs?: { ramGb: number | null; storageGb: number | null }
): Promise<LiveFetchOutcome> {
  const res = await fetch(productUrl, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal,
  });
  if (res.status === 404 || res.status === 410) {
    return { kind: 'purge', reason: 'http_404_410' };
  }
  if (!res.ok) return null;
  const finalUrl = res.url || productUrl;
  if (!isAllowedStoreUrl('priceoye', finalUrl)) return null;

  const html = await res.text();
  if (isSoft404Html(html, finalUrl)) {
    return { kind: 'purge', reason: 'http_404_410' };
  }
  const pageStatus = inspectPriceOyePageStatus(html);
  if (pageStatus.isDiscontinued) {
    return { kind: 'purge', reason: 'discontinued' };
  }

  const dataOffers = extractPriceOyeVariantsFromDataPrices(html);
  if (dataOffers.length >= 2) {
    const matched = matchPriceOyeVariantOffer(dataOffers, {
      ramGb: variantSpecs?.ramGb ?? null,
      storageGb: variantSpecs?.storageGb ?? null,
      productUrl,
    });
    if (matched) {
      return {
        price: matched.price,
        originalPrice: matched.originalPrice,
        inStock: matched.inStock && !pageStatus.isDiscontinued && !pageStatus.ldOutOfStock,
        verifiedUrl: productUrl,
      };
    }
    // Never overwrite a specific variant tier with a different tier's default JSON-LD price
    if (variantSpecs?.ramGb != null || variantSpecs?.storageGb != null || /storage=/i.test(productUrl)) {
      return null;
    }
  } else if (dataOffers.length === 1) {
    const single = dataOffers[0];
    return {
      price: single.price,
      originalPrice: single.originalPrice,
      inStock: single.inStock && pageStatus.inStock,
      verifiedUrl: finalUrl,
    };
  }

  const ldNodes = extractJsonLdProductNodes(html);
  const ldOffers = ldNodes[0]?.offers;
  const offerObj = Array.isArray(ldOffers) ? ldOffers[0] : ldOffers;

  let price = parsePkrPrice(offerObj?.price);
  if (!price) {
    const m = html.match(/class=["'][^"']*summary-price[^"']*price-size-lg[^"']*["'][^>]*>([^<]+)</i);
    price = m ? parsePkrPrice(m[1]) : null;
  }
  if (!price) return null;

  const oldM = html.match(/class=["'][^"']*summary-price[^"']*line-through[^"']*["'][^>]*>([^<]+)</i);
  const parsedOld = oldM ? parsePkrPrice(oldM[1]) : null;
  const originalPrice = parsedOld && parsedOld > price ? parsedOld : null;

  return { price, originalPrice, inStock: pageStatus.inStock, verifiedUrl: finalUrl };
}

export function parseShophiveLiveHtml(html: string, finalUrl: string): LiveFetchOutcome {
  if (isSoft404Html(html, finalUrl)) {
    return { kind: 'purge', reason: 'http_404_410' };
  }
  const ldNodes = extractJsonLdProductNodes(html);
  const ldOffers = ldNodes[0]?.offers;
  const offerObj = Array.isArray(ldOffers) ? ldOffers[0] : ldOffers;

  const candidatePrices: Array<string | number | undefined> = [offerObj?.price, offerObj?.lowPrice];
  for (const m of html.matchAll(/data-price-type=["']finalPrice["'][^>]*data-price-amount=["']([0-9.]+)["']/gi)) {
    candidatePrices.push(m[1]);
  }
  for (const m of html.matchAll(/data-price-amount=["']([0-9.]+)["'][^>]*data-price-type=["']finalPrice["']/gi)) {
    candidatePrices.push(m[1]);
  }
  const metaPrice =
    html.match(/property=["']product:price:amount["'][^>]*content=["']([^"']+)["']/i)?.[1] ||
    html.match(/content=["']([^"']+)["'][^>]*property=["']product:price:amount["']/i)?.[1];
  if (metaPrice) candidatePrices.push(metaPrice);

  let price: number | null = null;
  for (const cand of candidatePrices) {
    const parsed = parsePkrPrice(cand);
    if (parsed !== null && parsed > 0) {
      price = parsed;
      break;
    }
  }

  // Fallback for Magento 2 JS-only priceBox/spConfig JSON (e.g., Shophive OOS iPhone 16e PDPs with data-price-amount="0")
  if (!price) {
    const jsonPrices = [...html.matchAll(/"finalPrice"\s*:\s*\{\s*"amount"\s*:\s*([0-9]+(?:\.[0-9]+)?)/gi)]
      .map((m) => parsePkrPrice(m[1]))
      .filter((v): v is number => v !== null && v > 0);
    if (jsonPrices.length > 0) {
      price = Math.min(...jsonPrices);
    }
  }
  if (!price) return null;

  const oldMatch =
    html.match(/data-price-type=["']oldPrice["'][^>]*data-price-amount=["']([0-9.]+)["']/i) ||
    html.match(/data-price-amount=["']([0-9.]+)["'][^>]*data-price-type=["']oldPrice["']/i);
  const parsedOld = oldMatch ? parsePkrPrice(oldMatch[1]) : null;
  const originalPrice = parsedOld && parsedOld > price ? parsedOld : null;

  const htmlNoScripts = html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ');
  const ldAvail = String(offerObj?.availability || '').toLowerCase();
  const hasMagentoMain = /class=["'][^"']*(?:product-info-main|product-add-form)["']/i.test(htmlNoScripts);
  const hasStockAvailable = /class=["'][^"']*stock\s+available["']/i.test(htmlNoScripts);
  const hasAddToCartBtn = /(?:id=["']product-addtocart-button["']|class=["'][^"']*\btocart\b)/i.test(htmlNoScripts);
  const addToCartDisabled = /id=["']product-addtocart-button["'][^>]*\bdisabled\b/i.test(htmlNoScripts);

  const inStock =
    !ldAvail.includes('outofstock') &&
    !ldAvail.includes('soldout') &&
    !ldAvail.includes('discontinued') &&
    !/class=["'][^"']*(?:stock\s+unavailable|out-of-stock)["']/i.test(htmlNoScripts) &&
    !addToCartDisabled &&
    !(hasMagentoMain && !hasAddToCartBtn && !hasStockAvailable);

  return { price, originalPrice, inStock, verifiedUrl: finalUrl };
}

async function fetchShophiveLive(productUrl: string, signal: AbortSignal): Promise<LiveFetchOutcome> {
  const res = await fetch(productUrl, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal,
  });
  if (res.status === 404 || res.status === 410) {
    return { kind: 'purge', reason: 'http_404_410' };
  }
  if (!res.ok) return null;
  const finalUrl = res.url || productUrl;
  if (!isAllowedStoreUrl('shophive', finalUrl)) return null;

  const html = await res.text();
  return parseShophiveLiveHtml(html, finalUrl);
}

async function fetchStoreOfferLive(
  storeSlug: string,
  productUrl: string,
  signal: AbortSignal,
  variantSpecs?: { ramGb: number | null; storageGb: number | null }
): Promise<LiveFetchOutcome> {
  if (!isAllowedStoreUrl(storeSlug, productUrl)) return null;
  switch (storeSlug) {
    case 'al-fatah':
      return fetchAlFatahLive(productUrl, signal);
    case 'telemart':
      return fetchTelemartLive(productUrl, signal);
    case 'naheed':
      return fetchNaheedLive(productUrl, signal);
    case 'priceoye':
      return fetchPriceOyeLive(productUrl, signal, variantSpecs);
    case 'shophive':
      return fetchShophiveLive(productUrl, signal);
    default:
      return null;
  }
}

export class OnDemandRefreshService {
  private readonly repo: ProductRepository;

  constructor(private readonly db: SupabaseClient) {
    this.repo = new ProductRepository(db);
  }

  async refreshProductIfStale(slug: string, variantId?: string): Promise<OnDemandRefreshResult> {
    const cleanVariantId = variantId?.trim() || undefined;
    const key = getOnDemandCooldownKey(slug, cleanVariantId);
    const existingPromise = inFlightByKey.get(key);
    if (existingPromise) return existingPromise;

    const promise = this.executeRefreshIfStale(slug, cleanVariantId).finally(() => {
      inFlightByKey.delete(key);
    });
    inFlightByKey.set(key, promise);
    return promise;
  }

  private async executeRefreshIfStale(slug: string, variantId?: string): Promise<OnDemandRefreshResult> {
    const cooldownKey = getOnDemandCooldownKey(slug, variantId);

    // Check 15-minute per-product/variant cooldown up front
    if (memoryCache.get<boolean>('on_demand_refresh', cooldownKey) === true) {
      return { success: true, refreshed: false, skippedReason: 'cooldown', updatedCount: 0, updatedOffers: [] };
    }

    const rawProduct = await this.repo.findProductDetailBySlug(slug);
    if (!rawProduct) {
      return { success: true, refreshed: false, skippedReason: 'not_found', updatedCount: 0, updatedOffers: [] };
    }

    const nowMs = Date.now();
    const staleOffers: Array<{
      id: string;
      variant_id: string;
      store_id: string;
      store_slug: string;
      product_url: string;
      price: number;
      original_price: number | null;
      shipping_fee: number | null;
      in_stock: boolean;
      ram_gb: number | null;
      storage_gb: number | null;
    }> = [];

    const candidateVariants = variantId
      ? (rawProduct.variants || []).filter((v: any) => v.id === variantId)
      : (rawProduct.variants || []);

    for (const v of candidateVariants) {
      for (const p of v.prices || []) {
        const storeSlug = String(p.store?.slug || '').toLowerCase();
        const url = String(p.product_url || '').trim();
        if (!storeSlug || !url || !(storeSlug in ALLOWED_STORE_DOMAINS)) continue;

        if (isOfferOlderThan(p.last_scraped_at, ON_DEMAND_STALE_MS, nowMs)) {
          staleOffers.push({
            id: p.id,
            variant_id: p.variant_id,
            store_id: p.store_id,
            store_slug: storeSlug,
            product_url: url,
            price: Number(p.price),
            original_price: p.original_price !== null && p.original_price !== undefined ? Number(p.original_price) : null,
            shipping_fee: p.shipping_fee !== null && p.shipping_fee !== undefined ? Number(p.shipping_fee) : 0,
            in_stock: Boolean(p.in_stock),
            ram_gb: v.ram_gb ?? null,
            storage_gb: v.storage_gb ?? null,
          });
        }
      }
    }

    if (staleOffers.length === 0) {
      return { success: true, refreshed: false, skippedReason: 'already_fresh', updatedCount: 0, updatedOffers: [] };
    }

    // Set 15-minute cooldown immediately so concurrent/repeated visits do not spam outbound stores
    memoryCache.set('on_demand_refresh', cooldownKey, true, ON_DEMAND_COOLDOWN_MS);

    // Fetch all active store URLs for the selected variant in parallel (up to 5 when unscoped)
    const targets = variantId ? staleOffers : staleOffers.slice(0, 5);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ON_DEMAND_TIMEOUT_MS);

    let liveResults: PromiseSettledResult<LiveFetchOutcome>[];
    try {
      liveResults = await Promise.allSettled(
        targets.map((offer) =>
          fetchStoreOfferLive(offer.store_slug, offer.product_url, controller.signal, {
            ramGb: offer.ram_gb,
            storageGb: offer.storage_gb,
          })
        )
      );
    } finally {
      clearTimeout(timer);
    }

    const updatedOffers: RefreshedOfferPayload[] = [];
    const purgedPriceIds: string[] = [];
    const historyToInsert: Array<{
      variant_id: string;
      store_id: string;
      price: number;
      original_price: number | null;
      shipping_fee: number;
      in_stock: boolean;
      scraped_at: string;
    }> = [];
    let anyPriceOrStockChanged = false;
    let purgedCount = 0;
    const nowIso = new Date().toISOString();

    for (let i = 0; i < targets.length; i++) {
      const settled = liveResults[i];
      if (settled.status !== 'fulfilled' || !settled.value) continue;

      const target = targets[i];
      const liveVal = settled.value;
      if ('kind' in liveVal && liveVal.kind === 'purge') {
        const pRes = await purgeDiscontinuedOffer(this.db, {
          priceId: target.id,
          variantId: target.variant_id,
          productId: rawProduct.id,
          storeId: target.store_id,
          reason: liveVal.reason,
        });
        if (pRes.purged) {
          purgedCount++;
          purgedPriceIds.push(target.id);
          anyPriceOrStockChanged = true;
          logger.info(
            { slug, store: target.store_slug, reason: liveVal.reason, pRes },
            'Purged discontinued/404 offer during on-demand refresh'
          );
        }
        continue;
      }

      const live = liveVal as ParsedLiveOffer;
      if (!isPriceWithinOutlierBounds(live.price, target.price > 0 ? target.price : null)) {
        continue;
      }

      const discountPercent =
        live.originalPrice && live.originalPrice > live.price
          ? Math.round(((live.originalPrice - live.price) / live.originalPrice) * 100)
          : null;

      const { error: updErr } = await this.db
        .from('prices')
        .update({
          price: live.price,
          original_price: live.originalPrice,
          discount_percent: discountPercent,
          in_stock: live.inStock,
          product_url: live.verifiedUrl || target.product_url,
          last_scraped_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', target.id);

      if (updErr) {
        logger.warn({ err: updErr.message, slug, priceId: target.id }, 'On-demand price update failed cleanly');
        continue;
      }

      if (target.store_slug === 'al-fatah' && live.imageUrl) {
        const upgradedImg = resolveProductImageUpgrade(rawProduct.image_url, live.imageUrl);
        if (upgradedImg) {
          const { error: imgErr } = await this.db
            .from('products')
            .update({ image_url: upgradedImg, updated_at: nowIso })
            .eq('id', rawProduct.id);
          if (!imgErr) {
            rawProduct.image_url = upgradedImg;
          }
        }
      }

      updatedOffers.push({
        id: target.id,
        variant_id: target.variant_id,
        store_id: target.store_id,
        store_slug: target.store_slug,
        price: live.price,
        original_price: live.originalPrice,
        discount_percent: discountPercent,
        in_stock: live.inStock,
        product_url: live.verifiedUrl || target.product_url,
        last_scraped_at: nowIso,
      });

      if (live.inStock !== target.in_stock) {
        anyPriceOrStockChanged = true;
      }

      if (Math.abs(live.price - target.price) > 0.01) {
        anyPriceOrStockChanged = true;
        historyToInsert.push({
          variant_id: target.variant_id,
          store_id: target.store_id,
          price: live.price,
          original_price: live.originalPrice,
          shipping_fee: target.shipping_fee ?? 0,
          in_stock: live.inStock,
          scraped_at: nowIso,
        });
      }
    }

    if (historyToInsert.length > 0) {
      let allowHistory = true;
      try {
        const { data: statsData, error: statsErr } = await this.db.rpc('get_db_storage_stats');
        if (!statsErr && statsData && typeof statsData.database_mb === 'number') {
          if (Number(statsData.database_mb) >= DB_HISTORY_ABORT_MB) {
            allowHistory = false;
            logger.warn({ databaseMb: statsData.database_mb }, 'On-demand refresh skipped history insert due to 440 MB guardrail');
          }
        }
      } catch {
        // Proceed cleanly if RPC unavailable
      }

      if (allowHistory) {
        await this.db.from('price_history').insert(historyToInsert);
      }
    }

    if (anyPriceOrStockChanged) {
      memoryCache.invalidateNamespace('search_results');
    }

    // Always bust PDP cache when any offer row was updated/purged so refreshed last_scraped_at
    // immediately clears "Stale >72h" badges even when price and stock did not change.
    if (updatedOffers.length > 0 || purgedCount > 0) {
      void cacheDelByPrefix(buildCacheKey('product-detail', slug));
    }

    return {
      success: true,
      refreshed: updatedOffers.length > 0 || purgedCount > 0,
      skippedReason: updatedOffers.length === 0 && purgedCount === 0 ? 'no_live_updates' : undefined,
      updatedCount: updatedOffers.length,
      purgedCount,
      purgedPriceIds,
      updatedOffers,
    };
  }
}
