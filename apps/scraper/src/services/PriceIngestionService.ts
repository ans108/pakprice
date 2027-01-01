import { ScrapedProductSchemaType, IngestionResult } from '../types/scraperTypes';
import { ProductMatcher } from './ProductMatcher';
import { ProductRepository } from '../repositories/ProductRepository';
import { PriceRepository } from '../repositories/PriceRepository';
import { validatePrice, PriceValidationInput } from '../validation/PriceValidator';
import { scraperConfig } from '../config/scraperConfig';
import { logger } from '../scrapers/base/BaseScraper';
import { alertNotificationDispatcher } from './AlertNotificationDispatcher';
import { 
  normalizeProductName, 
  generateProductSlug, 
  buildVariantName, 
  buildNormalizedVariantName,
  normalizeModelNumber,
  cleanCanonicalTitle,
  classifySpecificCategory,
  extractBaseModelKey,
  canOffersMatch,
  buildCanonicalVariantKey,
  hasNoiseOnlyInAcousticContext,
  parseTvIdentity,
} from '@pakprice/shared';

export interface IngestionOptions {
  allowCreate?: boolean;
  categorySlugHint?: string | null;
}

function sanitizePlainDescription(raw: string | null | undefined, maxLen = 500): string | null {
  if (!raw) return null;
  const plain = String(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return null;
  return plain.slice(0, maxLen);
}

function inferCanonicalCategorySlug(
  scraped: ScrapedProductSchemaType,
  hint?: string | null
): string {
  const nameLower = scraped.name.toLowerCase();
  const urlLower = (scraped.sourceUrl || '').toLowerCase();

  const isPhoneAccessory = /\b(?:case|cover|back\s*cover|pouch|bumper|protector|tempered\s*glass|screen\s*guard|lens\s*guard|skin|holder|mount|stand|tripod|gimbal|charger|adapter|cable|data\s*cable|charging\s*cord|power\s*bank|stylus|sleeve|bag|strap|band|skin)\b/i.test(
    nameLower
  );

  // Explicit high-confidence appliance/audio/watch/accessory patterns first
  if (/\b(?:wireless\s*earbud|earbud|airpod|headphone|headset|neckband|handsfree|earphone|tws|soundbar|speaker|subwoofer)\b/i.test(nameLower) ||
      urlLower.includes('/wireless-earbuds') ||
      urlLower.includes('/earbuds') ||
      urlLower.includes('/headphones') ||
      urlLower.includes('/bluetooth-speakers')) {
    return 'headphones-audio';
  }
  if (/\b(?:smart\s*watch|smartwatch|watch\s+ultra|galaxy\s+watch|apple\s+watch|watch\s+series|fitness\s+band)\b/i.test(nameLower) &&
      !/\b(?:strap|band\s+for|case\s+for|charger\s+for|screen\s+guard)\b/i.test(nameLower)) {
    return 'smart-watches';
  }
  if (urlLower.includes('/smart-watches') && !isPhoneAccessory) return 'smart-watches';

  if (/\b(?:perfume|eau\s*de\s*(?:parfum|toilette|cologne)|edp|edt|fragrance|body\s*mist|attar|cologne|deodorant)\b/i.test(nameLower)) {
    return 'fragrances-perfumes';
  }
  if (/\b(?:gaming\s+laptop|rog\s+strix|legion\s+pro|predator\s+helios|omen\s+\d+|nitro\s+\d+|tuf\s+gaming|katana\s+\d+|victus)\b/i.test(nameLower)) {
    return 'gaming-laptops';
  }
  if (/\b(?:macbook|laptop|notebook|thinkpad|ideapad|chromebook|elitebook|probook|latitude|zenbook|vivobook|spectre|envy|pavilion)\b/i.test(nameLower) ||
      (urlLower.includes('/laptops') && !/\b(?:bag|backpack|sleeve|stand|cooler|pad|charger|battery)\b/i.test(nameLower))) {
    return 'laptops';
  }
  if (/\b(?:ipad|tablet|galaxy\s+tab|redmi\s+pad|mi\s+pad|matepad|lenovo\s+tab|fire\s+hd)\b/i.test(nameLower) && !isPhoneAccessory) {
    return 'tablets';
  }
  if (urlLower.includes('/tablets') && !isPhoneAccessory) return 'tablets';

  if (!isPhoneAccessory && (
    urlLower.includes('/smart-phones') ||
    /priceoye\.pk\/mobiles(?:\/|$)/i.test(urlLower) ||
    /shophive\.com\/mobile-phones(?:\/|$)/i.test(urlLower) ||
    /\b(?:iphone|smartphone|mobile\s*phone|galaxy\s*[aszmfe]\d|redmi\s*(?:note\s*)?\d+|redmi\s*[ac]\d+|poco\s*[xmfc]\d+|infinix\s*(?:hot|note|smart|zero|gt)|tecno\s*(?:spark|camon|pova|pop|phantom)|vivo\s*[yvtx]\d+|oppo\s*[arkf]\d+|realme\s*(?:c\d+|note|gt|\d+)|honor\s*(?:x\d+|\d+\s*(?:pro|lite|5g))|oneplus\s*(?:nord|\d+)|google\s*pixel\s*\d+|itel\s*[asp]\d+|nokia\s*\d+|dcode\s+\w+|hmd\s+\d+)\b/i.test(nameLower)
  )) {
    return 'mobiles';
  }

  if (/\b(?:refrigerator|fridge|deep\s*freezer|freezer)\b/i.test(nameLower)) return 'refrigerators';
  if (/\b(?:washing\s*machine|washer|dryer|spin\s*dryer)\b/i.test(nameLower)) return 'washing-machines';
  if (/\b(?:air\s*conditioner|inverter\s*ac|split\s*ac|ton\s+inverter|\b\d(?:\.\d)?\s*ton\b.*ac)\b/i.test(nameLower)) return 'air-conditioners';
  if (/\b(?:microwave|baking\s*oven|air\s*fryer|toaster|sandwich\s*maker|otg\s*oven)\b/i.test(nameLower)) return 'microwave-ovens';
  if (/\b(?:steam\s*iron|dry\s*iron|garment\s*steamer|iron)\b/i.test(nameLower) && !/\bsupplement|tablet|capsule|iron\s+table\b/i.test(nameLower)) return 'iron-steamers';
  if (/\b(?:vacuum\s*cleaner|robot\s*vacuum|vacuum)\b/i.test(nameLower)) return 'vacuum-cleaners';
  if (/\b(?:water\s*dispenser|dispenser)\b/i.test(nameLower) && !/\bsoap|sanitizer|tape|water\s*bottle\b/i.test(nameLower)) return 'water-dispensers';
  if (/\b(?:geyser|water\s*heater|room\s*heater|fan\s*heater|air\s*cooler|exhaust\s*fan|ceiling\s*fan|pedestal\s*fan|kitchen\s*hood|hob|burner|stove|dishwasher)\b/i.test(nameLower)) return 'home-appliances';
  if (/\b(?:blender|juicer|kettle|chopper|grinder|food\s*processor|hand\s*mixer|egg\s*beater|coffee\s*maker|rice\s*cooker)\b/i.test(nameLower)) return 'kitchen';
  if (/\b(?:smart\s*tv|led\s*tv|qled|oled|uhd\s*tv|google\s*tv|android\s*tv|television|\b\d{2}\s*(?:inch|inches|")\s*(?:4k|hd|uhd|qled|led|smart)?\s*tv)\b/i.test(nameLower)) return 'tvs';
  if (/\b(?:monitor|display\s+panel)\b/i.test(nameLower) && !/\bbaby\s*monitor|blood\s*pressure\s*monitor|glucose\s*monitor\b/i.test(nameLower)) return 'monitors';
  if (/\b(?:graphics\s*card|rtx\s*\d+|gtx\s*\d+|rx\s*\d{4}|gpu)\b/i.test(nameLower)) return 'graphics-cards';
  if (/\b(?:playstation|ps5|ps4|xbox|nintendo\s*switch|gaming\s*console)\b/i.test(nameLower)) return 'gaming-consoles';
  if (/\b(?:gaming\s*chair)\b/i.test(nameLower)) return 'gaming-chairs';
  if (/\b(?:gaming\s*(?:keyboard|mouse|headset|pad|controller)|mechanical\s*(?:gaming\s*)?keyboard|dualshock|dualsense)\b/i.test(nameLower)) return 'gaming-accessories';
  if (/\b(?:router|wifi|wi-fi|modem|switch|ethernet|access\s*point|mesh|extender|repeater)\b/i.test(nameLower)) return 'networking';
  if (/\b(?:printer|scanner|toner|inkjet|laserjet)\b/i.test(nameLower)) return 'printers';
  if (/\b(?:dslr|mirrorless|camera|webcam|dash\s*cam|action\s*cam)\b/i.test(nameLower) && !/\bprotector|lens\s*guard\b/i.test(nameLower)) return 'cameras';
  if (/\b(?:power\s*bank|charger|cable|adapter|keyboard|mouse|hub|dock|usb|ssd|hdd|flash\s*drive|memory\s*card|case|cover|protector|stylus|tripod|gimbal|cooler\s*pad|microphone)\b/i.test(nameLower) ||
      urlLower.includes('/power-banks') || urlLower.includes('/mobile-chargers') || urlLower.includes('/mobile-cables')) {
    return 'computer-accessories';
  }
  if (/\b(?:serum|moisturizer|cleanser|face\s*wash|shampoo|conditioner|sunscreen|spf|lotion|cream|maskara|mascara|lipstick|foundation|concealer|toner|hair\s*(?:oil|color|colour|serum)|soap|shower\s*gel|body\s*wash|scrub|talcum|trimmer|shaver|hair\s*dryer|straightener)\b/i.test(nameLower)) {
    return 'beauty-personal-care';
  }
  if (/\b(?:capsule|tablet|vitamin|supplement|sachet|syrup|collagen|omega|multivitamin|probiotic|protein|medicine|toothpaste|toothbrush|pads|diaper)\b/i.test(nameLower)) {
    return 'health-pharmacy';
  }
  if (/\b(?:tea|coffee|oil|ghee|flour|rice|pasta|noodle|sauce|ketchup|honey|jam|biscuit|cookie|chocolate|chips|spice|masala|cereal|oats|milk|cheese|butter|juice|sugar|salt)\b/i.test(nameLower)) {
    return 'groceries-pantry';
  }
  const classified = classifySpecificCategory(scraped.name, scraped.sourceUrl, hint ?? 'electronics', { force: true });
  if (classified) {
    return classified;
  }
  if (hint && /^[a-z0-9-]+$/.test(hint)) {
    return hint;
  }
  return 'electronics';
}

export class PriceIngestionService {
  private matcher = new ProductMatcher();
  private productRepo = new ProductRepository();
  private priceRepo = new PriceRepository();

  async ingest(
    scraped: ScrapedProductSchemaType,
    storeId: string,
    dryRun: boolean,
    options?: IngestionOptions
  ): Promise<IngestionResult> {
    try {
      const allowCreate = options?.allowCreate ?? true;

      // ── Step 0: Never ingest discontinued products ──
      if (scraped.isDiscontinued) {
        logger.info(
          { product: scraped.name, storeSlug: scraped.storeSlug, url: scraped.sourceUrl },
          'Rejecting discontinued product before matching/ingestion'
        );
        return { action: 'rejected', reason: 'Discontinued product' };
      }

      // ── Step 1: Basic price safety check (fast reject before matching) ──
      if (!scraped.price || !Number.isFinite(scraped.price) || scraped.price <= 0) {
        logger.warn({ product: scraped.name, price: scraped.price }, 'Rejecting invalid scraped price');
        return { action: 'rejected', reason: 'Invalid price' };
      }

      // ── Step 2: Match using structured MatchResult (5B — LOCKED) ──
      const matchResult = await this.matcher.match(scraped, storeId);
      
      let matchedProduct = matchResult.product;
      let matchedVariant = matchResult.variant;
      let isNewProduct = false;
      let isNewVariant = false;

      if (matchResult.status === 'ambiguous') {
        logger.warn(
          { 
            name: scraped.name, 
            candidateCount: matchResult.candidates.length, 
            reason: matchResult.reason,
          },
          'Ambiguous match — rejecting ingestion to prevent data corruption'
        );
        return { 
          action: 'ambiguous_rejected', 
          reason: matchResult.reason,
          matchMethod: matchResult.method || undefined,
        };
      }

      if (matchResult.status === 'no_match') {
        if (!allowCreate) {
          logger.info({ name: scraped.name, storeId }, 'Ingestion rejecting no_match: allowCreate is false (refresh mode)');
          return {
            action: 'rejected',
            reason: 'Product creation disabled (refresh mode)',
            matchMethod: matchResult.method || undefined,
          };
        }

        if (dryRun) {
          logger.info({ name: scraped.name }, '[DRY RUN] Would create new product/variant');
          return { action: 'dry_run_new' };
        }

        // Clean marketing spam & compute canonical parent model key for unified grouping
        const categorySlug = inferCanonicalCategorySlug(scraped, options?.categorySlugHint);
        const cleanedTitle = cleanCanonicalTitle(scraped.name, categorySlug);
        const normalizedName = normalizeProductName(cleanedTitle || scraped.name);

        // Increment 15: Leading-token-first brand resolution with Collision Guardlist protection.
        // Prevents generic words mid-title (e.g. "Noise" inside "Active Noise Cancelling") from hijacking QCY/Sony/etc.
        let brand: any = null;
        const titleWords = cleanedTitle
          .replace(/^[\s"'“”([{\-–—•|]+/, '')
          .replace(/[,:;()[\]{}|•–—/]+/g, ' ')
          .split(/\s+/)
          .filter(Boolean);
        // Check leading bigram then leading unigram (token 0) BEFORE structured brand
        for (const candidateLead of [
          titleWords.length >= 2 ? `${titleWords[0]} ${titleWords[1]}` : '',
          titleWords[0] || '',
        ].filter(Boolean)) {
          if (/^noise$/i.test(candidateLead) && titleWords.length >= 2 && /^cancell?(?:ing|ation)$/i.test(titleWords[1])) {
            continue;
          }
          const foundLead = await this.productRepo.getBrandByName(candidateLead);
          if (foundLead) {
            brand = foundLead;
            break;
          }
        }
        // Only fall back to retailer structured brand when title did NOT start with a different known brand
        if (!brand && scraped.brand) {
          const skipAcousticNoise =
            /^noise$/i.test(scraped.brand.trim()) &&
            hasNoiseOnlyInAcousticContext(cleanedTitle) &&
            /\bnoise\b/i.test(cleanedTitle);
          if (!skipAcousticNoise) {
            brand = await this.productRepo.getBrandByName(scraped.brand);
            if (!brand && typeof (this.productRepo as any).getOrCreateBrand === 'function') {
              brand = await (this.productRepo as any).getOrCreateBrand(scraped.brand);
            }
          }
        }

        const baseModel = extractBaseModelKey(cleanedTitle, brand?.name || scraped.brand, categorySlug);
        const tvId =
          categorySlug === 'tvs'
            ? parseTvIdentity(scraped.name, brand?.name || scraped.brand, scraped.sourceUrl)
            : null;
        const useTvParentGrouping = Boolean(
          tvId &&
          !tvId.isAccessory &&
          tvId.seriesCode &&
          tvId.screenSizeInches !== null &&
          tvId.parentTitle
        );

        const effectiveRamGb = scraped.ramGb ?? baseModel.extractedRamGb ?? null;
        const effectiveStorageGb = scraped.storageGb ?? baseModel.extractedStorageGb ?? null;
        const effectiveColor = scraped.color ?? baseModel.extractedColor ?? null;

        const category =
          (await this.productRepo.getCategoryBySlug(categorySlug)) ||
          (await this.productRepo.getCategoryBySlug('electronics'));
        
        // Check if canonical parent product family already exists (exact name or base parent display name)
        // For TVs with valid (brand, seriesCode, screenSizeInches), parent product = (brand, seriesCode)
        // and child product_variant strictly isolates screenSizeInches (32" != 40" != 43").
        let product: any = null;
        if (useTvParentGrouping && tvId?.parentTitle) {
          const tvParentNorm = normalizeProductName(tvId.parentTitle);
          const candidate = await this.productRepo.fuzzySearchProduct(tvParentNorm, brand ? brand.id : null);
          if (candidate) {
            const candTv = parseTvIdentity(candidate.name, brand?.name || scraped.brand);
            if (candTv.parentGroupKey && candTv.parentGroupKey === tvId.parentGroupKey) {
              product = candidate;
            }
          }
        } else {
          product = await this.productRepo.fuzzySearchProduct(normalizedName, brand ? brand.id : null);
          if (
            product &&
            !canOffersMatch(
              { title: scraped.name, url: scraped.sourceUrl, categorySlug, ramGb: effectiveRamGb, storageGb: effectiveStorageGb },
              { title: product.name, categorySlug },
              { skipPriceOutlier: true }
            ).allowed
          ) {
            product = null;
          }
          if (!product && baseModel.baseKey && baseModel.parentDisplayName) {
            const parentNorm = normalizeProductName(baseModel.parentDisplayName);
            if (parentNorm && parentNorm !== normalizedName) {
              const candidate = await this.productRepo.fuzzySearchProduct(parentNorm, brand ? brand.id : null);
              if (
                candidate &&
                canOffersMatch(
                  { title: scraped.name, url: scraped.sourceUrl, categorySlug, ramGb: effectiveRamGb, storageGb: effectiveStorageGb },
                  { title: candidate.name, categorySlug },
                  { skipPriceOutlier: true }
                ).allowed
              ) {
                product = candidate;
              }
            }
          }
        }
        
        if (!product) {
          const canonicalName =
            useTvParentGrouping && tvId?.parentTitle
              ? tvId.parentTitle
              : baseModel.baseKey && baseModel.parentDisplayName
                ? baseModel.parentDisplayName
                : cleanedTitle;
          const canonicalNorm = normalizeProductName(canonicalName);
          // Create product (plain-text description capped at 500 chars to protect Supabase Free Tier storage)
          product = await this.productRepo.createProduct({
            name: canonicalName,
            slug: generateProductSlug(brand ? brand.name : '', canonicalName),
            brand_id: brand ? brand.id : null,
            category_id: category ? category.id : null,
            description: sanitizePlainDescription(scraped.description, 500),
            image_url: scraped.imageUrl || null,
            normalized_name: canonicalNorm,
          } as any);
          
          if (!product) throw new Error('Failed to create product');
          logger.info({ productId: product.id }, 'Created new product');
          isNewProduct = true;
        }

        // Layer 2: Resolve incoming variant via deterministic canonicalVariantKey BEFORE creating a row
        // (prevents duplicate "256GB" pills or duplicate '43"' TV pills across retailers).
        const rawVariantName =
          useTvParentGrouping && tvId
            ? tvId.variantLabel
            : baseModel.variantLabel || buildVariantName(effectiveRamGb, effectiveStorageGb, effectiveColor);
        const variantName =
          baseModel.applianceSubCode && baseModel.variantLabel && !useTvParentGrouping
            ? baseModel.variantLabel
            : rawVariantName;
        const incomingCanonVar = buildCanonicalVariantKey(
          {
            name: variantName,
            ram_gb: useTvParentGrouping ? null : effectiveRamGb,
            storage_gb: useTvParentGrouping ? null : effectiveStorageGb,
            color: useTvParentGrouping ? null : effectiveColor,
            model_number: useTvParentGrouping ? tvId?.canonicalModelCode ?? null : scraped.modelNumber ?? null,
            pta_status: useTvParentGrouping ? null : baseModel.extractedPtaStatus,
          },
          categorySlug
        );
        const normalizedVariantName = useTvParentGrouping && tvId?.screenSizeInches
          ? `${tvId.screenSizeInches}-inch`
          : buildNormalizedVariantName(effectiveRamGb, effectiveStorageGb, effectiveColor);

        let variant: any = null;
        if (!isNewProduct && typeof (this.productRepo as any).getAllVariants === 'function') {
          const existingVars = await this.productRepo.getAllVariants(product.id);
          variant =
            existingVars.find(
              (ev) => buildCanonicalVariantKey(ev, categorySlug).key === incomingCanonVar.key
            ) || null;
        }

        if (!variant) {
          variant = await this.productRepo.createVariant({
            product_id: product.id,
            name: incomingCanonVar.displayLabel || variantName,
            ram_gb: useTvParentGrouping ? null : effectiveRamGb,
            storage_gb: useTvParentGrouping ? null : effectiveStorageGb,
            color: useTvParentGrouping ? null : effectiveColor,
            model_number: useTvParentGrouping
              ? tvId?.canonicalModelCode ?? null
              : scraped.modelNumber
                ? normalizeModelNumber(scraped.modelNumber)
                : null,
            image_url: scraped.imageUrl || null,
            sku: scraped.sku || null,
            gtin: scraped.gtin || null,
            normalized_name: normalizedVariantName,
            source_identifier: scraped.sourceIdentifier
          });
          if (!variant) throw new Error('Failed to create variant');
          logger.info({ variantId: variant.id, key: incomingCanonVar.key }, 'Created new variant');
          isNewVariant = true;
        } else {
          logger.info({ variantId: variant.id, key: incomingCanonVar.key }, 'Reused existing canonical variant');
        }
        
        matchedProduct = product;
        matchedVariant = variant;
      }

      // At this point we have a matched product and variant
      if (!matchedProduct || !matchedVariant) {
        throw new Error('Unexpected state: matched status but null product/variant');
      }

      // ── Step 2b: Missing → Valid image update (5D) ──
      // If the matched product/variant has no image yet and the scrape produced
      // a valid imageUrl, fill it in. The repo methods use a server-side IS NULL
      // filter — a valid existing URL can never be overwritten.
      if (scraped.imageUrl && !dryRun) {
        if (!matchedProduct.image_url) {
          await this.productRepo.updateProductImageIfMissing(matchedProduct.id, scraped.imageUrl);
          logger.info({ productId: matchedProduct.id, imageUrl: scraped.imageUrl }, '5D: filled missing product image_url');
        }
        if (!matchedVariant.image_url) {
          await this.productRepo.updateVariantImageIfMissing(matchedVariant.id, scraped.imageUrl);
          logger.info({ variantId: matchedVariant.id, imageUrl: scraped.imageUrl }, '5D: filled missing variant image_url');
        }
      }

      // ── Step 3: Fetch current price for outlier detection ──
      // Scoped by (variant_id, store_id)
      const currentPriceRow = await this.priceRepo.getCurrentPrice(matchedVariant.id, storeId);
      const previousPrice = currentPriceRow ? currentPriceRow.price : null;
      const previousOriginalPrice = currentPriceRow ? currentPriceRow.original_price : null;

      // ── Step 4: PriceValidator — correct or reject ──
      const validationInput: PriceValidationInput = {
        price: scraped.price,
        originalPrice: scraped.originalPrice || null,
        discountPercent: scraped.discountPercent || null,
        shippingFee: scraped.shippingFee ?? null,
        inStock: scraped.inStock,
        stockCount: scraped.stockCount || null,
        previousPrice,
        previousOriginalPrice,
      };

      const validation = validatePrice(validationInput);

      // Log validation warnings
      if (validation.warnings.length > 0) {
        logger.warn({
          variantId: matchedVariant.id,
          storeId,
          product: scraped.name,
          warnings: validation.warnings,
          action: validation.action,
        }, `Price validation: ${validation.warnings.length} warning(s)`);
      }

      // ── Step 5: IF rejected → return immediately ──
      // NO DB writes, NO history, NO alerts, NO last_scraped_at update
      if (validation.action === 'rejected') {
        logger.warn({
          variantId: matchedVariant.id,
          storeId,
          product: scraped.name,
          observedPrice: scraped.price,
          previousPrice,
          rejectReason: validation.rejectReason,
          configuredThresholds: {
            dropPct: scraperConfig.priceDropThresholdPct,
            increasePct: scraperConfig.priceIncreaseThresholdPct,
          },
        }, `Price rejected: ${validation.rejectReason}`);

        return {
          action: 'outlier_rejected',
          reason: validation.rejectReason || 'Price validation rejected',
          variantId: matchedVariant.id,
          productId: matchedProduct.id,
          matchMethod: matchResult.method || undefined,
        };
      }

      // ── Step 6: History dedup decision (read-only query) ──
      const latestHistory = await this.priceRepo.getLatestHistoryEntry(matchedVariant.id, storeId);

      const shouldInsertHistory = this.shouldInsertHistory(
        latestHistory,
        validation.price
      );
      const historyDeduplicated = !shouldInsertHistory.insert;
      const historySnapshot = shouldInsertHistory.isPeriodicSnapshot;

      if (dryRun) {
        logger.info({ 
          variantId: matchedVariant.id, 
          matchMethod: matchResult.method,
          validationAction: validation.action,
          warnings: validation.warnings,
          historyDeduplicated,
          historySnapshot,
          wouldInsertHistory: shouldInsertHistory.insert,
        }, '[DRY RUN] Would update price and identifier (0 DB writes)');
        return { 
          action: 'dry_run_matched', 
          variantId: matchedVariant.id, 
          productId: matchedProduct.id,
          matchMethod: matchResult.method || undefined,
          historyDeduplicated,
          historySnapshot,
        };
      }

      // ── Step 7: Upsert Identifier ──
      await this.productRepo.upsertIdentifier(matchedVariant.id, storeId, scraped.sourceIdentifier, scraped.sourceIdentifierType);

      // ── Step 8: Upsert Current Price with validated values ──
      // last_scraped_at is set to now() ONLY because validation passed
      await this.priceRepo.upsertCurrentPrice({
        variant_id: matchedVariant.id,
        store_id: storeId,
        price: validation.price,
        original_price: validation.originalPrice,
        discount_percent: validation.discountPercent,
        shipping_fee: validation.shippingFee ?? 0,
        min_order_free_shipping: null,
        coupon_discount: 0,
        bank_discount: 0,
        in_stock: scraped.inStock,
        stock_count: validation.stockCount,
        product_url: scraped.sourceUrl,
        last_scraped_at: new Date().toISOString(),
      });

      // ── Step 9: Insert History if required ──
      if (shouldInsertHistory.insert) {
        await this.priceRepo.insertPriceHistory(
          matchedVariant.id,
          storeId,
          validation.price,
          validation.originalPrice,
          validation.shippingFee ?? 0,
          scraped.inStock
        );
      }

      // ── Step 9: Alert evaluation — ONLY after validation passed + persistence succeeded ──
      if (scraped.inStock && validation.price > 0) {
        const claimedAlerts = await this.priceRepo.claimMatchingAlerts(matchedVariant.id, validation.price);
        if (claimedAlerts.length > 0) {
          logger.info(
            { variantId: matchedVariant.id, alertCount: claimedAlerts.length, currentPrice: validation.price },
            '🎯 Claimed matching price alerts atomically'
          );

          await alertNotificationDispatcher.dispatchAlerts(
            claimedAlerts,
            validation.price,
            scraped.name,
            scraped.sourceUrl
          );
        }
      }

      // ── Step 10: Telemetry ──
      logger.info({ 
        variantId: matchedVariant.id, 
        storeId, 
        matchMethod: matchResult.method,
        confidence: matchResult.confidence,
        validationAction: validation.action,
        historyDeduplicated,
        historySnapshot,
      }, 'Ingested price successfully');

      // Determine the base action
      let baseAction: IngestionResult['action'];
      if (validation.action === 'corrected') {
        baseAction = 'validation_corrected';
      } else if (isNewProduct) {
        baseAction = 'inserted_product';
      } else if (isNewVariant) {
        baseAction = 'inserted_variant';
      } else {
        baseAction = 'updated_price';
      }

      return { 
        action: baseAction, 
        productId: matchedProduct.id, 
        variantId: matchedVariant.id, 
        matchMethod: matchResult.method || undefined,
        historyDeduplicated,
        historySnapshot,
      };
    } catch (error: any) {
      logger.error({ error: error.message, scraped }, 'Failed to ingest price');
      throw error;
    }
  }

  /**
   * Change-only price history policy (Increment 8C):
   *
   * Insert a price_history row ONLY when:
   * - No prior price_history row exists for (variant_id, store_id), OR
   * - The newly verified price differs from the most recent recorded price.
   */
  private shouldInsertHistory(
    latestHistory: {
      price: number;
      original_price: number | null;
      shipping_fee: number;
      in_stock: boolean;
      scraped_at: string;
    } | null,
    newPrice: number
  ): { insert: boolean; isPeriodicSnapshot: boolean } {
    if (!latestHistory) {
      return { insert: true, isPeriodicSnapshot: false };
    }

    const priceChanged = Math.abs(Number(latestHistory.price) - newPrice) > 0.01;
    return { insert: priceChanged, isPeriodicSnapshot: false };
  }
}
