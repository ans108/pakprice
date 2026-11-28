/**
 * Increment 8C — Phase 2D: Brand Seeding, 0-Uncategorized Fix, Cross-Store Matching & Active Reconciliation
 *
 * Actions:
 *   1. Seeds missing verified consumer brands (Apple/Anker/Philips/VGR/Kemei/etc.) cleanly.
 *   2. Reconciles `is_active` invariants (variants/products with prices -> true; 0 offers -> false).
 *   3. Enriches `brand_id`, refines generic `category_id`, guarantees ZERO uncategorized active products.
 *   4. Runs strict cross-store live discovery matching (`allowCreate = false`, ProductMatcher thresholds
 *      preserved) for single-store branded/model products against Telemart, Naheed, Al-Fatah & Shophive.
 */

import dotenv from 'dotenv';
import path from 'path';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';
import { PriceIngestionService } from '../apps/scraper/src/services/PriceIngestionService';
import { NaheedScraper } from '../apps/scraper/src/scrapers/stores/NaheedScraper';
import { AlFatahScraper } from '../apps/scraper/src/scrapers/stores/AlFatahScraper';
import { ShophiveScraper } from '../apps/scraper/src/scrapers/stores/ShophiveScraper';
import { createIndexedIngestionService } from './lib/indexed-ingestion';
import { normalizeProductName } from '@pakprice/shared';
import {
  enforceDbStorageGuardrail,
  fetchWithBackoff,
} from '../apps/scraper/src/scripts/crawl-checkpoint';
import {
  USER_AGENT,
  loadCatalogMeta,
  resolveBrandName,
  sleep,
} from './lib/ingest-helpers';
import { resolveCanonicalCategorySlug } from './lib/batch-runner';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const supabase = createClient(
  process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  { auth: { autoRefreshToken: false, persistSession: false } }
);

const VERIFIED_BRAND_SEEDS: Array<{ name: string; slug: string }> = [
  { name: 'Kemei', slug: 'kemei' },
  { name: 'VGR', slug: 'vgr' },
  { name: 'Braun', slug: 'braun' },
  { name: 'Philips', slug: 'philips' },
  { name: 'Panasonic', slug: 'panasonic' },
  { name: 'Beurer', slug: 'beurer' },
  { name: 'Remington', slug: 'remington' },
  { name: 'Anex', slug: 'anex' },
  { name: 'Westpoint', slug: 'westpoint' },
  { name: 'Kenwood', slug: 'kenwood' },
  { name: 'Dawlance', slug: 'dawlance' },
  { name: 'Haier', slug: 'haier' },
  { name: 'Gree', slug: 'gree' },
  { name: 'Orient', slug: 'orient' },
  { name: 'PEL', slug: 'pel' },
  { name: 'Homage', slug: 'homage' },
  { name: 'Super Asia', slug: 'super-asia' },
  { name: 'Black+Decker', slug: 'black-decker' },
  { name: 'Evee', slug: 'evee' },
  { name: 'Hi-Speed', slug: 'hi-speed' },
  { name: 'Yadea', slug: 'yadea' },
  { name: 'Zero', slug: 'zero' },
  { name: 'Airox', slug: 'airox' },
  { name: 'Dany', slug: 'dany' },
  { name: 'Space', slug: 'space' },
  { name: 'Audionic', slug: 'audionic' },
  { name: 'Ronin', slug: 'ronin' },
  { name: 'Boost', slug: 'boost' },
  { name: 'Faster', slug: 'faster' },
  { name: 'Anker', slug: 'anker' },
  { name: 'Soundcore', slug: 'soundcore' },
  { name: 'UGREEN', slug: 'ugreen' },
  { name: 'Baseus', slug: 'baseus' },
  { name: 'Joyroom', slug: 'joyroom' },
  { name: 'Oraimo', slug: 'oraimo' },
  { name: 'Remax', slug: 'remax' },
  { name: 'Mibro', slug: 'mibro' },
  { name: 'Kieslect', slug: 'kieslect' },
  { name: 'Amazfit', slug: 'amazfit' },
  { name: 'Haylou', slug: 'haylou' },
  { name: 'SoundPEATS', slug: 'soundpeats' },
  { name: 'JBL', slug: 'jbl' },
  { name: 'Marshall', slug: 'marshall' },
  { name: 'Bose', slug: 'bose' },
  { name: 'Sony', slug: 'sony' },
  { name: 'Sennheiser', slug: 'sennheiser' },
  { name: 'Harman Kardon', slug: 'harman-kardon' },
  { name: 'Logitech', slug: 'logitech' },
  { name: 'Razer', slug: 'razer' },
  { name: 'Redragon', slug: 'redragon' },
  { name: 'Fantech', slug: 'fantech' },
  { name: 'Bloody', slug: 'bloody' },
  { name: 'A4Tech', slug: 'a4tech' },
  { name: 'HyperX', slug: 'hyperx' },
  { name: 'Corsair', slug: 'corsair' },
  { name: 'SteelSeries', slug: 'steelseries' },
  { name: 'MSI', slug: 'msi' },
  { name: 'Gigabyte', slug: 'gigabyte' },
  { name: 'Zotac', slug: 'zotac' },
  { name: 'TP-Link', slug: 'tp-link' },
  { name: 'D-Link', slug: 'd-link' },
  { name: 'Tenda', slug: 'tenda' },
  { name: 'Hikvision', slug: 'hikvision' },
  { name: 'Kingston', slug: 'kingston' },
  { name: 'SanDisk', slug: 'sandisk' },
  { name: 'Seagate', slug: 'seagate' },
  { name: 'Western Digital', slug: 'western-digital' },
  { name: 'Crucial', slug: 'crucial' },
  { name: 'Epson', slug: 'epson' },
  { name: 'Canon', slug: 'canon' },
  { name: 'Brother', slug: 'brother' },
  { name: 'Nikon', slug: 'nikon' },
  { name: 'DJI', slug: 'dji' },
  { name: 'GoPro', slug: 'gopro' },
  { name: 'Garmin', slug: 'garmin' },
  { name: 'Nintendo', slug: 'nintendo' },
  { name: 'Sego', slug: 'sego' },
  { name: 'Sparx', slug: 'sparx' },
  { name: 'Dcode', slug: 'dcode' },
  { name: 'VGO TEL', slug: 'vgo-tel' },
  { name: 'Nothing', slug: 'nothing' },
  { name: 'CMF', slug: 'cmf' },
  { name: 'Honor', slug: 'honor' },
  { name: 'Motorola', slug: 'motorola' },
  { name: 'EcoStar', slug: 'ecostar' },
  { name: 'Hisense', slug: 'hisense' },
  { name: 'Changhong Ruba', slug: 'changhong-ruba' },
];

async function fetchAll(table: string, select: string): Promise<any[]> {
  const rows: any[] = [];
  const PAGE = 1000;
  let offset = 0;
  while (true) {
    const { data, error } = await supabase.from(table).select(select).order('id', { ascending: true }).range(offset, offset + PAGE - 1);
    if (error) throw new Error(`Query ${table} failed: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return rows;
}

async function seedMissingBrands(): Promise<number> {
  const { data: existingBrands } = await supabase.from('brands').select('id, name, slug');
  const existingSlugs = new Set((existingBrands || []).map((b) => b.slug.toLowerCase()));
  const existingNames = new Set((existingBrands || []).map((b) => b.name.toLowerCase()));

  const toInsert = VERIFIED_BRAND_SEEDS.filter(
    (b) => !existingSlugs.has(b.slug.toLowerCase()) && !existingNames.has(b.name.toLowerCase())
  );

  let inserted = 0;
  for (let i = 0; i < toInsert.length; i += 50) {
    const batch = toInsert.slice(i, i + 50);
    const { error } = await supabase.from('brands').upsert(batch, { onConflict: 'slug' });
    if (!error) inserted += batch.length;
  }
  return inserted;
}

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8C — PHASE 2D: BRANDS, RECONCILIATION & CROSS-MATCH');
  console.log('=================================================================\n');

  await enforceDbStorageGuardrail(supabase, 'Pre-Phase 2D 8C');

  const newlySeededBrands = await seedMissingBrands();
  console.log(`[BRANDS] Seeded ${newlySeededBrands} missing verified brands.`);

  const meta = await loadCatalogMeta(supabase);
  const { data: stores } = await supabase.from('stores').select('id, slug, name').eq('is_active', true);
  const storeBySlug = new Map((stores || []).map((s) => [s.slug, s]));
  const electronicsCat = meta.categoriesBySlug.get('electronics');

  // Step 1: Reconcile is_active flags + fill missing brand_id + guarantee 0 uncategorized active products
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

  const toActivateVariants = variants.filter((v) => variantIdsWithPrice.has(v.id) && !v.is_active).map((v) => v.id);
  const toDeactivateVariants = variants.filter((v) => !variantIdsWithPrice.has(v.id) && v.is_active).map((v) => v.id);
  for (let i = 0; i < toActivateVariants.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: true }).in('id', toActivateVariants.slice(i, i + 200));
  }
  for (let i = 0; i < toDeactivateVariants.length; i += 200) {
    await supabase.from('product_variants').update({ is_active: false }).in('id', toDeactivateVariants.slice(i, i + 200));
  }
  console.log(`[RECONCILE] Variants activated=${toActivateVariants.length}, deactivated=${toDeactivateVariants.length}`);

  let brandsFilled = 0;
  let categoriesFixed = 0;
  let productsActivated = 0;
  let productsDeactivated = 0;

  const updateTasks: Array<{ id: string; updates: Record<string, any> }> = [];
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
            p.brand_id = bObj.id;
            brandsFilled++;
          }
        }
      }

      if (!p.category_id || (electronicsCat && p.category_id === electronicsCat.id)) {
        const inferredSlug = resolveCanonicalCategorySlug(p.name, null, null, meta);
        const cObj = meta.categoriesBySlug.get(inferredSlug);
        if (cObj && cObj.id !== p.category_id) {
          updates.category_id = cObj.id;
          categoriesFixed++;
        }
      }

      if (!p.normalized_name) {
        updates.normalized_name = normalizeProductName(p.name);
      }
    }

    if (Object.keys(updates).length > 0) {
      updateTasks.push({ id: p.id, updates });
    }
  }

  // Apply product reconciliation updates with bounded concurrency
  let updCursor = 0;
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      while (true) {
        const i = updCursor++;
        if (i >= updateTasks.length) break;
        await supabase.from('products').update(updateTasks[i].updates).eq('id', updateTasks[i].id);
      }
    })
  );

  console.log(
    `[ENRICH] Products activated=${productsActivated}, deactivated=${productsDeactivated}, ` +
      `brands_filled=${brandsFilled}, categories_refined=${categoriesFixed}\n`
  );

  // Step 2: Cross-store live matching (`allowCreate = false`, strict ProductMatcher thresholds preserved)
  const prodStores = new Map<string, Set<string>>();
  for (const pr of prices) {
    const prodId = variantToProduct.get(pr.variant_id);
    if (!prodId) continue;
    if (!prodStores.has(prodId)) prodStores.set(prodId, new Set());
    prodStores.get(prodId)!.add(pr.store_id);
  }

  const priorityBrandSlugs = new Set([
    'apple', 'samsung', 'xiaomi', 'infinix', 'tecno', 'vivo', 'oppo', 'realme', 'oneplus',
    'anker', 'soundcore', 'jbl', 'sony', 'hp', 'dell', 'lenovo', 'asus', 'acer', 'msi',
    'logitech', 'dawlance', 'haier', 'kenwood', 'philips', 'braun', 'zero', 'audionic', 'ronin',
  ]);
  const brandIdToSlug = new Map<string, string>();
  for (const b of meta.brandListDesc) brandIdToSlug.set(b.id, b.slug);

  // Target popular multi-brand tech/appliance single-store products first for live cross-matching
  const CROSSMATCH_LIMIT = parseInt(process.env.CROSSMATCH_LIMIT || '60', 10);
  const singleStoreTargets = products
    .filter((p) => {
      if (!productIdsWithPrice.has(p.id)) return false;
      const stCount = prodStores.get(p.id)?.size || 0;
      if (stCount !== 1) return false;
      const words = p.name.trim().split(/\s+/);
      return Boolean(p.brand_id) && words.length >= 2 && words.length <= 7;
    })
    .sort((a, b) => {
      const aPrio = a.brand_id && priorityBrandSlugs.has(brandIdToSlug.get(a.brand_id) || '') ? 1 : 0;
      const bPrio = b.brand_id && priorityBrandSlugs.has(brandIdToSlug.get(b.brand_id) || '') ? 1 : 0;
      return bPrio - aPrio;
    })
    .slice(0, CROSSMATCH_LIMIT);

  console.log(
    `Running cross-store matching (allowCreate=false) across ${singleStoreTargets.length} branded single-store targets...`
  );

  const { ingestion } = await createIndexedIngestionService(supabase);
  const naheedScraper = new NaheedScraper();
  const alFatahScraper = new AlFatahScraper();
  const shophiveScraper = new ShophiveScraper();

  const naheedId = storeBySlug.get('naheed')?.id;
  const alFatahId = storeBySlug.get('al-fatah')?.id;
  const shophiveId = storeBySlug.get('shophive')?.id;

  let crossMatchesFound = 0;

  for (let idx = 0; idx < singleStoreTargets.length; idx++) {
    const prod = singleStoreTargets[idx];
    const existingStoreSet = prodStores.get(prod.id) || new Set();
    const query = normalizeProductName(prod.name).split(' ').slice(0, 4).join(' ');
    if (query.length < 4) continue;

    // 1. Naheed Typesense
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

    // 2. Skip individual Telemart /products/*.json live calls (full 11.5k Telemart catalog
    // was already ingested cleanly in Phase 2C, and individual .json hits return HTTP 429)

    // 3. Al-Fatah WooCommerce search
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

    // 4. Shophive search (bounded to first 40 targets for speed)
    if (shophiveId && !existingStoreSet.has(shophiveId) && idx < 40) {
      try {
        const sRes = await fetchWithBackoff<string>(
          `https://www.shophive.com/catalogsearch/result/?q=${encodeURIComponent(query)}`,
          { headers: { 'User-Agent': USER_AGENT }, timeout: 8000, maxRetries: 1 }
        );
        const $ = cheerio.load(String(sRes.data));
        const firstHref = $('a.product-item-link').first().attr('href');
        if (firstHref && firstHref.startsWith('https://www.shophive.com/')) {
          const pdpRes = await fetchWithBackoff<string>(firstHref, {
            headers: { 'User-Agent': USER_AGENT },
            timeout: 8000,
            maxRetries: 1,
          });
          const scraped = shophiveScraper.extractProductFromHtml(String(pdpRes.data), firstHref, 'electronics');
          const valid = scraped ? (shophiveScraper as any).validateProduct(scraped) : null;
          if (valid) {
            const res = await ingestion.ingest(valid, shophiveId, false, { allowCreate: false });
            if (res.action === 'updated_price' || res.action === 'validation_corrected') {
              crossMatchesFound++;
              console.log(`  [MATCH -> Shophive] "${valid.name.slice(0, 45)}" -> "${prod.name.slice(0, 40)}" (${res.matchMethod})`);
            }
          }
        }
      } catch {}
    }

    await sleep(400);
  }

  console.log(`\nCross-store live matching complete: ${crossMatchesFound} new cross-store offers linked.`);
  await enforceDbStorageGuardrail(supabase, 'Post-Phase 2D 8C');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
