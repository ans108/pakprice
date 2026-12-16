import { chromium, Browser, BrowserContext, Page } from 'playwright';
import * as cheerio from 'cheerio';
import axios from 'axios';
import { BaseScraper, logger } from '../base/BaseScraper';
import { ScrapedProductSchemaType } from '../../types/scraperTypes';
import { scraperConfig } from '../../config/scraperConfig';
import { STORE_CATEGORY_MAP } from '../../config/categoryMap';
import {
  parsePrice,
  delay,
  normalizeWhitespace,
  normalizeImageUrl,
  withRetry,
  StoreAccessBlockedError,
} from '../../utils/scraperUtils';
import {
  extractRamFromTitle,
  extractStorageFromTitle,
  decodeHtmlEntities,
  sanitizeTruncatedDescription,
} from '@pakprice/shared';

function cleanStoreSku(raw: unknown): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = normalizeWhitespace(raw);
  if (!trimmed || trimmed.length < 2) return null;
  if (/^(?:n\/?a|na|none|null|undefined|-+|_+)$/i.test(trimmed)) return null;
  return trimmed;
}

export class AlFatahScraper extends BaseScraper {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;

  constructor() {
    super('al-fatah');
  }

  async scrape(): Promise<ScrapedProductSchemaType[]> {
    const products: ScrapedProductSchemaType[] = [];

    const categoryDefs = STORE_CATEGORY_MAP['al-fatah'] || [
      { url: 'https://www.alfatah.com.pk/?s=dawlance&post_type=product', categorySlug: 'home-appliances', categoryName: 'Dawlance' },
    ];

    for (const catDef of categoryDefs) {
      if (scraperConfig.maxProducts && products.length >= scraperConfig.maxProducts) {
        break;
      }

      try {
        logger.info({ store: this.storeSlug, url: catDef.url }, 'Querying Al-Fatah products');

        // Fast Cheerio extraction over HTTP
        try {
          const res = await axios.get(catDef.url, {
            headers: {
              'User-Agent': scraperConfig.userAgent,
              Accept: 'text/html,application/xhtml+xml',
            },
            timeout: scraperConfig.navigationTimeoutMs,
          });

          if (res.status === 200 && typeof res.data === 'string') {
            const listProds = this.extractProductsFromListingHtml(res.data, catDef.categorySlug);
            for (const prod of listProds) {
              if (scraperConfig.maxProducts && products.length >= scraperConfig.maxProducts) break;
              products.push(prod);
              logger.info({ store: this.storeSlug, name: prod.name, price: prod.price }, 'Extracted Al-Fatah product from search');
            }
            continue;
          }
        } catch (httpErr: any) {
          logger.warn({ store: this.storeSlug, url: catDef.url, err: httpErr.message }, 'Direct HTTP listing fetch failed, falling back to Playwright');
        }

        // Playwright fallback
        if (!this.browser) {
          this.browser = await chromium.launch({ headless: true });
          this.context = await this.createContext(this.browser);
        }
        if (!this.context) {
          this.context = await this.createContext(this.browser);
        }
        const page = await this.context.newPage();
        try {
          await withRetry(async () => {
            await page.goto(catDef.url, {
              waitUntil: 'domcontentloaded',
              timeout: scraperConfig.navigationTimeoutMs,
            });
          });
          await this.checkAntiBotBlock(page, catDef.url);
          const html = await page.content();
          const listProds = this.extractProductsFromListingHtml(html, catDef.categorySlug);
          for (const prod of listProds) {
            if (scraperConfig.maxProducts && products.length >= scraperConfig.maxProducts) break;
            products.push(prod);
          }
        } finally {
          await page.close().catch(() => {});
        }
      } catch (err: any) {
        if (err instanceof StoreAccessBlockedError) throw err;
        logger.error({ store: this.storeSlug, url: catDef.url, err: err.message }, 'Failed to scrape Al-Fatah category');
      }
    }

    if (this.context) await this.context.close().catch(() => {});
    if (this.browser) await this.browser.close().catch(() => {});

    return products;
  }

  /**
   * Search Al-Fatah for products matching a specific query string.
   */
  async searchProducts(query: string, categorySlug = 'home-appliances'): Promise<ScrapedProductSchemaType[]> {
    const url = `https://www.alfatah.com.pk/?s=${encodeURIComponent(query)}&post_type=product`;
    try {
      const res = await axios.get(url, {
        headers: {
          'User-Agent': scraperConfig.userAgent,
          Accept: 'text/html,application/xhtml+xml',
        },
        timeout: 10000,
      });
      if (res.status === 200 && typeof res.data === 'string') {
        return this.extractProductsFromListingHtml(res.data, categorySlug);
      }
    } catch (err: any) {
      logger.warn({ store: this.storeSlug, query, err: err.message }, 'Al-Fatah search request failed');
    }
    return [];
  }

  /**
   * Pure extraction function from Al-Fatah WooCommerce search / category listing HTML.
   */
  public extractProductsFromListingHtml(html: string, categorySlug = 'home-appliances'): ScrapedProductSchemaType[] {
    const $ = cheerio.load(html);
    const results: ScrapedProductSchemaType[] = [];

    $('.product, .product-grid-item, .type-product').each((_, el) => {
      try {
        const titleEl = $(el).find('.woocommerce-loop-product__title, .product-title, h3, h2').first();
        const name = normalizeWhitespace(titleEl.text());
        if (!name) return;

        const href = $(el).find('a.woocommerce-LoopProduct-link, .product-element-top a, a').first().attr('href');
        if (!href || !href.startsWith('http') || !href.includes('/product/')) return;

        // Parse price: get the lowest price if range or discount
        let price = 0;
        let originalPrice: number | null = null;

        const insPrice = $(el).find('.price ins .woocommerce-Price-amount, ins .woocommerce-Price-amount').first().text();
        const delPrice = $(el).find('.price del .woocommerce-Price-amount, del .woocommerce-Price-amount').first().text();
        const regPrice = $(el).find('.price .woocommerce-Price-amount, .woocommerce-Price-amount').first().text();

        if (insPrice) {
          price = parsePrice(insPrice) || 0;
          if (delPrice) originalPrice = parsePrice(delPrice);
        } else if (regPrice) {
          price = parsePrice(regPrice) || 0;
        }

        if (price <= 0) return;

        const imgEl = $(el).find('img').first();
        const rawImg = imgEl.attr('src') || imgEl.attr('data-src') || imgEl.attr('data-lazy-src') || null;
        const imageUrl = normalizeImageUrl(rawImg);

        const urlSlug = href.split('/').filter(Boolean).pop()?.replace('.html', '') || null;
        const sourceIdentifier = urlSlug || name.toLowerCase().replace(/[^a-z0-9]/g, '-');
        const inStock = !$(el).hasClass('outofstock') && !$(el).find('.out-of-stock').length;

        const ramGb = extractRamFromTitle(name);
        const storageGb = extractStorageFromTitle(name);

        const prod: ScrapedProductSchemaType = {
          storeSlug: this.storeSlug,
          sourceUrl: href,
          sourceIdentifier: String(sourceIdentifier),
          sourceIdentifierType: 'url_slug',
          name,
          brand: null,
          modelNumber: null,
          sku: null,
          gtin: null,
          description: null,
          imageUrl,
          price,
          originalPrice,
          discountPercent: originalPrice && originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : null,
          shippingFee: 0,
          inStock,
          stockCount: null,
          ramGb,
          storageGb,
          color: null,
        };

        const validated = this.validateProduct(prod);
        if (validated) results.push(validated);
      } catch {}
    });

    return results;
  }

  /**
   * Pure extraction function from WooCommerce Store REST API JSON item.
   */
  public extractProductFromJson(item: any, categorySlug?: string): ScrapedProductSchemaType | null {
    if (!item || !item.name) return null;

    const currency = item.prices?.currency_code;
    if (currency && String(currency).toUpperCase() !== 'PKR') return null;

    const name = normalizeWhitespace(decodeHtmlEntities(String(item.name)));
    if (!name) return null;

    const minorUnit =
      typeof item.prices?.currency_minor_unit === 'number' && item.prices.currency_minor_unit > 0
        ? item.prices.currency_minor_unit
        : 0;
    const divisor = Math.pow(10, minorUnit);

    const parseWooPrice = (val: unknown): number | null => {
      if (val === null || val === undefined || val === '') return null;
      const numeric = parseFloat(String(val).replace(/,/g, ''));
      if (!Number.isFinite(numeric) || numeric <= 0) return null;
      const adjusted = minorUnit > 0 ? numeric / divisor : numeric;
      return parsePrice(String(adjusted));
    };

    const price =
      parseWooPrice(item.prices?.price) ||
      parseWooPrice(item.prices?.price_range?.min_amount) ||
      parseWooPrice(item.prices?.sale_price) ||
      parseWooPrice(item.prices?.regular_price) ||
      parseWooPrice(item.prices?.price_range?.max_amount);
    if (!price || price <= 0) return null;

    let originalPrice: number | null = null;
    const reg =
      parseWooPrice(item.prices?.regular_price) ||
      parseWooPrice(item.prices?.price_range?.max_amount);
    if (reg && reg > price) originalPrice = reg;

    const sourceUrl = item.permalink || `https://www.alfatah.com.pk/product/${item.slug}/`;
    const sku = cleanStoreSku(item.sku ? String(item.sku) : null);
    const sourceIdentifier = sku || (item.id ? String(item.id) : item.slug);
    const sourceIdentifierType: 'sku' | 'product_id' | 'url_slug' = sku ? 'sku' : (item.id ? 'product_id' : 'url_slug');

    const imageUrl = normalizeImageUrl(item.images?.[0]?.src || null);
    const inStock =
      typeof item.is_in_stock === 'boolean'
        ? item.is_in_stock
        : item.is_purchasable === true;

    const rawBrand = item.brands?.[0]?.name || null;
    const brand = rawBrand ? normalizeWhitespace(decodeHtmlEntities(String(rawBrand))) : null;
    const ramGb = extractRamFromTitle(name);
    const storageGb = extractStorageFromTitle(name);
    const description = sanitizeTruncatedDescription(item.short_description || item.description, 500);

    const product: ScrapedProductSchemaType = {
      storeSlug: this.storeSlug,
      sourceUrl,
      sourceIdentifier: String(sourceIdentifier),
      sourceIdentifierType,
      name,
      brand,
      modelNumber: null,
      sku,
      gtin: null,
      description,
      imageUrl,
      price,
      originalPrice,
      discountPercent: originalPrice && originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : null,
      shippingFee: 0,
      inStock,
      stockCount: null,
      ramGb,
      storageGb,
      color: null,
    };

    return this.validateProduct(product);
  }

  /**
   * Pure extraction function from WooCommerce PDP HTML.
   */
  public extractProductFromHtml(html: string, url: string, categorySlug?: string): ScrapedProductSchemaType | null {
    const $ = cheerio.load(html);

    // Check JSON-LD first (supports object, @graph, or top-level array)
    let jsonLdProduct: any = null;
    $('script[type="application/ld+json"]').each((_, s) => {
      if (jsonLdProduct) return;
      try {
        const parsed = JSON.parse($(s).html() || '{}');
        const candidates = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed['@graph'])
            ? parsed['@graph']
            : [parsed];
        for (const node of candidates) {
          const t = String(node?.['@type'] || '');
          if (t === 'Product' || t.includes('Product')) {
            jsonLdProduct = node;
            break;
          }
        }
      } catch {}
    });

    const rawTitle = jsonLdProduct?.name || $('h1.product_title, h1.page-title, h1').first().text();
    const name = normalizeWhitespace(decodeHtmlEntities(String(rawTitle || '')));
    if (!name) return null;

    // Price: JSON-LD Offer / AggregateOffer / priceSpecification -> scoped summary DOM ONLY (avoid mini-cart ₨0 / sidebar filters)
    let rawPrice = '';
    let ldListPrice: number | null = null;
    const ldOffers = jsonLdProduct?.offers;
    const offerObj = Array.isArray(ldOffers) ? ldOffers[0] : ldOffers;
    if (offerObj) {
      if (offerObj.price) rawPrice = String(offerObj.price);
      else if (offerObj.lowPrice) rawPrice = String(offerObj.lowPrice);
      else if (Array.isArray(offerObj.priceSpecification)) {
        const mainSpec = offerObj.priceSpecification.find(
          (sp: any) => sp?.price && !String(sp?.priceType || '').includes('ListPrice')
        );
        if (mainSpec?.price) rawPrice = String(mainSpec.price);
      }
      if (Array.isArray(offerObj.priceSpecification)) {
        const listSpec = offerObj.priceSpecification.find((sp: any) =>
          String(sp?.priceType || '').includes('ListPrice')
        );
        if (listSpec?.price) ldListPrice = parsePrice(String(listSpec.price));
      }
    }

    const summaryScope = $('div.summary, div.entry-summary, .product-summary, .product-info').first();
    const priceRoot = summaryScope.length > 0 ? summaryScope : $('div.product').first();

    let price = parsePrice(rawPrice);
    if (!price || price <= 0) {
      const cleanSummary = priceRoot.clone();
      cleanSummary
        .find('.products, .product-grid-item, .related, .upsells, .cross-sells, .yith-wfbt-section, .fbt-section, .wd-products-element, .widget')
        .remove();

      const mainPriceText = cleanSummary.find('p.price').first().text().trim();
      if (mainPriceText && /(?:call\s+for|text\s+or\s+call|coming\s+soon)/i.test(mainPriceText)) {
        return null;
      }

      const candidates = [
        cleanSummary.find('p.price ins .woocommerce-Price-amount, p.price ins .amount').first().text(),
        cleanSummary.find('.woocommerce-variation-price .price ins .amount, .woocommerce-variation-price .price .amount').first().text(),
        cleanSummary.find('p.price .woocommerce-Price-amount, p.price .amount').first().text(),
        cleanSummary.find('.woocommerce-Price-amount').first().text(),
      ];
      for (const c of candidates) {
        const parsed = parsePrice(c);
        if (parsed && parsed > 0) {
          price = parsed;
          break;
        }
      }
    }
    if (!price || price <= 0) return null;

    // Original price
    let originalPrice: number | null = null;
    const oldPriceText = priceRoot
      .find('p.price del .woocommerce-Price-amount, p.price del .amount, .price del .amount, .price del .woocommerce-Price-amount')
      .first()
      .text()
      .trim();
    if (oldPriceText) {
      const parsed = parsePrice(oldPriceText);
      if (parsed && parsed > price) originalPrice = parsed;
    }
    if (!originalPrice && ldListPrice && ldListPrice > price) {
      originalPrice = ldListPrice;
    }

    // SKU & reliable identifier fallback (ignore WooCommerce "N/A" placeholders!)
    const rawSkuDom = $('.sku_wrapper .sku, [itemprop="sku"]').first().text();
    const sku = cleanStoreSku(jsonLdProduct?.sku) || cleanStoreSku(rawSkuDom);
    const wooId =
      cleanStoreSku(String($('button[name="add-to-cart"], input[name="product_id"]').first().val() || '')) ||
      null;
    const urlSlug = url.split('/').filter(Boolean).pop()?.replace('.html', '') || null;
    const sourceIdentifier = sku || wooId || urlSlug;
    const sourceIdentifierType: 'sku' | 'product_id' | 'url_slug' = sku
      ? 'sku'
      : wooId
        ? 'product_id'
        : 'url_slug';
    if (!sourceIdentifier) return null;

    // Image
    const rawImg = jsonLdProduct?.image || $('meta[property="og:image"]').attr('content') || $('.woocommerce-product-gallery img').first().attr('src');
    const imageUrl = normalizeImageUrl(Array.isArray(rawImg) ? rawImg[0] : rawImg);

    // Stock (supports both WooCommerce and migrated Shopify Dawn DOM)
    let inStock = true;
    const htmlNoScripts = html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ');
    const availLower = String(offerObj?.availability || '').toLowerCase();
    const hasOosDom = $('.stock.out-of-stock, p.out-of-stock, .outofstock, .sold-out, .badge--sold-out').length > 0;
    const addCartBtn = $(
      'button[name="add-to-cart"], .single_add_to_cart_button, button[name="add"], form[action*="/cart/add"] button[type="submit"], .product-form__submit'
    ).first();
    const cartBtnText = addCartBtn.text().toLowerCase();
    const disabledCartBtn =
      addCartBtn.length > 0 &&
      (addCartBtn.is('[disabled], .disabled') || /\b(?:sold\s*out|out\s*of\s*stock|unavailable|notify)\b/i.test(cartBtnText));
    const hasMainOosText = /\b(?:sold\s*out|out\s*of\s*stock)\b/i.test(
      htmlNoScripts.match(/<(?:main|div[^>]*id=["']product-[^"']*["'])[\s\S]*?<\/(?:main|div)>/i)?.[0] || ''
    );
    if (availLower) {
      inStock = availLower.includes('instock') && !hasOosDom && !disabledCartBtn && !hasMainOosText;
    } else if (hasOosDom || disabledCartBtn || hasMainOosText) {
      inStock = false;
    } else if ($('form.cart, form[action*="/cart/add"]').length > 0 && addCartBtn.length === 0) {
      inStock = false;
    }

    const rawBrand = jsonLdProduct?.brand?.name || $('.posted_in a').first().text().trim() || null;
    const brand = rawBrand ? normalizeWhitespace(decodeHtmlEntities(String(rawBrand))) : null;
    const description = sanitizeTruncatedDescription(
      jsonLdProduct?.description ||
        $('.woocommerce-product-details__short-description').first().text() ||
        $('meta[property="og:description"]').attr('content'),
      500
    );
    const ramGb = extractRamFromTitle(name);
    const storageGb = extractStorageFromTitle(name);

    const product: ScrapedProductSchemaType = {
      storeSlug: this.storeSlug,
      sourceUrl: url,
      sourceIdentifier: String(sourceIdentifier),
      sourceIdentifierType,
      name,
      brand,
      modelNumber: null,
      sku,
      gtin: null,
      description,
      imageUrl,
      price,
      originalPrice,
      discountPercent: originalPrice && originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : null,
      shippingFee: 0,
      inStock,
      stockCount: null,
      ramGb,
      storageGb,
      color: null,
    };

    return this.validateProduct(product);
  }
}
