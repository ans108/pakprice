import { ScrapedProductSchemaType } from '../types/scraperTypes';
import { ProductRepository } from '../repositories/ProductRepository';
import { 
  normalizeProductName, 
  normalizeModelNumber, 
  normalizeGtin,
  calculateStringSimilarity,
  isConflictingProductFamily,
  hasPackSizeConflict,
  specsCompatible,
  extractSpecificModelCodes,
} from '@pakprice/shared';
import { Product, ProductVariant, MatchResult, MatchCandidate, MatchMethod } from '@pakprice/shared';
import { logger } from '../scrapers/base/BaseScraper';

export class ProductMatcher {
  private productRepo = new ProductRepository();

  /**
   * Matches a scraped product to an existing variant/product in the database.
   *
   * Returns a structured MatchResult with status, method, confidence,
   * matched product/variant, candidates, and reason.
   *
   * Matching priority (strict, first match wins):
   *   1. GTIN exact match (with mod-10 checksum validation)
   *   2. Store Identifier (store_id, identifier_type, identifier)
   *   3. Brand + Model Number → product family, then variant specs
   *   4. Exact product name + variant specs (NULL = unknown, not different)
   *   5. Strong specs match (heuristic, ≥ 0.90 confidence, not proof)
   *   6. Fuzzy candidate evaluation (ambiguous → reject auto-merge)
   */
  async match(scraped: ScrapedProductSchemaType, storeId: string): Promise<MatchResult> {
    
    // ── Tier 1: GTIN exact match ─────────────────────────────────────
    if (scraped.gtin) {
      const validatedGtin = normalizeGtin(scraped.gtin);
      if (validatedGtin) {
        const match = await this.productRepo.getVariantByGtin(validatedGtin);
        if (match) {
          logger.info({ variantId: match.variant.id, strategy: 'GTIN', gtin: validatedGtin }, 'Product matched');
          return {
            status: 'matched',
            method: 'gtin',
            confidence: 1.0,
            product: match.product,
            variant: match.variant,
            candidates: [],
            reason: `GTIN exact match: ${validatedGtin}`,
          };
        }
      } else {
        logger.warn({ gtin: scraped.gtin, product: scraped.name }, 'GTIN failed checksum validation, skipping GTIN tier');
      }
    }

    // ── Tier 2: Store Identifier ──────────────────────────────────────
    const rawSourceId = scraped.sourceIdentifier ? String(scraped.sourceIdentifier).trim() : '';
    const isValidIdentifier =
      rawSourceId.length >= 2 && !/^(?:n\/?a|na|none|null|undefined|-+|_+)$/i.test(rawSourceId);
    if (isValidIdentifier) {
      const match = await this.productRepo.getVariantByIdentifier(storeId, scraped.sourceIdentifierType, rawSourceId);
      if (match) {
        logger.info({ variantId: match.variant.id, strategy: 'StoreIdentifier' }, 'Product matched');
        return {
          status: 'matched',
          method: 'store_identifier',
          confidence: 1.0,
          product: match.product,
          variant: match.variant,
          candidates: [],
          reason: `Store identifier match: ${scraped.sourceIdentifierType}=${scraped.sourceIdentifier}`,
        };
      }
    }

    // ── Tier 2B: O(1) Store + Product URL Exact Lookup (Increment 8C) ──
    const repoWithUrl = this.productRepo as {
      getVariantByStoreUrl?: (sId: string, url: string) => Promise<{ product: Product; variant: ProductVariant } | null>;
    };
    if (scraped.sourceUrl && typeof repoWithUrl.getVariantByStoreUrl === 'function') {
      const urlMatch = await repoWithUrl.getVariantByStoreUrl(storeId, scraped.sourceUrl);
      if (urlMatch) {
        logger.info({ variantId: urlMatch.variant.id, strategy: 'StoreUrl' }, 'Product matched by exact store URL');
        return {
          status: 'matched',
          method: 'store_url',
          confidence: 1.0,
          product: urlMatch.product,
          variant: urlMatch.variant,
          candidates: [],
          reason: `Store URL match: ${scraped.sourceUrl}`,
        };
      }
    }

    const normalizedName = normalizeProductName(scraped.name);

    // ── Tier 3: Brand + Model Number → product family (NOT variant) ──
    // Brand + model identifies the product family. Variant identity
    // requires further spec matching within that family.
    if (scraped.modelNumber) {
      const normalizedModel = normalizeModelNumber(scraped.modelNumber);
      const variants = await this.productRepo.getVariantsByModelNumber(normalizedModel);
      
      if (variants.length > 0) {
        // We have product family candidates via model number.
        // Now find the variant with compatible specs within this family.
        const familyVariants = variants.map(v => v.variant);
        for (const { variant, product } of variants) {
          if (hasPackSizeConflict(normalizedName, product.normalized_name || product.name)) {
            continue;
          }
          if (this.variantSpecsCompatible(scraped, variant, familyVariants)) {
            logger.info({ variantId: variant.id, strategy: 'BrandModel+Specs', model: normalizedModel }, 'Product matched');
            return {
              status: 'matched',
              method: 'brand_model',
              confidence: 0.95,
              product,
              variant,
              candidates: [],
              reason: `Brand+model family match (${normalizedModel}), variant specs compatible`,
            };
          }
        }
        
        // Model matched but no variant has compatible specs — this is likely
        // a new variant within the known product family
        logger.info({ model: normalizedModel, variantCount: variants.length }, 'Model matched but no compatible variant found');
      }
    }

    // ── Tier 4: Exact product name + variant specs ────────────────────
    const brand = scraped.brand ? await this.productRepo.getBrandByNormalizedName(normalizeProductName(scraped.brand)) : null;
    const brandId = brand ? brand.id : null;

    const rawMatchedProduct = await this.productRepo.fuzzySearchProduct(normalizedName, brandId);
    const matchedProduct =
      rawMatchedProduct && !hasPackSizeConflict(normalizedName, rawMatchedProduct.normalized_name || rawMatchedProduct.name)
        ? rawMatchedProduct
        : null;
    
    if (matchedProduct) {
      // Find variant with compatible specs (NULL = unknown, not different)
      const compatibleVariant = await this.productRepo.findVariantBySpecsNullSafe(
        matchedProduct.id,
        scraped.ramGb || null,
        scraped.storageGb || null,
        scraped.color || null,
        scraped.modelNumber ? normalizeModelNumber(scraped.modelNumber) : null
      );
      
      if (compatibleVariant) {
        logger.info({ variantId: compatibleVariant.id, strategy: 'ExactSpecs' }, 'Product matched');
        return {
          status: 'matched',
          method: 'exact_specs',
          confidence: 0.90,
          product: matchedProduct,
          variant: compatibleVariant,
          candidates: [],
          reason: `Exact product name match + compatible variant specs`,
        };
      }
    }

    // ── Tier 5: Strong specs match (heuristic, ≥ 0.90, not proof) ─────
    if (matchedProduct) {
      const allVariants = await this.productRepo.getAllVariants(matchedProduct.id);
      const strongCandidates: MatchCandidate[] = [];

      for (const v of allVariants) {
        if (this.variantSpecsCompatible(scraped, v, allVariants)) {
          const similarity = calculateStringSimilarity(normalizedName, matchedProduct.normalized_name || matchedProduct.name);
          if (similarity >= 0.90) {
            strongCandidates.push({
              productId: matchedProduct.id,
              variantId: v.id,
              productName: matchedProduct.name,
              variantName: v.name,
              confidence: similarity,
              method: 'strong_specs',
            });
          }
        }
      }

      if (strongCandidates.length === 1) {
        const c = strongCandidates[0];
        const variant = allVariants.find(v => v.id === c.variantId)!;
        logger.info({ variantId: variant.id, strategy: 'StrongSpecs', confidence: c.confidence }, 'Product matched');
        return {
          status: 'matched',
          method: 'strong_specs',
          confidence: c.confidence,
          product: matchedProduct,
          variant,
          candidates: strongCandidates,
          reason: `Strong specs match (confidence: ${c.confidence.toFixed(3)})`,
        };
      }

      if (strongCandidates.length > 1) {
        logger.warn({ productName: scraped.name, candidateCount: strongCandidates.length }, 'Multiple strong candidates — ambiguous');
        return {
          status: 'ambiguous',
          method: 'strong_specs',
          confidence: 0,
          product: null,
          variant: null,
          candidates: strongCandidates,
          reason: `${strongCandidates.length} strong candidates with close scores — ambiguous, rejecting auto-merge`,
        };
      }
    }

    // ── Tier 5B: Deterministic Brand + Exact Model-Code Match (Increment 9A) ──
    const modelCodeMatch = await this.findExactModelCodeMatch(scraped, normalizedName, brand);
    if (modelCodeMatch) {
      return modelCodeMatch;
    }

    // ── Tier 6: Fuzzy candidate evaluation ────────────────────────────
    // Search all products for name similarity. This is a last resort.
    // Ambiguous or conflicting candidates are strictly rejected.
    const fuzzyCandidates = await this.findFuzzyCandidates(scraped, normalizedName, brandId);

    if (fuzzyCandidates.length === 1) {
      const c = fuzzyCandidates[0];
      // Safety check: product family conflict detection
      const candidateProduct = await this.productRepo.getProductById(c.productId);
      if (candidateProduct && !isConflictingProductFamily(normalizedName, candidateProduct.normalized_name || candidateProduct.name)) {
        const variant = await this.productRepo.getVariantById(c.variantId);
        if (variant) {
          const productVariants = await this.productRepo.getAllVariants(c.productId);
          if (this.variantSpecsCompatible(scraped, variant, productVariants)) {
            logger.info({ variantId: c.variantId, strategy: 'Fuzzy', confidence: c.confidence }, 'Product matched via fuzzy');
            return {
              status: 'matched',
              method: 'fuzzy',
              confidence: c.confidence,
              product: candidateProduct,
              variant,
              candidates: fuzzyCandidates,
              reason: `Fuzzy match (confidence: ${c.confidence.toFixed(3)}, no family conflict)`,
            };
          }
        }
      }
    }

    if (fuzzyCandidates.length > 1) {
      // Check if top two candidates are too close in score
      const sorted = [...fuzzyCandidates].sort((a, b) => b.confidence - a.confidence);
      const delta = sorted[0].confidence - sorted[1].confidence;
      if (delta < 0.05) {
        logger.warn({ productName: scraped.name, candidateCount: sorted.length, topDelta: delta }, 'Fuzzy candidates too close — ambiguous');
        return {
          status: 'ambiguous',
          method: 'fuzzy',
          confidence: 0,
          product: null,
          variant: null,
          candidates: fuzzyCandidates,
          reason: `${fuzzyCandidates.length} fuzzy candidates with delta ${delta.toFixed(3)} < 0.05 — ambiguous`,
        };
      }
    }

    // ── No match ──────────────────────────────────────────────────────
    return {
      status: 'no_match',
      method: null,
      confidence: 0,
      product: null,
      variant: null,
      candidates: fuzzyCandidates,
      reason: 'No matching product/variant found',
    };
  }

  /**
   * Check if scraped specs are compatible with an existing variant.
   * NULL on scraped side = unknown = compatible (correction #2).
   * Only explicit conflicting values constitute a mismatch.
   *
   * In Increment 6X:
   * 1. Strict RAM and Storage matching is preserved.
   * 2. Color difference alone does NOT reject a match if the product only has 1 variant
   *    or if only 1 variant exists for that RAM+storage tier.
   * 3. If multiple variants exist for the same RAM+storage, exact color match is prioritized.
   */
  private variantSpecsCompatible(
    scraped: ScrapedProductSchemaType,
    variant: ProductVariant,
    allProductVariants?: ProductVariant[]
  ): boolean {
    const ramOk = specsCompatible(scraped.ramGb || null, variant.ram_gb);
    const storageOk = specsCompatible(scraped.storageGb || null, variant.storage_gb);
    if (!ramOk || !storageOk) return false;

    // Strict color match
    if (specsCompatible(scraped.color || null, variant.color)) {
      return true;
    }

    // If only 1 variant exists (or no siblings passed), allow color relaxation
    if (!allProductVariants || allProductVariants.length <= 1) {
      return true;
    }

    // Check variants sharing the same RAM + Storage tier
    const sameTierVariants = allProductVariants.filter(
      v => specsCompatible(v.ram_gb, variant.ram_gb) && specsCompatible(v.storage_gb, variant.storage_gb)
    );
    if (sameTierVariants.length <= 1) {
      return true;
    }

    // If another sibling variant has an exact match for the scraped color, prefer that one
    const exactColorMatchExists = sameTierVariants.some(
      v => specsCompatible(scraped.color || null, v.color)
    );
    return !exactColorMatchExists;
  }

  /**
   * Search for fuzzy product name candidates, filtered by brand if available.
   */
  private async findFuzzyCandidates(
    scraped: ScrapedProductSchemaType,
    normalizedName: string,
    brandId: string | null,
  ): Promise<MatchCandidate[]> {
    const candidates: MatchCandidate[] = [];
    const products = await this.productRepo.searchProductsByNameSimilarity(normalizedName, brandId, 20);

    const filteredProducts = products.filter((p) => {
      const candidateNormName = normalizeProductName(p.normalized_name || p.name);
      const similarity = calculateStringSimilarity(normalizedName, candidateNormName);
      if (similarity < 0.75) return false;
      if (isConflictingProductFamily(normalizedName, candidateNormName)) return false;
      return true;
    });

    const variantsByProduct = await Promise.all(
      filteredProducts.map((p) => this.productRepo.getAllVariants(p.id))
    );

    for (let i = 0; i < filteredProducts.length; i++) {
      const p = filteredProducts[i];
      const candidateNormName = normalizeProductName(p.normalized_name || p.name);
      const similarity = calculateStringSimilarity(normalizedName, candidateNormName);
      const variants = variantsByProduct[i];
      for (const v of variants) {
        if (this.variantSpecsCompatible(scraped, v, variants)) {
          candidates.push({
            productId: p.id,
            variantId: v.id,
            productName: p.name,
            variantName: v.name,
            confidence: similarity,
            method: 'fuzzy',
          });
        }
      }
    }

    return candidates;
  }

  /**
   * Tier 5B (Increment 9A): Deterministic Brand + Exact Model-Code matching.
   * Links identical products whose retail titles include different descriptive filler
   * (e.g. "TCL 43S51K 43″ FHD QLED TV" vs "TCL 43 Inches Smart QLED TV 43S51K")
   * ONLY when brand matches, a non-generic >=4-char alphanumeric model code matches
   * identically, and family/RAM/storage/screen-size/pack-size/accessory have 0 conflicts.
   */
  private async findExactModelCodeMatch(
    scraped: ScrapedProductSchemaType,
    normalizedName: string,
    knownBrand: { id: string; name: string } | null
  ): Promise<MatchResult | null> {
    const scrapedCodes = extractSpecificModelCodes(scraped.name);
    if (scrapedCodes.length === 0) return null;

    let resolvedBrand = knownBrand;
    if (!resolvedBrand) {
      const words = normalizedName.split(/\s+/).filter(Boolean);
      for (const candidateWord of [words[0], words.slice(0, 2).join(' ')].filter(Boolean)) {
        const b = await this.productRepo.getBrandByNormalizedName(candidateWord);
        if (b) {
          resolvedBrand = b;
          break;
        }
      }
    }
    if (!resolvedBrand) return null;

    const brandTokens = normalizeProductName(resolvedBrand.name).split(/\s+/).filter((w) => w.length >= 2);
    const brandBoundaryRegex = brandTokens.length > 0
      ? new RegExp(`\\b${brandTokens[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
      : null;

    const products = await this.productRepo.searchProductsByNameSimilarity(normalizedName, resolvedBrand.id, 30);
    const codeSet = new Set(scrapedCodes);

    const eligibleProducts = products.filter((p) => {
      const sameBrandId = p.brand_id === resolvedBrand!.id;
      const inferredUnbranded = p.brand_id === null && Boolean(brandBoundaryRegex && brandBoundaryRegex.test(p.name));
      if (!sameBrandId && !inferredUnbranded) return false;

      const candCodes = extractSpecificModelCodes(p.name);
      if (candCodes.length === 0) return false;
      const exactOverlap = candCodes.filter((c) => codeSet.has(c));
      if (exactOverlap.length === 0) return false;

      const candNorm = normalizeProductName(p.normalized_name || p.name);
      if (isConflictingProductFamily(normalizedName, candNorm)) return false;

      return true;
    });

    if (eligibleProducts.length === 0) return null;

    const variantsList = await Promise.all(eligibleProducts.map((p) => this.productRepo.getAllVariants(p.id)));
    const scoredMatches: Array<{
      product: Product;
      variant: ProductVariant;
      brandExact: number;
      similarity: number;
      matchedCodes: string[];
    }> = [];

    for (let i = 0; i < eligibleProducts.length; i++) {
      const p = eligibleProducts[i];
      const allVars = variantsList[i];
      const compatVars = allVars.filter((v) => this.variantSpecsCompatible(scraped, v, allVars));
      if (compatVars.length === 0) continue;

      // Guard: if multiple compatible variants disagree on RAM/storage while scraped omitted specs, don't guess
      if (compatVars.length > 1 && scraped.ramGb == null && scraped.storageGb == null) {
        const distinctTiers = new Set(compatVars.map((v) => `${v.ram_gb ?? 'null'}:${v.storage_gb ?? 'null'}`));
        if (distinctTiers.size > 1) continue;
      }

      const chosenVariant = compatVars[0];
      const candNorm = normalizeProductName(p.normalized_name || p.name);
      const sim = calculateStringSimilarity(normalizedName, candNorm);
      const overlap = extractSpecificModelCodes(p.name).filter((c) => codeSet.has(c));

      scoredMatches.push({
        product: p,
        variant: chosenVariant,
        brandExact: p.brand_id === resolvedBrand.id ? 1 : 0,
        similarity: sim,
        matchedCodes: overlap,
      });
    }

    if (scoredMatches.length === 0) return null;

    scoredMatches.sort((a, b) => b.brandExact - a.brandExact || b.similarity - a.similarity);
    const best = scoredMatches[0];
    logger.info(
      { variantId: best.variant.id, strategy: 'BrandModelCode', codes: best.matchedCodes, sim: best.similarity },
      'Product matched via deterministic brand + model code'
    );

    return {
      status: 'matched',
      method: 'brand_model_code',
      confidence: 0.94,
      product: best.product,
      variant: best.variant,
      candidates: scoredMatches.map((m) => ({
        productId: m.product.id,
        variantId: m.variant.id,
        productName: m.product.name,
        variantName: m.variant.name,
        confidence: 0.94,
        method: 'brand_model_code',
      })),
      reason: `Brand + exact model code match (${best.matchedCodes.join(', ')})`,
    };
  }
}
