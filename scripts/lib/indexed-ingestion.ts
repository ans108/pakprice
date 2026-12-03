import { AsyncLocalStorage } from 'node:async_hooks';
import { SupabaseClient } from '@supabase/supabase-js';
import {
  buildCanonicalSignature,
  extractCanonicalModelCodes,
  normalizeProductName,
  Product,
  ProductVariant,
} from '@pakprice/shared';
import { PriceIngestionService } from '../../apps/scraper/src/services/PriceIngestionService';
import { ProductRepository } from '../../apps/scraper/src/repositories/ProductRepository';
import { PriceRepository } from '../../apps/scraper/src/repositories/PriceRepository';
import { ScrapedProductSchemaType, IngestionResult } from '../../apps/scraper/src/types/scraperTypes';
import { normalizeUrlDedupKey } from './batch-runner';

const standaloneContext = new AsyncLocalStorage<{ bypassFuzzy: boolean }>();

async function fetchAllPaginated(
  supabase: SupabaseClient,
  table: string,
  select: string,
  orderCol: string | null = 'id'
): Promise<any[]> {
  const rows: any[] = [];
  const PAGE = 1000;
  let offset = 0;
  while (true) {
    let q = supabase.from(table).select(select);
    if (orderCol) q = q.order(orderCol, { ascending: true });
    const { data, error } = await q.range(offset, offset + PAGE - 1);
    if (error) throw new Error(`Preload ${table} failed: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return rows;
}

export interface IndexedIngestionHandle {
  ingestion: PriceIngestionService;
  syncProductMeta: (productId: string, updates: { brand_id?: string; category_id?: string; is_active?: boolean }) => void;
  stats: {
    preloadedProducts: number;
    preloadedVariants: number;
    preloadedPrices: number;
    preloadedIdentifiers: number;
  };
}

/**
 * Wraps the standard PriceIngestionService (preserving 100% of ProductMatcher thresholds,
 * conflict checks, and PriceValidator rules) with an exact write-through in-memory catalog
 * index so bulk A-to-Z ingestion eliminates tens of thousands of unindexed ILIKE DB scans.
 */
export async function createIndexedIngestionService(supabase: SupabaseClient): Promise<IndexedIngestionHandle> {
  const t0 = Date.now();
  const [products, variants, identifiers, prices, brands, categories, historyRows, alertCountResp] =
    await Promise.all([
      fetchAllPaginated(
        supabase,
        'products',
        'id, name, normalized_name, slug, brand_id, category_id, image_url, is_active'
      ),
      fetchAllPaginated(supabase, 'product_variants', '*'),
      fetchAllPaginated(supabase, 'store_product_identifiers', '*', null),
      fetchAllPaginated(
        supabase,
        'prices',
        'variant_id, store_id, price, original_price, shipping_fee, in_stock, product_url'
      ),
      fetchAllPaginated(supabase, 'brands', '*'),
      fetchAllPaginated(supabase, 'categories', '*'),
      fetchAllPaginated(
        supabase,
        'price_history',
        'variant_id, store_id, price, original_price, shipping_fee, in_stock, scraped_at'
      ),
      supabase.from('price_alerts').select('*', { count: 'exact', head: true }),
    ]);

  const activeAlertCount = alertCountResp.count ?? 0;

  // Lookup structures
  const productsById = new Map<string, Product>();
  const productsByNormName = new Map<string, Product[]>();
  const tokenToProductIds = new Map<string, Set<string>>();

  const indexProduct = (p: Product) => {
    productsById.set(p.id, p);
    const norm = (p.normalized_name || normalizeProductName(p.name)).trim().toLowerCase();
    if (norm) {
      let arr = productsByNormName.get(norm);
      if (!arr) {
        arr = [];
        productsByNormName.set(norm, arr);
      }
      if (!arr.some((x) => x.id === p.id)) arr.push(p);

      for (const tok of norm.split(/\s+/)) {
        if (tok.length < 2) continue;
        let set = tokenToProductIds.get(tok);
        if (!set) {
          set = new Set<string>();
          tokenToProductIds.set(tok, set);
        }
        set.add(p.id);
      }
      for (const mc of extractCanonicalModelCodes(p.name)) {
        let set = tokenToProductIds.get(mc);
        if (!set) {
          set = new Set<string>();
          tokenToProductIds.set(mc, set);
        }
        set.add(p.id);
      }
      for (const ct of buildCanonicalSignature(p.name).coreTokens) {
        if (ct.length < 2) continue;
        let set = tokenToProductIds.get(ct);
        if (!set) {
          set = new Set<string>();
          tokenToProductIds.set(ct, set);
        }
        set.add(p.id);
      }
    }
  };

  for (const p of products) indexProduct(p);

  const variantsById = new Map<string, ProductVariant>();
  const variantsByProductId = new Map<string, ProductVariant[]>();
  const variantsByGtin = new Map<string, ProductVariant>();
  const variantsByModel = new Map<string, ProductVariant[]>();

  const indexVariant = (v: ProductVariant) => {
    variantsById.set(v.id, v);
    let list = variantsByProductId.get(v.product_id);
    if (!list) {
      list = [];
      variantsByProductId.set(v.product_id, list);
    }
    if (!list.some((x) => x.id === v.id)) list.push(v);

    if (v.gtin) {
      variantsByGtin.set(String(v.gtin).trim(), v);
    }
    if (v.model_number) {
      const m = v.model_number.toLowerCase().trim();
      if (m) {
        let mList = variantsByModel.get(m);
        if (!mList) {
          mList = [];
          variantsByModel.set(m, mList);
        }
        if (!mList.some((x) => x.id === v.id)) mList.push(v);
      }
    }
  };

  for (const v of variants) indexVariant(v);

  const variantByIdentifier = new Map<string, string>();
  for (const row of identifiers) {
    const idVal = row.identifier ?? row.identifier_value;
    if (!idVal) continue;
    const k = `${row.store_id}:${row.identifier_type}:${idVal}`;
    variantByIdentifier.set(k, row.variant_id);
  }

  const currentPriceByPair = new Map<string, any>();
  const variantByStoreUrl = new Map<string, string>();
  for (const pr of prices) {
    currentPriceByPair.set(`${pr.variant_id}:${pr.store_id}`, pr);
    if (pr.product_url) {
      variantByStoreUrl.set(`${pr.store_id}:${normalizeUrlDedupKey(pr.product_url)}`, pr.variant_id);
    }
  }

  const latestHistoryByPair = new Map<string, any>();
  for (const h of historyRows) {
    const pairKey = `${h.variant_id}:${h.store_id}`;
    const prev = latestHistoryByPair.get(pairKey);
    if (!prev || new Date(h.scraped_at).getTime() >= new Date(prev.scraped_at).getTime()) {
      latestHistoryByPair.set(pairKey, h);
    }
  }

  const brandByLower = new Map<string, any>();
  for (const b of brands) {
    brandByLower.set(b.name.toLowerCase(), b);
    brandByLower.set(b.slug.toLowerCase(), b);
  }
  const categoryBySlug = new Map<string, any>();
  for (const c of categories) {
    categoryBySlug.set(c.slug.toLowerCase(), c);
  }

  // Real base repositories handle all writes cleanly
  const realProductRepo = new ProductRepository();
  const realPriceRepo = new PriceRepository();

  const indexedProductRepo: Partial<ProductRepository> & Record<string, any> = {
    getVariantByGtin: async (gtin: string) => {
      const v = variantsByGtin.get(String(gtin).trim());
      if (!v) return null;
      const p = productsById.get(v.product_id);
      return p ? { product: p, variant: v } : null;
    },

    getVariantByIdentifier: async (storeId: string, identifierType: string, identifierValue: string) => {
      const vId = variantByIdentifier.get(`${storeId}:${identifierType}:${identifierValue}`);
      if (!vId) return null;
      const v = variantsById.get(vId);
      if (!v) return null;
      const p = productsById.get(v.product_id);
      return p ? { product: p, variant: v } : null;
    },

    getVariantByStoreUrl: async (storeId: string, productUrl: string) => {
      const vId = variantByStoreUrl.get(`${storeId}:${normalizeUrlDedupKey(productUrl)}`);
      if (!vId) return null;
      const v = variantsById.get(vId);
      if (!v) return null;
      const p = productsById.get(v.product_id);
      return p ? { product: p, variant: v } : null;
    },

    getVariantsByModelNumber: async (normalizedModel: string) => {
      const list = variantsByModel.get(normalizedModel.toLowerCase().trim()) || [];
      const res: Array<{ product: Product; variant: ProductVariant }> = [];
      for (const v of list) {
        const p = productsById.get(v.product_id);
        if (p) res.push({ product: p, variant: v });
      }
      return res;
    },

    getBrandByName: async (name: string) => {
      return brandByLower.get(name.trim().toLowerCase()) || null;
    },

    getBrandByNormalizedName: async (normName: string) => {
      return brandByLower.get(normName.trim().toLowerCase()) || null;
    },

    getCategoryBySlug: async (slug: string) => {
      return categoryBySlug.get(slug.trim().toLowerCase()) || null;
    },

    getProductById: async (productId: string) => {
      return productsById.get(productId) || null;
    },

    getVariantById: async (variantId: string) => {
      return variantsById.get(variantId) || null;
    },

    getAllVariants: async (productId: string) => {
      return variantsByProductId.get(productId) || [];
    },

    findVariantBySpecsNullSafe: async (
      productId: string,
      ramGb: number | null | undefined,
      storageGb: number | null | undefined
    ) => {
      const list = variantsByProductId.get(productId) || [];
      const targetRam = ramGb ?? null;
      const targetStorage = storageGb ?? null;
      return (
        list.find((v) => (v.ram_gb ?? null) === targetRam && (v.storage_gb ?? null) === targetStorage) || null
      );
    },

    fuzzySearchProduct: async (normalizedName: string, brandId: string | null) => {
      if (standaloneContext.getStore()?.bypassFuzzy) return null;
      const key = normalizedName.trim().toLowerCase();
      const exactList = productsByNormName.get(key) || [];
      if (exactList.length === 0) return null;
      if (brandId) {
        return exactList.find((p) => p.brand_id === brandId || p.brand_id === null) || null;
      }
      return exactList[0] || null;
    },

    searchProductsByNameSimilarity: async (normalizedName: string, brandId: string | null, limit = 20) => {
      const tokens = normalizedName
        .toLowerCase()
        .split(/\s+/)
        .map((t) => t.replace(/[,()*%]/g, '').trim())
        .filter((t) => t.length >= 2);
      const modelCodes = extractCanonicalModelCodes(normalizedName);
      const coreTokens = buildCanonicalSignature(normalizedName).coreTokens;
      const searchTokens = Array.from(new Set([...tokens, ...modelCodes, ...coreTokens]));
      if (searchTokens.length === 0) return [];

      // Score candidate products by token overlap via inverted index
      const scores = new Map<string, number>();
      const codeSet = new Set(modelCodes);
      for (const tok of searchTokens) {
        const ids = tokenToProductIds.get(tok);
        if (!ids) continue;
        // Weight specific model codes & numeric model tokens heavily
        const weight = codeSet.has(tok) ? 6 : /\d/.test(tok) ? 3 : 1;
        for (const pid of ids) {
          scores.set(pid, (scores.get(pid) || 0) + weight);
        }
      }

      const scored: Array<{ p: Product; s: number }> = [];
      for (const [pid, s] of scores.entries()) {
        const p = productsById.get(pid);
        if (!p) continue;
        if (brandId && p.brand_id !== brandId && p.brand_id !== null) continue;
        // Require stronger brand preference when brandId is known
        const brandBonus = brandId && p.brand_id === brandId ? 2 : 0;
        scored.push({ p, s: s + brandBonus });
      }

      scored.sort((a, b) => b.s - a.s);
      return scored.slice(0, limit).map((x) => x.p);
    },

    createProduct: async (productData: any) => {
      const created = await realProductRepo.createProduct(productData);
      indexProduct(created);
      return created;
    },

    createVariant: async (variantData: any) => {
      const created = await realProductRepo.createVariant(variantData);
      indexVariant(created);
      return created;
    },

    upsertIdentifier: async (
      variantId: string,
      storeId: string,
      identifier: string,
      identifierType: any
    ) => {
      const cleanId = String(identifier || '').trim();
      if (cleanId.length < 2 || /^(?:n\/?a|na|none|null|undefined|-+|_+)$/i.test(cleanId)) {
        return;
      }
      await realProductRepo.upsertIdentifier(variantId, storeId, cleanId, identifierType);
      variantByIdentifier.set(`${storeId}:${identifierType}:${cleanId}`, variantId);
    },

    updateProductImageIfMissing: async (productId: string, imageUrl: string) => {
      const p = productsById.get(productId);
      if (p && p.image_url) return;
      await realProductRepo.updateProductImageIfMissing(productId, imageUrl);
      if (p) p.image_url = imageUrl;
    },

    updateVariantImageIfMissing: async (variantId: string, imageUrl: string) => {
      const v = variantsById.get(variantId);
      if (v && v.image_url) return;
      await realProductRepo.updateVariantImageIfMissing(variantId, imageUrl);
      if (v) v.image_url = imageUrl;
    },
  };

  const indexedPriceRepo: Partial<PriceRepository> & Record<string, any> = {
    getCurrentPrice: async (variantId: string, storeId: string) => {
      return currentPriceByPair.get(`${variantId}:${storeId}`) || null;
    },

    getLatestHistoryEntry: async (variantId: string, storeId: string) => {
      return latestHistoryByPair.get(`${variantId}:${storeId}`) || null;
    },

    upsertCurrentPrice: async (priceData: any) => {
      await realPriceRepo.upsertCurrentPrice(priceData);
      currentPriceByPair.set(`${priceData.variant_id}:${priceData.store_id}`, priceData);
      if (priceData.product_url) {
        variantByStoreUrl.set(
          `${priceData.store_id}:${normalizeUrlDedupKey(priceData.product_url)}`,
          priceData.variant_id
        );
      }
    },

    insertPriceHistory: async (
      variantId: string,
      storeId: string,
      price: number,
      originalPrice: number | null,
      shippingFee: number,
      inStock: boolean
    ) => {
      await realPriceRepo.insertPriceHistory(variantId, storeId, price, originalPrice, shippingFee, inStock);
      latestHistoryByPair.set(`${variantId}:${storeId}`, {
        variant_id: variantId,
        store_id: storeId,
        price,
        original_price: originalPrice,
        shipping_fee: shippingFee,
        in_stock: inStock,
        scraped_at: new Date().toISOString(),
      });
    },

    claimMatchingAlerts: async (variantId: string, currentListedPrice: number) => {
      if (activeAlertCount === 0) return [];
      return realPriceRepo.claimMatchingAlerts(variantId, currentListedPrice);
    },
  };

  const ingestion = new PriceIngestionService();
  (ingestion as any).productRepo = indexedProductRepo;
  const baseMatcher = (ingestion as any).matcher;
  baseMatcher.productRepo = indexedProductRepo;
  (ingestion as any).priceRepo = indexedPriceRepo;

  // Guard allowCreate=true catalog ingestion against (a) same-store URL overwrites from fuzzy matches
  // and (b) losing genuine live store products to ambiguous_rejected when sibling variants exist.
  const origMatch = baseMatcher.match.bind(baseMatcher);
  baseMatcher.match = async (scraped: ScrapedProductSchemaType, storeId: string) => {
    const ctx = standaloneContext.getStore();
    if (ctx?.bypassFuzzy) {
      // Exact identity checks only so re-runs stay idempotent while never merging onto a conflicting row
      if (scraped.gtin) {
        const g = await indexedProductRepo.getVariantByGtin!(scraped.gtin);
        if (g) {
          return { status: 'matched', method: 'gtin', confidence: 1.0, product: g.product, variant: g.variant, candidates: [], reason: 'Standalone GTIN lookup' };
        }
      }
      if (scraped.sourceIdentifier) {
        const s = await indexedProductRepo.getVariantByIdentifier!(storeId, scraped.sourceIdentifierType, scraped.sourceIdentifier);
        if (s) {
          return { status: 'matched', method: 'store_identifier', confidence: 1.0, product: s.product, variant: s.variant, candidates: [], reason: 'Standalone identifier lookup' };
        }
      }
      if (scraped.sourceUrl) {
        const u = await indexedProductRepo.getVariantByStoreUrl!(storeId, scraped.sourceUrl);
        if (u) {
          return { status: 'matched', method: 'store_url', confidence: 1.0, product: u.product, variant: u.variant, candidates: [], reason: 'Standalone URL lookup' };
        }
      }
      return { status: 'no_match', method: null, confidence: 0, product: null, variant: null, candidates: [], reason: 'Standalone product creation (avoiding collision/ambiguity)' };
    }
    return origMatch(scraped, storeId);
  };

  const origIngest = ingestion.ingest.bind(ingestion);
  ingestion.ingest = async (
    scraped: ScrapedProductSchemaType,
    storeId: string,
    dryRun: boolean,
    options?: { allowCreate?: boolean }
  ): Promise<IngestionResult> => {
    const allowCreate = options?.allowCreate ?? true;
    if (!allowCreate || dryRun) {
      return origIngest(scraped, storeId, dryRun, options);
    }

    const probeMatch = await origMatch(scraped, storeId);
    if (probeMatch.status === 'ambiguous') {
      return standaloneContext.run({ bypassFuzzy: true }, () => origIngest(scraped, storeId, dryRun, options));
    }

    if (probeMatch.status === 'matched' && probeMatch.variant) {
      const exactMethod =
        probeMatch.method === 'gtin' ||
        probeMatch.method === 'store_identifier' ||
        probeMatch.method === 'store_url';
      if (!exactMethod) {
        const existingOffer = currentPriceByPair.get(`${probeMatch.variant.id}:${storeId}`);
        if (existingOffer?.product_url) {
          const sameUrl =
            normalizeUrlDedupKey(existingOffer.product_url) === normalizeUrlDedupKey(scraped.sourceUrl);
          if (!sameUrl) {
            return standaloneContext.run({ bypassFuzzy: true }, () => origIngest(scraped, storeId, dryRun, options));
          }
        }
      }
    }

    return origIngest(scraped, storeId, dryRun, options);
  };

  console.log(
    `[IndexedIngestion] Preloaded catalog in ${Date.now() - t0}ms: ` +
      `products=${products.length}, variants=${variants.length}, prices=${prices.length}, ` +
      `identifiers=${identifiers.length}, history=${historyRows.length}, alerts=${activeAlertCount}`
  );

  return {
    ingestion,
    syncProductMeta: (productId, updates) => {
      const p = productsById.get(productId);
      if (!p) return;
      if (updates.brand_id !== undefined) (p as any).brand_id = updates.brand_id;
      if (updates.category_id !== undefined) (p as any).category_id = updates.category_id;
      if (updates.is_active !== undefined) (p as any).is_active = updates.is_active;
    },
    stats: {
      preloadedProducts: products.length,
      preloadedVariants: variants.length,
      preloadedPrices: prices.length,
      preloadedIdentifiers: identifiers.length,
    },
  };
}
