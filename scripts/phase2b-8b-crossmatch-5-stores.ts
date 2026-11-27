/**
 * Increment 8B — Phase 2B: Cross-Store Matching, Live Discovery Overlap & Metadata Enrichment
 *
 * Actions:
 *   1. Enrich any active products missing `brand_id` or stuck with generic/null `category_id`
 *      using canonical `brands` and `categories` taxonomy.
 *   2. Targeted live cross-store matching pass (`allowCreate = false`, strict ProductMatcher):
 *      For popular single-store products in tech/audio/wearables/appliances, query
 *      Telemart Suggest JSON, Naheed Typesense API, Al-Fatah Search, and Shophive Magento Search
 *      to discover genuine cross-store offers with HTTP 200 verification.
 *   3. Invariant reconciliation:
 *      - Ensure every product & variant referenced in `prices` has `is_active = true`
 *      - Deactivate (`is_active = false`) any active product/variant with 0 remaining `prices`
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';
import { PriceIngestionService } from '../apps/scraper/src/services/PriceIngestionService';
import { TelemartScraper } from '../apps/scraper/src/scrapers/stores/TelemartScraper';
import { NaheedScraper } from '../apps/scraper/src/scrapers/stores/NaheedScraper';
import { AlFatahScraper } from '../apps/scraper/src/scrapers/stores/AlFatahScraper';
import { ShophiveScraper } from '../apps/scraper/src/scrapers/stores/ShophiveScraper';
import { normalizeProductName } from '@pakprice/shared';
import {
  USER_AGENT,
  sleep,
  loadCatalogMeta,
  resolveBrandName,
  inferBestCategorySlug,
} from './lib/ingest-helpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const supabase = createClient(
  process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  { auth: { autoRefreshToken: false, persistSession: false } }
);

async function fetchAll(table: string, select: string): Promise<any[]> {
  const rows: any[] = [];
  const PAGE = 1000;
  let offset = 0;
  while (true) {
    const { data, error } = await supabase.from(table).select(select).range(offset, offset + PAGE - 1);
    if (error) throw new Error(`Query ${table} failed: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return rows;
}

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8B — PHASE 2B: CROSS-STORE MATCHING & ENRICHMENT');
  console.log('=================================================================\n');

  const meta = await loadCatalogMeta(supabase);
  const { data: stores } = await supabase
    .from('stores')
    .select('id, slug, name')
    .eq('is_active', true);

  const storeBySlug = new Map((stores || []).map((s) => [s.slug, s]));
  const electronicsCat = meta.categoriesBySlug.get('electronics');

  // Step 1: Load all prices, variants, products and reconcile active flags + metadata
  const [prices, variants, products] = await Promise.all([
    fetchAll('prices', 'id, variant_id, store_id, product_url'),
    fetchAll('product_variants', 'id, product_id, is_active'),
    fetchAll('products', 'id, name, normalized_name, brand_id, category_id, is_active'),
  ]);

  const variantIdsWithPrice = new Set(prices.map((p) => p.variant_id));
  const variantToProduct = new Map<string, string>();
  const productIdsWithPrice = new Set<string>();

  for (const v of variants) {
    variantToProduct.set(v.id, v.product_id);
    if (variantIdsWithPrice.has(v.id)) {
      productIdsWithPrice.add(v.product_id);
    }
  }

  // Activate variants with prices, deactivate orphaned variants
  const toActivateVariants = variants
    .filter((v) => variantIdsWithPrice.has(v.id) && !v.is_active)
    .map((v) => v.id);
  const toDeactivateVariants = variants
    .filter((v) => !variantIdsWithPrice.has(v.id) && v.is_active)
    .map((v) => v.id);

  for (let i = 0; i < toActivateVariants.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: true }).in('id', toActivateVariants.slice(i, i + 200));
  }
  for (let i = 0; i < toDeactivateVariants.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: false }).in('id', toDeactivateVariants.slice(i, i + 200));
  }
  console.log(`[RECONCILE] Variants activated=${toActivateVariants.length}, deactivated=${toDeactivateVariants.length}`);

  // Activate products with prices, deactivate orphaned products, enrich brand/category & normalized_name
  let enrichedBrandCount = 0;
  let enrichedCatCount = 0;
  let productsActivated = 0;
  let productsDeactivated = 0;

  for (const p of products) {
    const hasPrice = productIdsWithPrice.has(p.id);
    const updates: Record<string, any> = {};

    if (hasPrice && !p.is_active) {
      updates.is_active = true;
      productsActivated++;
    } else if (!hasPrice && p.is_active) {
      updates.is_active = false;
      productsDeactivated++;
    }

    if (hasPrice) {
      if (!p.brand_id) {
        const brandName = resolveBrandName(p.name, null, meta);
        if (brandName) {
          const bObj = meta.brandsByLowerName.get(brandName.toLowerCase());
          if (bObj) {
            updates.brand_id = bObj.id;
            enrichedBrandCount++;
          }
        }
      }

      if (!p.category_id || (electronicsCat && p.category_id === electronicsCat.id)) {
        const inferredSlug = inferBestCategorySlug(p.name, null, null);
        const cObj = meta.categoriesBySlug.get(inferredSlug);
        if (cObj && cObj.id !== p.category_id) {
          updates.category_id = cObj.id;
          enrichedCatCount++;
        }
      }

      if (!p.normalized_name) {
        updates.normalized_name = normalizeProductName(p.name);
      }
    }

    if (Object.keys(updates).length > 0) {
      await supabase.from('products').update(updates).eq('id', p.id);
    }
  }

  console.log(
    `[ENRICH] Products activated=${productsActivated}, deactivated=${productsDeactivated}, brands_filled=${enrichedBrandCount}, categories_refined=${enrichedCatCount}\n`
  );

  // Step 2: Build store-per-product map to find high-value single-store products for live cross-matching
  const prodStores = new Map<string, Set<string>>();
  for (const pr of prices) {
    const prodId = variantToProduct.get(pr.variant_id);
    if (!prodId) continue;
    if (!prodStores.has(prodId)) prodStores.set(prodId, new Set());
    prodStores.get(prodId)!.add(pr.store_id);
  }

  const singleStoreTargets = products
    .filter((p) => {
      if (!productIdsWithPrice.has(p.id)) return false;
      const stCount = prodStores.get(p.id)?.size || 0;
      if (stCount !== 1) return false;
      // Focus queries on clean brand/model products (3-6 words) most likely sold across stores
      const words = p.name.trim().split(/\s+/);
      return words.length >= 2 && words.length <= 7;
    })
    .slice(0, 60);

  console.log(`Running targeted live cross-store matching (allowCreate=false) across ${singleStoreTargets.length} single-store candidates...`);

  const ingestion = new PriceIngestionService();
  const telemartScraper = new TelemartScraper();
  const naheedScraper = new NaheedScraper();
  const alFatahScraper = new AlFatahScraper();
  const shophiveScraper = new ShophiveScraper();

  const telemartId = storeBySlug.get('telemart')?.id;
  const naheedId = storeBySlug.get('naheed')?.id;
  const alFatahId = storeBySlug.get('al-fatah')?.id;
  const shophiveId = storeBySlug.get('shophive')?.id;

  let crossMatchesFound = 0;

  for (let idx = 0; idx < singleStoreTargets.length; idx++) {
    const prod = singleStoreTargets[idx];
    const existingStoreSet = prodStores.get(prod.id) || new Set();
    // Build compact 3-4 word query without noise
    const query = normalizeProductName(prod.name).split(' ').slice(0, 4).join(' ');
    if (query.length < 4) continue;

    // Try Naheed Typesense if not already on Naheed
    if (naheedId && !existingStoreSet.has(naheedId)) {
      try {
        const items = await naheedScraper.searchProducts(query);
        for (const item of items.slice(0, 3)) {
          const res = await ingestion.ingest(item, naheedId, false, { allowCreate: false });
          if (res.action === 'updated_price' || res.action === 'validation_corrected') {
            crossMatchesFound++;
            console.log(`  [MATCH -> Naheed] "${item.name.slice(0, 45)}" -> "${prod.name.slice(0, 40)}" (${res.matchMethod})`);
            break;
          }
        }
      } catch {}
    }

    // Try Telemart Suggest JSON if not already on Telemart
    if (telemartId && !existingStoreSet.has(telemartId)) {
      try {
        const sugRes = await axios.get(
          `https://www.telemart.pk/search/suggest.json?q=${encodeURIComponent(query)}&resources[type]=product&resources[limit]=3`,
          { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, timeout: 8000 }
        );
        const prods = sugRes.data?.resources?.results?.products || [];
        for (const sp of prods.slice(0, 2)) {
          if (!sp.handle) continue;
          const jsonRes = await axios.get(`https://www.telemart.pk/products/${sp.handle}.json`, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
            timeout: 8000,
          });
          if (jsonRes.data?.product) {
            const scraped = telemartScraper.extractFromShopifyProduct(jsonRes.data.product);
            if (scraped) {
              const res = await ingestion.ingest(scraped, telemartId, false, { allowCreate: false });
              if (res.action === 'updated_price' || res.action === 'validation_corrected') {
                crossMatchesFound++;
                console.log(`  [MATCH -> Telemart] "${scraped.name.slice(0, 45)}" -> "${prod.name.slice(0, 40)}" (${res.matchMethod})`);
                break;
              }
            }
          }
          await sleep(1500);
        }
      } catch {}
    }

    // Try Al-Fatah Search if not already on Al-Fatah
    if (alFatahId && !existingStoreSet.has(alFatahId)) {
      try {
        const items = await alFatahScraper.searchProducts(query);
        for (const item of items.slice(0, 3)) {
          const res = await ingestion.ingest(item, alFatahId, false, { allowCreate: false });
          if (res.action === 'updated_price' || res.action === 'validation_corrected') {
            crossMatchesFound++;
            console.log(`  [MATCH -> Al-Fatah] "${item.name.slice(0, 45)}" -> "${prod.name.slice(0, 40)}" (${res.matchMethod})`);
            break;
          }
        }
      } catch {}
    }

    // Try Shophive Magento Search if not already on Shophive (limit to first 25 targets for speed)
    if (shophiveId && !existingStoreSet.has(shophiveId) && idx < 25) {
      try {
        const sRes = await axios.get(
          `https://www.shophive.com/catalogsearch/result/?q=${encodeURIComponent(query)}`,
          { headers: { 'User-Agent': USER_AGENT }, timeout: 8000 }
        );
        const $ = cheerio.load(sRes.data);
        const firstHref = $('a.product-item-link').first().attr('href');
        if (firstHref && firstHref.startsWith('https://www.shophive.com/')) {
          const pdpRes = await axios.get(firstHref, { headers: { 'User-Agent': USER_AGENT }, timeout: 8000 });
          const scraped = shophiveScraper.extractProductFromHtml(pdpRes.data, firstHref, 'electronics');
          if (scraped) {
            const valid = (shophiveScraper as any).validateProduct(scraped);
            if (valid) {
              const res = await ingestion.ingest(valid, shophiveId, false, { allowCreate: false });
              if (res.action === 'updated_price' || res.action === 'validation_corrected') {
                crossMatchesFound++;
                console.log(`  [MATCH -> Shophive] "${valid.name.slice(0, 45)}" -> "${prod.name.slice(0, 40)}" (${res.matchMethod})`);
              }
            }
          }
        }
      } catch {}
    }

    await sleep(600);
  }

  console.log(`\nCross-store live matching complete: ${crossMatchesFound} new cross-store offers linked!\n`);
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
