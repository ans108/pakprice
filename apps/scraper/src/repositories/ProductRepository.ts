import { createClient } from '@supabase/supabase-js';
import { scraperConfig } from '../config/scraperConfig';
import { Product, ProductVariant, BrandWithNormalized, Category, normalizeProductName, specsCompatible, extractCanonicalModelCodes, buildCanonicalSignature } from '@pakprice/shared';

const supabase = createClient(scraperConfig.supabaseUrl, scraperConfig.supabaseServiceKey);

const brandByNormalizedCache = new Map<string, BrandWithNormalized | null>();
const brandByNameCache = new Map<string, BrandWithNormalized | null>();
const categoryBySlugCache = new Map<string, Category | null>();

export class ProductRepository {
  async getBrandByNormalizedName(normalizedName: string): Promise<BrandWithNormalized | null> {
    if (brandByNormalizedCache.has(normalizedName)) {
      return brandByNormalizedCache.get(normalizedName) ?? null;
    }
    const { data } = await supabase
      .from('brands')
      .select('*')
      .eq('normalized_name', normalizedName)
      .single();
    const res = data || null;
    brandByNormalizedCache.set(normalizedName, res);
    return res;
  }

  async getBrandByName(name: string): Promise<BrandWithNormalized | null> {
    const key = name.toLowerCase().trim();
    if (brandByNameCache.has(key)) {
      return brandByNameCache.get(key) ?? null;
    }
    const { data } = await supabase
      .from('brands')
      .select('*')
      .ilike('name', name)
      .maybeSingle();
    const res = data || null;
    brandByNameCache.set(key, res);
    return res;
  }

  async getOrCreateBrand(rawName: string): Promise<BrandWithNormalized | null> {
    const cleaned = rawName.replace(/\s+/g, ' ').trim();
    if (cleaned.length < 2 || cleaned.length > 60) return null;
    const lower = cleaned.toLowerCase();
    if (/^(?:unknown|generic|unbranded|n\/?a|na|none|other|assorted|default|no\s*brand|misc|oem)$/i.test(lower)) {
      return null;
    }

    const existingByName = await this.getBrandByName(cleaned);
    if (existingByName) return existingByName;

    const normalized = lower.replace(/[^a-z0-9]+/g, ' ').trim();
    if (!normalized) return null;
    const existingByNorm = await this.getBrandByNormalizedName(normalized);
    if (existingByNorm) {
      brandByNameCache.set(lower, existingByNorm);
      return existingByNorm;
    }

    const baseSlug = normalized.replace(/\s+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (!baseSlug) return null;

    let slug = baseSlug;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { data, error } = await supabase
        .from('brands')
        .insert({ name: cleaned, slug, normalized_name: normalized })
        .select('*')
        .single();
      if (!error && data) {
        brandByNameCache.set(lower, data);
        brandByNormalizedCache.set(normalized, data);
        return data;
      }
      if (error && (error.code === '23505' || error.message?.includes('duplicate key'))) {
        const retry = await this.getBrandByNormalizedName(normalized);
        if (retry) {
          brandByNameCache.set(lower, retry);
          return retry;
        }
        slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
        continue;
      }
      return null;
    }
    return null;
  }

  async getCategoryBySlug(slug: string): Promise<Category | null> {
    if (categoryBySlugCache.has(slug)) {
      return categoryBySlugCache.get(slug) ?? null;
    }
    const { data } = await supabase
      .from('categories')
      .select('*')
      .eq('slug', slug)
      .maybeSingle();
    const res = data || null;
    categoryBySlugCache.set(slug, res);
    return res;
  }

  async getVariantByIdentifier(storeId: string, identifierType: string, identifier: string): Promise<{ variant: ProductVariant, product: Product } | null> {
    const { data } = await supabase
      .from('store_product_identifiers')
      .select('variant_id, product_variants(*, products(*))')
      .eq('store_id', storeId)
      .eq('identifier_type', identifierType)
      .eq('identifier', identifier)
      .single();
    
    if (data && data.product_variants) {
      const variant = Array.isArray(data.product_variants) ? data.product_variants[0] : data.product_variants;
      if (variant) {
        const product = Array.isArray(variant.products) ? variant.products[0] : variant.products;
        if (product) {
          // Remove products from variant to match interface
          const { products, ...cleanVariant } = variant as any;
          return { variant: cleanVariant as ProductVariant, product: product as Product };
        }
      }
    }
    return null;
  }

  async getVariantByGtin(gtin: string): Promise<{ variant: ProductVariant, product: Product } | null> {
    const { data } = await supabase
      .from('product_variants')
      .select('*, products(*)')
      .eq('gtin', gtin)
      .single();
    
    if (data) {
      const product = Array.isArray(data.products) ? data.products[0] : data.products;
      const { products, ...cleanVariant } = data as any;
      return { variant: cleanVariant as ProductVariant, product: product as Product };
    }
    return null;
  }
  
  async findVariantBySpecs(productId: string, ramGb: number | null, storageGb: number | null, color: string | null, modelNumber: string | null): Promise<ProductVariant | null> {
    let query = supabase.from('product_variants').select('*').eq('product_id', productId);
    
    if (ramGb !== null && ramGb !== undefined) query = query.eq('ram_gb', ramGb);
    else query = query.is('ram_gb', null);
    
    if (storageGb !== null && storageGb !== undefined) query = query.eq('storage_gb', storageGb);
    else query = query.is('storage_gb', null);
    
    if (color !== null && color !== undefined) query = query.eq('color', color);
    else query = query.is('color', null);
    
    if (modelNumber !== null && modelNumber !== undefined) query = query.eq('model_number', modelNumber);
    else query = query.is('model_number', null);
    
    const { data } = await query.maybeSingle();
    return data || null;
  }

  async createProduct(product: Partial<Product>): Promise<Product | null> {
    let slug = product.slug;
    let attempt = 0;
    while (attempt < 5) {
      const { data, error } = await supabase.from('products').insert({ ...product, slug }).select().single();
      if (!error && data) return data;
      if (error && (error.code === '23505' || error.message?.includes('duplicate key') || error.message?.includes('slug'))) {
        attempt++;
        slug = `${product.slug}-${Math.random().toString(36).substring(2, 6)}`;
        continue;
      }
      console.error('Failed to create product:', error);
      return null;
    }
    return null;
  }

  async createVariant(variant: Partial<ProductVariant>): Promise<ProductVariant | null> {
    const { data, error } = await supabase.from('product_variants').insert(variant).select().single();
    if (error) {
      const isUniqueConflict =
        error.code === '23505' ||
        /duplicate key|product_variants_product_id_ram_gb_storage_gb_color_model_n_key/i.test(error.message || '');
      if (isUniqueConflict && variant.product_id) {
        const existing = await this.findVariantBySpecs(
          variant.product_id,
          variant.ram_gb ?? null,
          variant.storage_gb ?? null,
          variant.color ?? null,
          variant.model_number ?? null
        );
        if (existing) {
          console.warn(
            `Variant already exists (23505) for product ${variant.product_id}; reusing variant ${existing.id}`
          );
          return existing;
        }
      }
      console.error('Failed to create variant:', error);
      return null;
    }
    return data;
  }

  async upsertIdentifier(variantId: string, storeId: string, identifier: string, identifierType: string): Promise<void> {
    await supabase.from('store_product_identifiers').upsert({
      variant_id: variantId,
      store_id: storeId,
      identifier,
      identifier_type: identifierType
    }, { onConflict: 'variant_id,store_id,identifier_type' });
  }

  async fuzzySearchProduct(normalizedName: string, brandId: string | null): Promise<Product | null> {
    // Exact match first
    let query = supabase.from('products').select('*').eq('normalized_name', normalizedName);
    if (brandId) query = query.or(`brand_id.eq.${brandId},brand_id.is.null`);
    
    const { data: exactMatch } = await query;
    if (exactMatch && exactMatch.length === 1) return exactMatch[0];
    
    // Fallback: search products by title words and match via normalizeProductName (handles historical DB rows)
    const words = normalizedName.split(' ').slice(0, 3).join('%');
    let ilikeQuery = supabase.from('products').select('*').ilike('name', `%${words}%`);
    if (brandId) ilikeQuery = ilikeQuery.or(`brand_id.eq.${brandId},brand_id.is.null`);
    const { data: candidates } = await ilikeQuery;
    if (candidates) {
      const matches = candidates.filter(c => normalizeProductName(c.name) === normalizedName);
      if (matches.length === 1) return matches[0];
    }

    return null; 
  }

  /**
   * Get variants by model number (across all products).
   * Brand + model identifies product family, NOT automatically exact variant.
   */
  async getVariantsByModelNumber(modelNumber: string): Promise<{ variant: ProductVariant, product: Product }[]> {
    const { data } = await supabase
      .from('product_variants')
      .select('*, products(*)')
      .eq('model_number', modelNumber);
    
    if (!data) return [];
    return data.map((d: any) => {
      const product = Array.isArray(d.products) ? d.products[0] : d.products;
      const { products, ...cleanVariant } = d;
      return { variant: cleanVariant as ProductVariant, product: product as Product };
    }).filter((r: any) => r.product);
  }

  /**
   * Find variant by specs with NULL = unknown semantics.
   *
   * NULL on the scraped side means "unknown" (source didn't report it),
   * NOT "different variant". Only explicit conflicting values reject.
   */
  async findVariantBySpecsNullSafe(
    productId: string,
    ramGb: number | null,
    storageGb: number | null,
    color: string | null,
    modelNumber: string | null
  ): Promise<ProductVariant | null> {
    // Get all variants for this product and filter in application code
    // because SQL can't express "NULL = wildcard" vs "NULL = NULL" easily
    const { data } = await supabase
      .from('product_variants')
      .select('*')
      .eq('product_id', productId);
    
    if (!data || data.length === 0) return null;

    // Pass 1: Strict match on all 4 (ram, storage, color, model)
    for (const v of data) {
      const ramOk = specsCompatible(ramGb, v.ram_gb);
      const storageOk = specsCompatible(storageGb, v.storage_gb);
      const colorOk = specsCompatible(color, v.color);
      const modelOk = specsCompatible(modelNumber, v.model_number);
      if (ramOk && storageOk && colorOk && modelOk) return v;
    }

    // Pass 2: Strict match on ram & storage + model (color relaxed if differing/unknown)
    for (const v of data) {
      const ramOk = specsCompatible(ramGb, v.ram_gb);
      const storageOk = specsCompatible(storageGb, v.storage_gb);
      const modelOk = specsCompatible(modelNumber, v.model_number);
      if (ramOk && storageOk && modelOk) return v;
    }

    // Pass 3: Fall back to matching ramOk && storageOk (since ram_gb and storage_gb define
    // the pricing tier in Pakistan, whereas color and store-specific model_number/SKU vary across retailers)
    for (const v of data) {
      const ramOk = specsCompatible(ramGb, v.ram_gb);
      const storageOk = specsCompatible(storageGb, v.storage_gb);
      if (ramOk && storageOk) return v;
    }

    return null;
  }

  /**
   * Get all variants for a product.
   */
  async getAllVariants(productId: string): Promise<ProductVariant[]> {
    const { data } = await supabase
      .from('product_variants')
      .select('*')
      .eq('product_id', productId);
    return data || [];
  }

  /**
   * Get a product by ID.
   */
  async getProductById(productId: string): Promise<Product | null> {
    const { data } = await supabase
      .from('products')
      .select('*')
      .eq('id', productId)
      .single();
    return data || null;
  }

  /**
   * O(1) exact lookup by (store_id, product_url) via indexed prices table (Increment 8C).
   */
  async getVariantByStoreUrl(
    storeId: string,
    productUrl: string
  ): Promise<{ product: Product; variant: ProductVariant } | null> {
    if (!storeId || !productUrl) return null;
    const stripped = productUrl.replace(/\/+$/, '');
    const candidateUrls = stripped === productUrl ? [stripped, `${stripped}/`] : [productUrl, stripped];

    const { data: priceRow } = await supabase
      .from('prices')
      .select('variant_id')
      .eq('store_id', storeId)
      .in('product_url', candidateUrls)
      .limit(1)
      .maybeSingle();

    if (!priceRow?.variant_id) return null;

    const variant = await this.getVariantById(priceRow.variant_id);
    if (!variant) return null;

    const product = await this.getProductById(variant.product_id);
    if (!product) return null;

    return { product, variant };
  }

  /**
   * Get a variant by ID.
   */
  async getVariantById(variantId: string): Promise<ProductVariant | null> {
    const { data } = await supabase
      .from('product_variants')
      .select('*')
      .eq('id', variantId)
      .single();
    return data || null;
  }

  /**
   * Get a representative live price (lowest in-stock, else lowest listed) for a variant.
   * Used by ProductMatcher's Layer 1 price-outlier circuit breaker (>45% spread).
   */
  async getRepresentativePriceForVariant(variantId: string): Promise<number | null> {
    const { data } = await supabase
      .from('prices')
      .select('price, in_stock')
      .eq('variant_id', variantId)
      .gt('price', 0)
      .order('in_stock', { ascending: false })
      .order('price', { ascending: true })
      .limit(1)
      .maybeSingle();
    return data && Number(data.price) > 0 ? Number(data.price) : null;
  }

  /**
   * Search products by name similarity using trigram & B-tree indexes.
   * Avoids PostgREST .or() overwriting by keeping token OR filters separate from brand_id filters.
   */
  async searchProductsByNameSimilarity(
    normalizedName: string,
    brandId: string | null,
    limit: number = 20
  ): Promise<Product[]> {
    const sanitizeToken = (t: string) => t.replace(/[,()*%]/g, '').trim();
    const rawTokens = normalizedName.split(' ').map(sanitizeToken).filter(Boolean);
    const modelCodes = extractCanonicalModelCodes(normalizedName);
    const sigTokens = buildCanonicalSignature(normalizedName).coreTokens;
    const first3Words = rawTokens.slice(0, 3).join('%');
    const firstWord = rawTokens[0] || '';
    const modelTokens = Array.from(new Set([...modelCodes, ...sigTokens.slice(0, 4), ...rawTokens.filter((t) => /\d/.test(t))]));

    const buildBaseQuery = () => {
      let q = supabase.from('products').select('*');
      if (modelTokens.length > 0 && firstWord) {
        const orClauses = [`normalized_name.ilike.%${first3Words}%`];
        for (const mt of modelTokens.slice(0, 6)) {
          orClauses.push(`normalized_name.ilike.%${firstWord}%${mt}%`);
          if (modelCodes.includes(mt)) {
            orClauses.push(`normalized_name.ilike.%${mt}%`);
          }
        }
        q = q.or(orClauses.join(','));
      } else if (first3Words) {
        q = q.ilike('normalized_name', `%${first3Words}%`);
      }
      return q;
    };

    if (brandId) {
      const { data: branded } = await buildBaseQuery().eq('brand_id', brandId).limit(limit);
      const rows = branded || [];
      if (rows.length >= limit) return rows;

      const { data: unbranded } = await buildBaseQuery()
        .is('brand_id', null)
        .limit(limit - rows.length);
      return [...rows, ...(unbranded || [])];
    }

    const { data } = await buildBaseQuery().limit(limit);
    return data || [];
  }

  /**
   * 5D: Update product image_url only when the current value is NULL.
   *
   * The `.is('image_url', null)` filter makes this unconditionally safe:
   * a valid existing URL can never be overwritten by this method.
   */
  async updateProductImageIfMissing(productId: string, imageUrl: string): Promise<void> {
    await supabase
      .from('products')
      .update({ image_url: imageUrl })
      .eq('id', productId)
      .is('image_url', null);
  }

  /**
   * 5D: Update variant image_url only when the current value is NULL.
   *
   * The `.is('image_url', null)` filter makes this unconditionally safe:
   * a valid existing URL can never be overwritten by this method.
   */
  async updateVariantImageIfMissing(variantId: string, imageUrl: string): Promise<void> {
    await supabase
      .from('product_variants')
      .update({ image_url: imageUrl })
      .eq('id', variantId)
      .is('image_url', null);
  }
}

