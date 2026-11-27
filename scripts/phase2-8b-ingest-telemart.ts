/**
 * Increment 8B — Phase 2: Deep Catalog Ingestion for Telemart
 * Target: >= 700+ total verified offers for telemart in prices table
 *
 * Uses Telemart's open Shopify JSON APIs (/collections/{handle}/products.json &
 * /products.json) with 4,000ms polite delay between collection/catalog pages.
 * Strictly separates multi-RAM/storage Shopify variants into distinct product_variants.
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import { createClient } from '@supabase/supabase-js';
import { TelemartScraper } from '../apps/scraper/src/scrapers/stores/TelemartScraper';
import { PriceIngestionService } from '../apps/scraper/src/services/PriceIngestionService';
import { extractRamFromTitle, extractStorageFromTitle, normalizeImageUrl } from '@pakprice/shared';
import {
  USER_AGENT,
  sleep,
  loadCatalogMeta,
  getExistingStoreOfferUrls,
  getStoreOfferCount,
  ingestWithEnrichment,
} from './lib/ingest-helpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const TARGET_TELEMART_OFFERS = parseInt(process.env.TELEMART_TARGET || '720', 10);

const COLLECTIONS: Array<{ handle: string; categorySlug: string; maxPages: number }> = [
  { handle: 'smart-phones', categorySlug: 'mobiles', maxPages: 3 },
  { handle: 'android-phones', categorySlug: 'mobiles', maxPages: 3 },
  { handle: '5g-mobiles', categorySlug: 'mobiles', maxPages: 2 },
  { handle: 'apple-iphones', categorySlug: 'mobiles', maxPages: 2 },
  { handle: 'laptops', categorySlug: 'laptops', maxPages: 3 },
  { handle: '2-in-1-laptops', categorySlug: 'laptops', maxPages: 2 },
  { handle: 'tablets', categorySlug: 'tablets', maxPages: 2 },
  { handle: 'smart-watches', categorySlug: 'smart-watches', maxPages: 3 },
  { handle: 'apple-watch', categorySlug: 'smart-watches', maxPages: 2 },
  { handle: 'wireless-earbuds', categorySlug: 'headphones-audio', maxPages: 3 },
  { handle: 'airpods', categorySlug: 'headphones-audio', maxPages: 2 },
  { handle: 'power-banks', categorySlug: 'computer-accessories', maxPages: 2 },
  { handle: '4k-ultra-leds', categorySlug: 'tvs', maxPages: 2 },
  { handle: 'air-conditioners', categorySlug: 'air-conditioners', maxPages: 2 },
  { handle: 'air-fryers', categorySlug: 'kitchen', maxPages: 2 },
  { handle: 'appliances', categorySlug: 'home-appliances', maxPages: 3 },
];

function extractVariantsFromShopifyProduct(raw: any, scraper: TelemartScraper): any[] {
  const variants: any[] = raw?.variants || [];
  if (variants.length <= 1) {
    const single = scraper.extractFromShopifyProduct(raw, 'https://www.telemart.pk');
    return single ? [single] : [];
  }

  // Detect whether variants differ by RAM/Storage configuration
  const tierMap = new Map<string, any>();
  const baseRam = extractRamFromTitle(raw.title || '');
  const baseStorage = extractStorageFromTitle(raw.title || '');

  for (const v of variants) {
    const vTitle = `${v.title || ''} ${v.option1 || ''} ${v.option2 || ''}`.trim();
    const ram = extractRamFromTitle(vTitle) ?? baseRam;
    const storage = extractStorageFromTitle(vTitle) ?? baseStorage;
    const key = `${ram ?? 'null'}:${storage ?? 'null'}`;

    const price = typeof v.price === 'string' ? parseFloat(v.price) : v.price;
    if (!price || !Number.isFinite(price) || price <= 0) continue;

    // Keep cheapest in-stock variant for each distinct RAM/Storage tier
    const prev = tierMap.get(key);
    const vAvailable = v.available !== false;
    if (!prev || (!prev.available && vAvailable) || (prev.available === vAvailable && price < prev.priceNum)) {
      tierMap.set(key, { variant: v, ram, storage, priceNum: price, available: vAvailable });
    }
  }

  if (tierMap.size <= 1) {
    const single = scraper.extractFromShopifyProduct(raw, 'https://www.telemart.pk');
    return single ? [single] : [];
  }

  // Emit one ScrapedProduct per distinct RAM/storage tier
  const results: any[] = [];
  for (const [, entry] of tierMap.entries()) {
    const cloneRaw = {
      ...raw,
      id: entry.variant.id, // Distinguish variant-specific sourceIdentifier cleanly
      variants: [entry.variant],
    };
    const baseItem = scraper.extractFromShopifyProduct(cloneRaw, 'https://www.telemart.pk');
    if (baseItem) {
      baseItem.ramGb = entry.ram;
      baseItem.storageGb = entry.storage;
      baseItem.sourceUrl = `https://www.telemart.pk/products/${raw.handle}?variant=${entry.variant.id}`;
      results.push(baseItem);
    }
  }
  return results;
}

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8B — PHASE 2: TELEMART DEEP CATALOG INGESTION');
  console.log('=================================================================\n');

  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  const { data: store, error: sErr } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', 'telemart')
    .single();

  if (sErr || !store) throw new Error(`Telemart store not found: ${sErr?.message}`);

  const meta = await loadCatalogMeta(supabase);
  const existingUrls = await getExistingStoreOfferUrls(supabase, store.id);
  const existingBaseUrls = new Set([...existingUrls].map((u) => u.split('?')[0]));
  let currentCount = await getStoreOfferCount(supabase, store.id);
  console.log(`Starting Telemart offers: ${currentCount} | Target: ${TARGET_TELEMART_OFFERS}\n`);

  const scraper = new TelemartScraper();
  const ingestion = new PriceIngestionService();

  const seenHandles = new Set<string>();
  const collected: Array<{ item: any; categorySlug: string }> = [];

  const shouldQueueExtracted = (ex: any): boolean => {
    if (existingUrls.has(ex.sourceUrl)) return false;
    // Skip already-ingested single-tier handles; allow multi-tier variant URLs (?variant=...) if not already ingested
    if (!ex.sourceUrl.includes('?variant=') && existingBaseUrls.has(ex.sourceUrl.split('?')[0])) {
      return false;
    }
    return true;
  };

  for (const col of COLLECTIONS) {
    if (collected.length >= 350) {
      break;
    }

    for (let page = 1; page <= col.maxPages; page++) {
      const apiUrl = `https://www.telemart.pk/collections/${col.handle}/products.json?limit=250&page=${page}`;
      try {
        const res = await axios.get(apiUrl, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
          timeout: 15000,
        });

        const rawProducts: any[] = res.data?.products || [];
        if (rawProducts.length === 0) break;

        let newInColPage = 0;
        for (const raw of rawProducts) {
          if (!raw.handle || seenHandles.has(raw.handle)) continue;
          seenHandles.add(raw.handle);

          const extractedList = extractVariantsFromShopifyProduct(raw, scraper);
          for (const ex of extractedList) {
            if (!shouldQueueExtracted(ex)) continue;
            const valid = (scraper as any).validateProduct(ex);
            if (valid) {
              collected.push({ item: valid, categorySlug: col.categorySlug });
              newInColPage++;
            }
          }
        }

        console.log(`[FETCH] ${col.handle} p${page} -> ${rawProducts.length} raw (${newInColPage} queued)`);
        if (rawProducts.length < 250) break;
        await sleep(4000);
      } catch (err: any) {
        console.warn(`[WARN] Collection ${col.handle} p${page}: ${err.message}`);
        await sleep(4000);
        break;
      }
    }
    await sleep(4000);
  }

  // Fallback: top catalog pages if collections yielded fewer than needed
  if (collected.length < 220) {
    for (let page = 1; page <= 4; page++) {
      const apiUrl = `https://www.telemart.pk/products.json?limit=250&page=${page}`;
      try {
        const res = await axios.get(apiUrl, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
          timeout: 15000,
        });
        const rawProducts: any[] = res.data?.products || [];
        if (rawProducts.length === 0) break;
        for (const raw of rawProducts) {
          if (!raw.handle || seenHandles.has(raw.handle)) continue;
          seenHandles.add(raw.handle);
          const extractedList = extractVariantsFromShopifyProduct(raw, scraper);
          for (const ex of extractedList) {
            if (!shouldQueueExtracted(ex)) continue;
            const valid = (scraper as any).validateProduct(ex);
            if (valid) {
              collected.push({ item: valid, categorySlug: 'electronics' });
            }
          }
        }
        await sleep(4000);
      } catch {
        break;
      }
    }
  }

  console.log(`\nCollected ${collected.length} verified Telemart product items. Ingesting...\n`);

  let processed = 0;
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  for (const { item, categorySlug } of collected) {
    if (currentCount >= TARGET_TELEMART_OFFERS && processed > 50) {
      console.log(`\nTarget ${TARGET_TELEMART_OFFERS} reached (${currentCount})!`);
      break;
    }

    processed++;
    try {
      const outcome = await ingestWithEnrichment({
        supabase,
        ingestion,
        scraped: item,
        storeId: store.id,
        meta,
        hintCategorySlug: categorySlug,
      });

      if (outcome.ok) {
        if (outcome.action === 'inserted_product' || outcome.action === 'inserted_variant') {
          inserted++;
          currentCount++;
          console.log(`  [+${inserted}] ${item.name.slice(0, 52)} @ Rs. ${item.price.toLocaleString()} (total~${currentCount})`);
        } else {
          updated++;
        }
      } else {
        skipped++;
      }

      if (processed % 50 === 0) {
        currentCount = await getStoreOfferCount(supabase, store.id);
        console.log(`  ...progress processed=${processed}, new=${inserted}, updated=${updated}, skipped=${skipped}, db_offers=${currentCount}`);
      }
    } catch (err: any) {
      skipped++;
    }
  }

  const finalCount = await getStoreOfferCount(supabase, store.id);
  console.log('\n-----------------------------------------------------------------');
  console.log(`Telemart Summary: processed=${processed}, new=${inserted}, updated=${updated}, skipped=${skipped}, total_offers=${finalCount}`);
  console.log('-----------------------------------------------------------------\n');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
