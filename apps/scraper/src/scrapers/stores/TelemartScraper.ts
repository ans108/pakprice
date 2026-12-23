import * as cheerio from 'cheerio';
import { BaseScraper, logger } from '../base/BaseScraper';
import { ScrapedProductSchemaType } from '../../types/scraperTypes';
import { scraperConfig } from '../../config/scraperConfig';
import { STORE_CATEGORY_MAP } from '../../config/categoryMap';
import {
  parsePrice,
  delay,
  normalizeWhitespace,
  normalizeImageUrl,
} from '../../utils/scraperUtils';
import {
  cleanCanonicalTitle,
  extractRamFromTitle,
  extractStorageFromTitle,
  extractSpaceRamStoragePair,
} from '@pakprice/shared';

/** Safety bounds for Telemart collection traversal */
const MAX_PAGES_PER_COLLECTION = 20;
const MAX_TOTAL_PRODUCTS = 2000;
const LIMIT_PER_PAGE = 250;

export class TelemartScraper extends BaseScraper {
  constructor() {
    super('telemart');
  }

  /**
   * Scrapes Telemart products via verified Shopify collection endpoints.
   * Iterates over collections defined in STORE_CATEGORY_MAP['telemart'],
   * with bounded pagination, cross-collection deduplication, and safety limits.
   */
  async scrape(): Promise<ScrapedProductSchemaType[]> {
    const products: ScrapedProductSchemaType[] = [];
    const baseUrl = 'https://www.telemart.pk';
    const seenIds = new Set<string>();
    const maxProducts = scraperConfig.maxProducts || MAX_TOTAL_PRODUCTS;

    const collections = STORE_CATEGORY_MAP['telemart'] || [];
    if (collections.length === 0) {
      logger.warn({ store: this.storeSlug }, 'No Telemart collections configured in STORE_CATEGORY_MAP');
      return products;
    }

    try {
      logger.info(
        { store: this.storeSlug, collections: collections.length },
        'Beginning Telemart catalog discovery via Shopify collection endpoints',
      );

      for (const collectionDef of collections) {
        if (products.length >= maxProducts) break;

        // Derive the Shopify collection handle from the URL
        // e.g. "https://www.telemart.pk/collections/smart-phones" → "smart-phones"
        const collectionHandle = collectionDef.url.split('/collections/')[1] || collectionDef.url.split('/').pop();
        if (!collectionHandle) {
          logger.warn({ store: this.storeSlug, url: collectionDef.url }, 'Could not parse collection handle');
          continue;
        }

        logger.info(
          { store: this.storeSlug, collection: collectionHandle, category: collectionDef.categorySlug },
          'Starting collection traversal',
        );

        let page = 1;
        let collectionProducts = 0;

        while (page <= MAX_PAGES_PER_COLLECTION && products.length < maxProducts) {
          const apiUrl = `${baseUrl}/collections/${collectionHandle}/products.json?limit=${LIMIT_PER_PAGE}&page=${page}`;
          logger.info({ store: this.storeSlug, collection: collectionHandle, page, url: apiUrl }, 'Fetching collection page');

          const res = await fetch(apiUrl, {
            headers: {
              'User-Agent': scraperConfig.userAgent,
              Accept: 'application/json',
            },
          });

          if (!res.ok) {
            logger.warn(
              { store: this.storeSlug, collection: collectionHandle, status: res.status },
              'Telemart collection API returned non-OK status',
            );
            break;
          }

          const data = await res.json();
          const rawProducts: any[] = data.products || [];

          // Termination: empty page
          if (rawProducts.length === 0) {
            logger.info(
              { store: this.storeSlug, collection: collectionHandle, page },
              'Empty page — collection exhausted',
            );
            break;
          }

          let newInPage = 0;
          for (const raw of rawProducts) {
            if (products.length >= maxProducts) break;

            const extracted = this.extractFromShopifyProduct(raw, baseUrl);
            if (!extracted) continue;

            // Cross-collection deduplication by sourceIdentifier
            const dedupKey = `${extracted.sourceIdentifierType}:${extracted.sourceIdentifier}`;
            if (seenIds.has(dedupKey)) continue;
            seenIds.add(dedupKey);

            // Attach collection's category slug
            extracted.categorySlug = collectionDef.categorySlug;

            const valid = this.validateProduct(extracted);
            if (valid) {
              products.push(valid);
              newInPage++;
              collectionProducts++;
            }
          }

          // Termination: no new unique products on this page → stop
          if (newInPage === 0) {
            logger.info(
              { store: this.storeSlug, collection: collectionHandle, page },
              'No new unique products on page — stopping collection',
            );
            break;
          }

          page++;
          await delay(scraperConfig.delayMs);
        }

        logger.info(
          { store: this.storeSlug, collection: collectionHandle, collectionProducts },
          'Collection traversal completed',
        );
      }
    } catch (error: any) {
      logger.error({ store: this.storeSlug, error: error.message }, 'Telemart scrape encountered an error');
      throw error;
    }

    logger.info({ store: this.storeSlug, total: products.length, uniqueIds: seenIds.size }, 'Telemart scrape completed');
    return products;
  }

  /**
   * Extracts a standardized ScrapedProduct from a raw Shopify product object.
   */
  public extractFromShopifyProduct(raw: any, baseUrl: string = 'https://www.telemart.pk'): any | null {
    if (!raw || !raw.title) return null;

    const name = normalizeWhitespace(raw.title);
    if (!name) return null;
    const handle = raw.handle || '';
    const sourceUrl = `${baseUrl}/products/${handle}`;

    const variants = raw.variants || [];
    const firstVariant = variants[0] || {};

    const price = typeof firstVariant.price === 'string' ? parseFloat(firstVariant.price) : firstVariant.price;
    if (!price || !Number.isFinite(price) || price <= 0) {
      return null;
    }

    const comparePrice =
      typeof firstVariant.compare_at_price === 'string'
        ? parseFloat(firstVariant.compare_at_price)
        : firstVariant.compare_at_price;
    const originalPrice =
      comparePrice && Number.isFinite(comparePrice) && comparePrice > price ? comparePrice : null;

    // Image
    let imageUrl: string | null = null;
    if (raw.images && raw.images.length > 0 && raw.images[0].src) {
      imageUrl = normalizeImageUrl(raw.images[0].src);
    } else if (raw.image && raw.image.src) {
      imageUrl = normalizeImageUrl(raw.image.src);
    }

    // Availability: require explicit positive boolean `available === true` across variants (Shopify /products.json),
    // never trusting `undefined !== false` blindly from stripped endpoints.
    const hasBooleanAvail = variants.some((v: any) => typeof v?.available === 'boolean');
    const inStock = hasBooleanAvail
      ? variants.some((v: any) => v?.available === true)
      : variants.some((v: any) => Number(v?.inventory_quantity) > 0);

    // Identifier priority: stable store product ID -> variant SKU -> handle
    let sourceIdentifier = String(raw.id || firstVariant.id || '');
    let sourceIdentifierType: 'product_id' | 'sku' | 'url_slug' = 'product_id';

    if (!sourceIdentifier) {
      if (firstVariant.sku) {
        sourceIdentifier = firstVariant.sku;
        sourceIdentifierType = 'sku';
      } else if (handle) {
        sourceIdentifier = handle;
        sourceIdentifierType = 'url_slug';
      }
    }

    if (!sourceIdentifier) return null;

    // Brand
    const vendor = raw.vendor ? normalizeWhitespace(raw.vendor) : null;
    const ramGb = extractRamFromTitle(name);
    const storageGb = extractStorageFromTitle(name);

    return {
      storeSlug: this.storeSlug,
      sourceUrl,
      sourceIdentifier,
      sourceIdentifierType,
      name,
      brand: vendor,
      modelNumber: firstVariant.sku || null,
      sku: firstVariant.sku || null,
      gtin: firstVariant.barcode || null,
      description: (raw.body_html ? normalizeWhitespace(raw.body_html.replace(/<[^>]*>?/gm, '')) : null)?.slice(0, 500) ?? null,
      imageUrl,
      price,
      originalPrice,
      discountPercent: null,
      shippingFee: 0,
      inStock,
      stockCount: null,
      ramGb,
      storageGb,
      color: null,
    };
  }

  /**
   * Multi-variant storage/RAM extraction for Telemart Shopify mobile & tablet products.
   * Groups color variants (Black / Ice Blue / White / Violet) into ONE offer per canonical
   * (ramGb, storageGb) tier where `inStock = anyVariantInTierAvailable`, selecting the
   * lowest in-stock price (or lowest OOS price if every color in that tier is sold out).
   *
   * Returns `[defaultOffer]` when `< 2` distinct storage/RAM tiers exist so non-tiered
   * products preserve 100% backward-compatible behavior.
   */
  public extractAllVariantsFromShopifyProduct(
    raw: any,
    baseUrl: string = 'https://www.telemart.pk',
    options?: { pricesInMinorUnits?: boolean }
  ): ScrapedProductSchemaType[] {
    const parseNormalizedMoney = (val: unknown): number | null => {
      if (val === null || val === undefined || val === '') return null;
      const num = typeof val === 'string' ? parseFloat(val) : Number(val);
      if (!Number.isFinite(num) || num <= 0) return null;
      return Math.round(num);
    };

    const parseRawMoney = (val: unknown): number | null => {
      if (val === null || val === undefined || val === '') return null;
      const num = typeof val === 'string' ? parseFloat(val) : Number(val);
      if (!Number.isFinite(num) || num <= 0) return null;
      return options?.pricesInMinorUnits ? Math.round(num / 100) : Math.round(num);
    };

    const normalizeRawForBase = () => {
      if (!options?.pricesInMinorUnits || !raw || !Array.isArray(raw.variants)) return raw;
      return {
        ...raw,
        variants: raw.variants.map((v: any) => ({
          ...v,
          price: parseRawMoney(v?.price) ?? 0,
          compare_at_price: parseRawMoney(v?.compare_at_price),
        })),
      };
    };

    const normalizedRaw = normalizeRawForBase();
    const base = this.extractFromShopifyProduct(normalizedRaw, baseUrl);
    if (!base) return [];

    const variants: any[] = Array.isArray(normalizedRaw?.variants) ? normalizedRaw.variants : [];
    if (variants.length < 2) return [base];

    const productType = String(normalizedRaw?.product_type || normalizedRaw?.type || '').toLowerCase();
    const optionNames = Array.isArray(normalizedRaw?.options)
      ? normalizedRaw.options.map((o: any) => String(typeof o === 'string' ? o : o?.name || '').toLowerCase())
      : [];
    const hasStorageOption = optionNames.some((n: string) =>
      /\b(?:storage|memory|ram|capacity|rom|ssd|size|configuration)\b/.test(n)
    );
    const isMobileOrTablet =
      /\b(?:smart\s*phones?|mobiles?|tablets?|ipads?|phones?|handsets?)\b/.test(productType) ||
      /\b(?:iphone|galaxy\s*[aszmfe]\d|samsung\s+[aszmfe]\d|redmi|poco|infinix|tecno|vivo|oppo|realme|honor|oneplus|pixel|itel|ipad)\b/i.test(
        base.name
      );

    if (!isMobileOrTablet && !hasStorageOption) {
      return [base];
    }

    const titleRam = extractRamFromTitle(base.name);
    const titleStorage = extractStorageFromTitle(base.name);

    interface VariantCand {
      variant: any;
      ramGb: number | null;
      storageGb: number | null;
      price: number;
      originalPrice: number | null;
      inStock: boolean;
      index: number;
    }

    const groups = new Map<string, { ramGb: number | null; storageGb: number | null; cands: VariantCand[] }>();
    const hasBooleanAvail = variants.some((v: any) => typeof v?.available === 'boolean');

    for (let idx = 0; idx < variants.length; idx++) {
      const v = variants[idx];
      if (!v || typeof v !== 'object') continue;
      // Use parseNormalizedMoney because normalizedRaw already converted minor units once
      const price = parseNormalizedMoney(v.price);
      if (!price || price <= 0) continue;

      const compare = parseNormalizedMoney(v.compare_at_price);
      const originalPrice = compare && compare > price ? compare : null;
      const inStock = hasBooleanAvail
        ? v.available === true
        : Number(v.inventory_quantity) > 0;

      const optText = [v.option1, v.option2, v.option3, v.title]
        .filter((x) => typeof x === 'string' && x.trim() && !/^default title$/i.test(x.trim()))
        .join(' ');
      const ramGb = extractRamFromTitle(optText) ?? titleRam;
      const storageGb = extractStorageFromTitle(optText) ?? titleStorage;

      if (ramGb === null && storageGb === null) continue;

      const tierKey = `${ramGb ?? 'null'}:${storageGb ?? 'null'}`;
      let grp = groups.get(tierKey);
      if (!grp) {
        grp = { ramGb, storageGb, cands: [] };
        groups.set(tierKey, grp);
      }
      grp.cands.push({ variant: v, ramGb, storageGb, price, originalPrice, inStock, index: idx });
    }

    if (groups.size < 2) {
      return [base];
    }

    // Build clean root name without marketing spam or embedded RAM/storage tokens
    let rootName = cleanCanonicalTitle(base.name, 'mobiles');
    let sp = extractSpaceRamStoragePair(rootName);
    while (sp) {
      rootName = `${rootName.slice(0, sp.index)} ${rootName.slice(sp.index + sp.matchText.length)}`
        .replace(/\s+/g, ' ')
        .trim();
      sp = extractSpaceRamStoragePair(rootName);
    }
    rootName = rootName
      .replace(/\(\s*\d{1,4}\s*(?:GB|TB)(?:\s*[-–,/+\s]\s*\d{1,3}\s*GB(?:\s*RAM)?)?\s*\)/gi, ' ')
      .replace(/\b\d{1,4}\s*(?:GB|TB)\s*[-–]\s*\d{1,3}\s*GB\s*RAM\b/gi, ' ')
      .replace(/\b\d{1,3}\s*GB\s*[\/+, ]\s*\d{1,4}\s*(?:GB|TB)\b/gi, ' ')
      .replace(/\b\d{1,2}\s*(?:GB)?\s*[\/+]\s*\d{2,4}\s*(?:GB|TB)\b/gi, ' ')
      .replace(/\b(?:16|32|64|128|256|512)\s*GB\b|\b[1248]\s*TB\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim() || base.name;

    const handle = String(normalizedRaw?.handle || '').trim();
    const baseProductId = String(normalizedRaw?.id || base.sourceIdentifier || handle);
    const firstVariantId = variants[0]?.id !== undefined && variants[0]?.id !== null ? String(variants[0].id) : null;

    const results: ScrapedProductSchemaType[] = [];
    for (const grp of groups.values()) {
      const inStockCands = grp.cands.filter((c) => c.inStock);
      const pool = inStockCands.length > 0 ? inStockCands : grp.cands;
      pool.sort((a, b) => a.price - b.price || a.index - b.index);
      const chosen = pool[0];

      const isPrimaryTier =
        (firstVariantId !== null && grp.cands.some((c) => String(c.variant?.id) === firstVariantId)) ||
        chosen.index === 0;

      const storageLabel =
        grp.storageGb !== null
          ? grp.storageGb >= 1024 && grp.storageGb % 1024 === 0
            ? `${grp.storageGb / 1024}TB`
            : `${grp.storageGb}GB`
          : null;
      const specSuffix = [grp.ramGb !== null ? `${grp.ramGb}GB` : null, storageLabel]
        .filter(Boolean)
        .join(' ');
      const variantName = specSuffix ? `${rootName} ${specSuffix}` : rootName;

      const vId = chosen.variant?.id !== undefined && chosen.variant?.id !== null ? String(chosen.variant.id) : null;
      const sourceUrl = handle
        ? vId
          ? `${baseUrl}/products/${handle}?variant=${vId}`
          : `${baseUrl}/products/${handle}`
        : base.sourceUrl;

      const sourceIdentifier = isPrimaryTier
        ? baseProductId
        : `${baseProductId}:${grp.ramGb ?? 0}gb:${grp.storageGb ?? 0}gb`;

      results.push({
        ...base,
        name: variantName,
        sourceUrl,
        sourceIdentifier,
        sourceIdentifierType: 'product_id',
        modelNumber: chosen.variant?.sku || base.modelNumber,
        sku: chosen.variant?.sku || base.sku,
        gtin: chosen.variant?.barcode || base.gtin,
        price: chosen.price,
        originalPrice: chosen.originalPrice,
        inStock: inStockCands.length > 0,
        ramGb: grp.ramGb,
        storageGb: grp.storageGb,
        color: null,
      });
    }

    results.sort(
      (a, b) =>
        (a.storageGb ?? 0) - (b.storageGb ?? 0) ||
        (a.ramGb ?? 0) - (b.ramGb ?? 0)
    );
    return results;
  }

  /**
   * Extracts product from Telemart HTML page (for fixture testing).
   */
  public extractFromHtml(html: string, url: string): any | null {
    const $ = cheerio.load(html);

    let name = normalizeWhitespace(
      $('meta[property="og:title"]').attr('content') ||
      $('.page-title span').first().text() ||
      $('h1').first().text() ||
      $('title').text().split('– TeleX')[0].trim() ||
      ''
    );

    if (!name) return null;

    const priceText =
      $('meta[property="og:price:amount"]').attr('content') ||
      $('[data-price-type="finalPrice"] .price').first().text() ||
      $('.price-item--regular').first().text() ||
      $('.price').first().text();
    const price = parsePrice(priceText);
    if (!price) return null;

    const oldPriceText = $('.price-item--sale').first().text();
    const originalPrice = parsePrice(oldPriceText);

    const imageUrl =
      normalizeImageUrl($('meta[property="og:image:secure_url"]').attr('content')) ||
      normalizeImageUrl($('meta[property="og:image"]').attr('content')) ||
      normalizeImageUrl($('.product__media img').attr('src')) ||
      null;

    const htmlNoScripts = html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ');
    let ldOutOfStock = false;
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        const parsed = JSON.parse($(el).html() || '{}');
        const nodes = Array.isArray(parsed) ? parsed : Array.isArray(parsed['@graph']) ? parsed['@graph'] : [parsed];
        for (const n of nodes) {
          if (String(n?.['@type'] || '').includes('Product') && n.offers) {
            const offs = Array.isArray(n.offers) ? n.offers : [n.offers];
            const avs = offs.map((o: any) => String(o?.availability || '').toLowerCase()).filter(Boolean);
            if (avs.length > 0 && avs.every((a: string) => /outofstock|soldout|discontinued/.test(a))) {
              ldOutOfStock = true;
            }
          }
        }
      } catch {}
    });

    const cartBtn = $('button[name="add"], form[action*="/cart/add"] button[type="submit"], .product-form__submit').first();
    const cartBtnText = cartBtn.text().toLowerCase();
    const hasCartForm = $('form[action*="/cart/add"]').length > 0;
    const isBtnOos =
      cartBtn.length > 0 &&
      (cartBtn.is('[disabled], .disabled') || /\b(?:sold\s*out|out\s*of\s*stock|unavailable|notify)\b/i.test(cartBtnText));
    const hasOosEl = $('.sold-out, .out-of-stock, .badge--sold-out').length > 0;
    const hasOosBodyText = /\b(?:sold\s*out|out\s*of\s*stock)\b/i.test(
      htmlNoScripts.match(/<main\b[\s\S]*?<\/main>/i)?.[0] || ''
    );
    const inStock =
      !ldOutOfStock &&
      !isBtnOos &&
      !hasOosEl &&
      !(hasCartForm && cartBtn.length === 0) &&
      !hasOosBodyText;

    const sku = normalizeWhitespace($('.product.attribute.sku .value, .sku').first().text()) || null;
    const urlSlug = url.split('/').pop()?.split('?')[0] || null;

    return {
      storeSlug: this.storeSlug,
      sourceUrl: url,
      sourceIdentifier: sku || urlSlug || 'unknown-telemart',
      sourceIdentifierType: sku ? 'sku' : 'url_slug',
      name,
      brand: null,
      modelNumber: sku,
      sku,
      gtin: null,
      description: null,
      imageUrl,
      price,
      originalPrice: originalPrice && originalPrice > price ? originalPrice : null,
      discountPercent: null,
      shippingFee: 0,
      inStock,
      stockCount: null,
      ramGb: extractRamFromTitle(name),
      storageGb: extractStorageFromTitle(name),
      color: null,
    };
  }
}
