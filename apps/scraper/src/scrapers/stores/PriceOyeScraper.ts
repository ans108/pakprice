import { chromium, Browser, BrowserContext, Page } from 'playwright';
import * as cheerio from 'cheerio';
import { BaseScraper, logger } from '../base/BaseScraper';
import { ScrapedProductSchemaType } from '../../types/scraperTypes';
import { scraperConfig } from '../../config/scraperConfig';
import { 
  parsePrice, 
  delay, 
  parseDiscountPercent, 
  normalizeWhitespace, 
  normalizeImageUrl,
  withRetry,
  StoreAccessBlockedError
} from '../../utils/scraperUtils';
import {
  extractRamFromTitle,
  extractStorageFromTitle,
  extractPriceOyeVariantsFromDataPrices,
  inspectPriceOyePageStatus,
  matchPriceOyeVariantOffer,
} from '@pakprice/shared';

export class PriceOyeScraper extends BaseScraper {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;

  constructor() {
    super('priceoye');
  }

  async scrape(): Promise<ScrapedProductSchemaType[]> {
    const products: ScrapedProductSchemaType[] = [];
    
    try {
      this.browser = await chromium.launch({ headless: true });
      this.context = await this.createContext(this.browser);
      const page = await this.context.newPage();
      page.setDefaultTimeout(scraperConfig.selectorTimeoutMs);
      page.setDefaultNavigationTimeout(scraperConfig.navigationTimeoutMs);

      // Scrape key product categories (live PriceOye category paths)
      const categories = [
        'https://priceoye.pk/mobiles',
        'https://priceoye.pk/mobiles/samsung',
        'https://priceoye.pk/mobiles/apple',
        'https://priceoye.pk/mobiles/xiaomi',
        'https://priceoye.pk/mobiles/infinix',
        'https://priceoye.pk/mobiles/tecno',
        'https://priceoye.pk/mobiles/vivo',
        'https://priceoye.pk/laptops',
        'https://priceoye.pk/tablets',
        'https://priceoye.pk/smart-watches',
        'https://priceoye.pk/wireless-earbuds',
        'https://priceoye.pk/power-banks',
      ];

      for (const categoryUrl of categories) {
        if (scraperConfig.maxProducts && products.length >= scraperConfig.maxProducts) {
          break;
        }
        try {
          logger.info({ store: this.storeSlug, url: categoryUrl }, 'Navigating to category');
          
          await withRetry(async () => {
            await page.goto(categoryUrl, { 
              waitUntil: 'domcontentloaded', 
              timeout: scraperConfig.navigationTimeoutMs 
            });
          });

          await this.checkAntiBotBlock(page, categoryUrl);
          await delay(scraperConfig.delayMs);

          const html = await page.content();
          const $ = cheerio.load(html);

          const productLinks: string[] = [];
          
          $('.productBox a, .product-list a, .product-card a').each((_, el) => {
            const href = $(el).attr('href');
            if (href) {
              const fullUrl = href.startsWith('http') ? href : `https://priceoye.pk${href}`;
              productLinks.push(fullUrl);
            }
          });

          const uniqueLinks = [...new Set(productLinks)];
          logger.info({ store: this.storeSlug, category: categoryUrl, found: uniqueLinks.length }, 'Discovered product links');

          const maxPerCategory = scraperConfig.maxProducts 
            ? Math.min(scraperConfig.maxProducts - products.length, uniqueLinks.length) 
            : Math.min(40, uniqueLinks.length);

          for (let i = 0; i < maxPerCategory; i++) {
            if (scraperConfig.maxProducts && products.length >= scraperConfig.maxProducts) {
              break;
            }
            const link = uniqueLinks[i];
            try {
              const variants = await withRetry(async () => {
                return await this.scrapeAllVariants(link, page);
              });

              for (const product of variants) {
                if (product.isDiscontinued) {
                  logger.info({ store: this.storeSlug, link, name: product.name }, 'Skipping discontinued PriceOye product');
                  continue;
                }
                if (scraperConfig.maxProducts && products.length >= scraperConfig.maxProducts) {
                  break;
                }
                const validProduct = this.validateProduct(product);
                if (validProduct) products.push(validProduct);
              }
            } catch (error: any) {
              if (error instanceof StoreAccessBlockedError) {
                throw error;
              }
              logger.error({ store: this.storeSlug, link, error: error.message }, 'Failed to scrape product page');
            }
            await delay(scraperConfig.delayMs);
          }
        } catch (catError: any) {
          if (catError instanceof StoreAccessBlockedError) {
            throw catError;
          }
          logger.error({ store: this.storeSlug, category: categoryUrl, error: catError.message }, 'Failed to scrape category');
        }
      }

    } catch (error: any) {
      logger.error({ store: this.storeSlug, error: error.message }, 'Scraper failed');
      throw error;
    } finally {
      if (this.context) {
        await this.context.close().catch(() => {});
      }
      if (this.browser) {
        await this.browser.close().catch(() => {});
      }
    }

    return products;
  }

  public async scrapeProductPage(page: Page, url: string): Promise<ScrapedProductSchemaType | null> {
    logger.debug({ store: this.storeSlug, url }, 'Scraping product page');
    
    // Fast path: fetch HTML directly via Playwright context request (bypasses heavy 3rd-party tracking scripts)
    try {
      const response = await page.request.get(url, {
        headers: { 'User-Agent': scraperConfig.userAgent },
        timeout: 15000,
      });
      if (response.ok()) {
        const html = await response.text();
        const extracted = this.extractProductFromHtml(html, url);
        if (extracted && extracted.price) {
          return extracted;
        }
      }
    } catch (fastErr: any) {
      logger.debug({ store: this.storeSlug, url, err: fastErr.message }, 'Fast fetch fallback to page navigation');
    }

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: scraperConfig.navigationTimeoutMs });
    
    await this.checkAntiBotBlock(page, url);

    if (page.url().includes('404')) return null;

    const html = await page.content();
    return this.extractProductFromHtml(html, url);
  }

  public async scrapeAllVariants(url: string, page?: Page): Promise<ScrapedProductSchemaType[]> {
    logger.debug({ store: this.storeSlug, url }, 'Scraping all PriceOye product variants');
    if (page) {
      try {
        const response = await page.request.get(url, {
          headers: { 'User-Agent': scraperConfig.userAgent },
          timeout: 15000,
        });
        if (response.ok()) {
          const html = await response.text();
          const all = this.extractAllVariantsFromHtml(html, url);
          if (all.length > 0) return all;
        }
      } catch (fastErr: any) {
        logger.debug({ store: this.storeSlug, url, err: fastErr.message }, 'Fast multi-variant fetch fallback to navigation');
      }

      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: scraperConfig.navigationTimeoutMs });
      await this.checkAntiBotBlock(page, url);
      if (page.url().includes('404')) return [];
      const html = await page.content();
      return this.extractAllVariantsFromHtml(html, url);
    }

    const res = await fetch(url, {
      headers: {
        'User-Agent': scraperConfig.userAgent,
        Accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return [];
    const finalUrl = res.url || url;
    if (finalUrl.includes('404')) return [];
    const html = await res.text();
    return this.extractAllVariantsFromHtml(html, finalUrl);
  }

  /**
   * Extract every distinct Storage/RAM configuration from a PriceOye PDP
   * (`window.product_data.product_config.dataPrices`), preserving the default active
   * chip's canonical URL and product_id while assigning distinct spec-qualified
   * identifiers and `?storage=...` URLs to additional tiers so all variants are
   * scraped cleanly without collapsing in DB.
   */
  public extractAllVariantsFromHtml(html: string, url: string): ScrapedProductSchemaType[] {
    let cleanUrl = url;
    try {
      const parsed = new URL(url);
      parsed.searchParams.delete('storage');
      parsed.hash = '';
      cleanUrl = parsed.toString();
    } catch {
      cleanUrl = url.split('?')[0].split('#')[0];
    }

    const base = this.extractProductFromHtml(html, cleanUrl);
    if (!base) return [];

    const dataOffers = extractPriceOyeVariantsFromDataPrices(html);
    if (dataOffers.length < 2) {
      return [base];
    }

    const $ = cheerio.load(html);
    const activeChipText = $(
      '.po-variant-card a[data-vars-location="storage"].active, .product-variant a[data-vars-location="storage"].active, li.size-item.active a'
    )
      .first()
      .text()
      .trim();
    const activeRam = activeChipText ? extractRamFromTitle(activeChipText) : base.ramGb;
    const activeStorage = activeChipText ? extractStorageFromTitle(activeChipText) : base.storageGb;

    let activeOffer = dataOffers.find(
      (o) => o.storageGb === activeStorage && (activeRam === null || o.ramGb === activeRam)
    );
    if (!activeOffer) {
      activeOffer =
        dataOffers.find((o) => o.price === base.price) ||
        dataOffers[0];
    }

    // Strip any trailing spec token on the base product title when generating variant-specific names
    const cleanRootName = normalizeWhitespace(
      base.name
        .replace(/\(\s*\d{1,4}\s*(?:GB|TB)(?:\s*[-–,/]\s*\d{1,3}\s*GB(?:\s*RAM)?)?\s*\)/gi, ' ')
        .replace(/\(\s*\d{1,3}\s*GB(?:\s*[-–,/]\s*\d{1,4}\s*(?:GB|TB))?\s*\)/gi, ' ')
        .replace(/\b\d{1,4}\s*(?:GB|TB)\s*[-–]\s*\d{1,3}\s*GB\s*RAM\b/gi, ' ')
        .replace(/\b\d{1,3}\s*GB\s*[\/+, ]\s*\d{1,4}\s*(?:GB|TB)\b/gi, ' ')
        .replace(/\b\d{1,2}\s*[\/+]\s*\d{2,4}\s*(?:GB|TB)\b/gi, ' ')
        .replace(/\b(?:64|128|256|512)\s*GB\b|\b[12]\s*TB\b/gi, ' ')
    ) || base.name;

    const results: ScrapedProductSchemaType[] = [];
    for (const offer of dataOffers) {
      const isDefault =
        offer.ramGb === activeOffer.ramGb && offer.storageGb === activeOffer.storageGb;

      const baseId = offer.productId || base.sourceIdentifier;
      const storageLabel =
        offer.storageGb !== null
          ? offer.storageGb >= 1024
            ? `${offer.storageGb / 1024}TB`
            : `${offer.storageGb}GB`
          : null;
      const specTitleSuffix = [offer.ramGb !== null ? `${offer.ramGb}GB` : null, storageLabel]
        .filter(Boolean)
        .join(' ');

      const variantUrl = isDefault
        ? cleanUrl
        : `${cleanUrl}${cleanUrl.includes('?') ? '&' : '?'}storage=${encodeURIComponent(offer.storageSlug)}`;

      const variantIdentifier = isDefault
        ? base.sourceIdentifier
        : `${baseId}:${offer.ramGb ?? 0}gb:${offer.storageGb ?? 0}gb`;

      results.push({
        ...base,
        name: isDefault ? base.name : (specTitleSuffix ? `${cleanRootName} ${specTitleSuffix}` : base.name),
        sourceUrl: variantUrl,
        sourceIdentifier: variantIdentifier,
        sourceIdentifierType: offer.productId ? 'product_id' : base.sourceIdentifierType,
        price: offer.price,
        originalPrice: offer.originalPrice,
        discountPercent: offer.discountPercent,
        inStock: base.isDiscontinued ? false : offer.inStock,
        isDiscontinued: base.isDiscontinued,
        ramGb: offer.ramGb,
        storageGb: offer.storageGb,
      });
    }

    // Keep default/active chip first so callers indexing [0] preserve default behavior
    results.sort((a, b) => {
      const aDef = a.sourceUrl === cleanUrl ? 0 : 1;
      const bDef = b.sourceUrl === cleanUrl ? 0 : 1;
      if (aDef !== bDef) return aDef - bDef;
      return (a.storageGb ?? 0) - (b.storageGb ?? 0) || (a.ramGb ?? 0) - (b.ramGb ?? 0);
    });

    return results;
  }

  /**
   * Extract the exact variant matching `target` (URL `?storage=` or `(ramGb, storageGb)`)
   * from a PriceOye HTML document. Returns null instead of a wrong default tier price
   * when the PDP has multiple storage/RAM tiers and none matches the requested tier.
   */
  public extractMatchingVariantFromHtml(
    html: string,
    url: string,
    target: { ramGb?: number | null; storageGb?: number | null; productUrl?: string | null }
  ): ScrapedProductSchemaType | null {
    const all = this.extractAllVariantsFromHtml(html, url);
    if (all.length === 0) return null;
    if (all.length === 1) return all[0];

    const dataOffers = extractPriceOyeVariantsFromDataPrices(html);
    const matchedOffer = matchPriceOyeVariantOffer(dataOffers, {
      ramGb: target.ramGb ?? null,
      storageGb: target.storageGb ?? null,
      productUrl: target.productUrl ?? url,
    });
    if (matchedOffer) {
      const hit = all.find(
        (v) => v.ramGb === matchedOffer.ramGb && v.storageGb === matchedOffer.storageGb
      );
      if (hit) return hit;
    }

    if (target.ramGb != null || target.storageGb != null || /storage=/i.test(target.productUrl || '')) {
      return null;
    }
    return all[0];
  }

  /**
   * Pure extraction function: parses product details from PriceOye HTML.
   * Public for deterministic testing against fixtures without browser dependencies.
   */
  public extractProductFromHtml(html: string, url: string): ScrapedProductSchemaType | null {
    const $ = cheerio.load(html);

    // 0. Parse structured JSON-LD if present (canonical, authoritative)
    let ldProduct: any = null;
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        const parsed = JSON.parse($(el).html() || '{}');
        if (parsed['@type'] === 'Product') {
          ldProduct = parsed;
        }
      } catch {}
    });

    // 1. Name and Brand
    let nameStr = normalizeWhitespace(
      (ldProduct && ldProduct.name) ||
      $('h3.product-title').first().text() ||
      $('h1').first().text() ||
      $('.product-title').first().text() ||
      $('.product-name').first().text()
    );
    if (!nameStr) {
      const titleText = $('title').text();
      if (titleText.includes('Price in Pakistan')) {
        nameStr = titleText.split('Price in Pakistan')[0].trim();
      }
    }
    
    if (!nameStr) {
      logger.debug({ url }, 'Failed to parse name');
      return null;
    }

    // Brand extraction: JSON-LD -> Breadcrumbs -> URL -> Title prefix
    let brandStr: string | null = null;
    if (ldProduct && ldProduct.brand) {
      brandStr = typeof ldProduct.brand === 'object' ? ldProduct.brand.name || null : String(ldProduct.brand);
    }
    if (!brandStr) {
      const breadcrumbItems = $('.breadcrumb li, ol.breadcrumb li, .breadcrumbs li')
        .map((_, el) => $(el).text().trim())
        .get()
        .filter(Boolean);
      if (breadcrumbItems.length >= 2) {
        const candidate = breadcrumbItems[1];
        if (!['mobiles', 'smartphones', 'tablets', 'laptops'].includes(candidate.toLowerCase())) {
          brandStr = candidate;
        }
      }
    }
    if (!brandStr) {
      const KNOWN_BRANDS = [
        'Samsung', 'Apple', 'Xiaomi', 'Infinix', 'Tecno', 'Vivo', 'Realme',
        'Honor', 'Oppo', 'Google', 'OnePlus', 'Lenovo', 'HP', 'Dell', 'Huawei',
        'Nokia', 'Sony', 'Asus', 'Acer', 'Zero', 'Kieslect', 'Kospet', 'Mibro'
      ];
      for (const b of KNOWN_BRANDS) {
        if (new RegExp(`^${b}\\b`, 'i').test(nameStr)) {
          brandStr = b;
          break;
        }
      }
    }

    // 2. Price extraction — scoped to first instance to prevent concatenating accessory bundles
    let price: number | null = null;
    if (ldProduct && ldProduct.offers && ldProduct.offers.price) {
      price = parsePrice(String(ldProduct.offers.price));
    }
    if (!price) {
      const currentPriceStr =
        $('.summary-price.price-size-lg').first().text() ||
        $('.summary-price:not(.line-through)').first().text() ||
        $('.summary-price.text-black').first().text() ||
        $('.product-price').first().text();
      price = parsePrice(currentPriceStr);
    }
    if (!price) {
      logger.debug({ url }, 'Failed to parse price');
      return null;
    }

    // Original price extraction — must use .first() to prevent concatenating accessory spans
    const originalPriceStr = $('.summary-price.line-through').first().text() || $('.old-price').first().text();
    const discountStr = $('.discount-badge, .save-price').first().text();
    
    let originalPrice = parsePrice(originalPriceStr);
    if (originalPrice !== null && originalPrice < price) {
      originalPrice = null;
    }
    const discountPercent = parseDiscountPercent(discountStr);

    // 3. Image — priority chain:
    //   1. JSON-LD image
    //   2. og:image  — server-rendered, always a clean CDN URL (most reliable)
    //   3. .product-image img[src]
    //   4. .product-image img[data-src]
    const imageUrl =
      normalizeImageUrl(ldProduct && ldProduct.image) ||
      normalizeImageUrl($('meta[property="og:image"]').attr('content')) ||
      normalizeImageUrl($('.product-image img').attr('src')) ||
      normalizeImageUrl($('.product-image img').attr('data-src')) ||
      null;

    // 4. Availability & Discontinued detection (NEVER blindly trust JSON-LD InStock)
    const pageStatus = inspectPriceOyePageStatus(html);
    const btnText = $('.btn-add-to-cart, .add-to-cart, .add-cart-btn, #order-desktop-button a, #order-desktop-button button').text().toLowerCase();
    const hasDisabledOrOosBtn =
      $('.btn-add-to-cart[disabled], .add-to-cart[disabled], .add-cart-btn[disabled], .sold-out-btn').length > 0 ||
      /\b(?:out\s*of\s*stock|sold\s*out|notify\s*me|request\s+(?:mobiles?|products?|items?|stock)|discontinued)\b/i.test(btnText);
    const inStock = pageStatus.inStock && !hasDisabledOrOosBtn && !pageStatus.isDiscontinued;
    const isDiscontinued = pageStatus.isDiscontinued;

    // 5. Identifiers
    const rawId = $('input[name="product_id"]').val() || (ldProduct && ldProduct.productID) || null;
    const urlSlug = url.split('/').filter(Boolean).pop() || null;
    const sourceIdentifier = rawId ? String(rawId) : (urlSlug || null);
    const sourceIdentifierType = rawId ? 'product_id' : 'url_slug';

    if (!sourceIdentifier) {
      logger.debug({ url }, 'Failed to parse product ID');
      return null;
    }

    // 6. Variant Specs parsing
    let ramGb = extractRamFromTitle(nameStr);
    let storageGb = extractStorageFromTitle(nameStr);

    // Check currently selected active variant chips (matches the default displayed price)
    const activeVariantText = $('.po-variant-card .product-variant a.active, .product-variant a.active')
      .map((_, el) => $(el).text().trim())
      .get()
      .join(' ');
    if (activeVariantText) {
      if (ramGb === null) ramGb = extractRamFromTitle(activeVariantText);
      if (storageGb === null) storageGb = extractStorageFromTitle(activeVariantText);
    }

    // Fallback to table specs if title and active variant extraction failed
    if (ramGb === null) {
      const tableRam = $('th:contains("RAM")').next('td').text().match(/(\d+)/);
      if (tableRam) {
        const val = parseInt(tableRam[1], 10);
        if (val >= 1 && val <= 64) ramGb = val;
      }
    }
    if (storageGb === null) {
      const tableStorage = $('th:contains("Internal Storage")').next('td').text().match(/(\d+)/);
      if (tableStorage) {
        const val = parseInt(tableStorage[1], 10);
        if (val >= 16) storageGb = val;
      }
    }

    return {
      storeSlug: this.storeSlug,
      sourceUrl: url,
      sourceIdentifier,
      sourceIdentifierType,
      name: nameStr,
      brand: brandStr,
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl,
      price,
      originalPrice,
      discountPercent,
      shippingFee: 0,
      inStock,
      isDiscontinued,
      stockCount: null,
      ramGb,
      storageGb,
      color: null
    };
  }
}
