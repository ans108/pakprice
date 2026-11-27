/**
 * Increment 8B — Phase 2: Deep Catalog Ingestion for Al-Fatah
 * Target: >= 350+ total verified offers for al-fatah in prices table
 *
 * Paginates Al-Fatah's open WooCommerce Store REST API (`/wp-json/wc/store/v1/products`)
 * across pages (`per_page=100`, 1,500ms delay) plus targeted category searches, parses
 * via `AlFatahScraper.extractProductFromJson()`, and ingests via `PriceIngestionService`.
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import { createClient } from '@supabase/supabase-js';
import { AlFatahScraper } from '../apps/scraper/src/scrapers/stores/AlFatahScraper';
import { PriceIngestionService } from '../apps/scraper/src/services/PriceIngestionService';
import { ScrapedProductSchemaType } from '../apps/scraper/src/types/scraperTypes';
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

const TARGET_ALFATAH_OFFERS = parseInt(process.env.ALFATAH_TARGET || '380', 10);

function mapAlFatahCategory(cats: any[]): string {
  const joined = (cats || []).map((c: any) => `${c.slug || ''} ${c.name || ''}`).join(' ').toLowerCase();
  if (joined.includes('air-conditioner')) return 'air-conditioners';
  if (joined.includes('refrigerator') || joined.includes('deep-freezer')) return 'refrigerators';
  if (joined.includes('washing-machine') || joined.includes('dryer')) return 'washing-machines';
  if (joined.includes('air-fryer') || joined.includes('blender') || joined.includes('juicer') || joined.includes('kettle') || joined.includes('coffee')) return 'kitchen';
  if (joined.includes('oven') || joined.includes('microwave')) return 'microwave-ovens';
  if (joined.includes('bluetooth-speaker') || joined.includes('audio')) return 'headphones-audio';
  if (joined.includes('data-cable') || joined.includes('charger')) return 'computer-accessories';
  if (joined.includes('mobile')) return 'mobiles';
  if (joined.includes('tv') || joined.includes('led')) return 'tvs';
  return 'home-appliances';
}

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8B — PHASE 2: AL-FATAH DEEP CATALOG INGESTION');
  console.log('=================================================================\n');

  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  const { data: store, error: sErr } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', 'al-fatah')
    .single();

  if (sErr || !store) throw new Error(`Al-Fatah store not found: ${sErr?.message}`);

  const meta = await loadCatalogMeta(supabase);
  const existingUrls = await getExistingStoreOfferUrls(supabase, store.id);
  let currentCount = await getStoreOfferCount(supabase, store.id);

  console.log(`Starting Al-Fatah offers: ${currentCount} | Target: ${TARGET_ALFATAH_OFFERS}\n`);

  const scraper = new AlFatahScraper();
  const ingestion = new PriceIngestionService();

  const seenUrls = new Set<string>(existingUrls);
  const candidates: Array<{ item: ScrapedProductSchemaType; hintCat: string }> = [];

  for (let page = 1; page <= 10; page++) {
    if (candidates.length >= (TARGET_ALFATAH_OFFERS - currentCount) + 100) {
      break;
    }

    const apiUrl = `https://www.alfatah.com.pk/wp-json/wc/store/v1/products?per_page=100&page=${page}`;
    try {
      const res = await axios.get(apiUrl, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        timeout: 15000,
      });

      const items: any[] = Array.isArray(res.data) ? res.data : [];
      if (items.length === 0) break;

      let queuedOnPage = 0;
      for (const raw of items) {
        const hintCat = mapAlFatahCategory(raw.categories || []);
        const extracted = scraper.extractProductFromJson(raw, hintCat);
        if (!extracted) continue;

        if (seenUrls.has(extracted.sourceUrl)) continue;
        seenUrls.add(extracted.sourceUrl);
        candidates.push({ item: extracted, hintCat });
        queuedOnPage++;
      }

      console.log(`[STORE-API] page=${page} -> raw=${items.length}, queued=${queuedOnPage}`);
      if (items.length < 100) break;
      await sleep(1500);
    } catch (err: any) {
      console.warn(`[WARN] Store API page=${page} failed: ${err.message}`);
      break;
    }
  }

  // Fallback WooCommerce search pass for high-overlap tech brands if still short
  if (currentCount + candidates.length < TARGET_ALFATAH_OFFERS) {
    const searchTerms = ['Samsung', 'Audionic', 'Ronin', 'Philips', 'Xiaomi', 'Anker', 'Earbuds', 'Smart Watch'];
    for (const q of searchTerms) {
      try {
        const items = await scraper.searchProducts(q, 'electronics');
        for (const item of items) {
          if (seenUrls.has(item.sourceUrl)) continue;
          seenUrls.add(item.sourceUrl);
          candidates.push({ item, hintCat: 'electronics' });
        }
        await sleep(1500);
      } catch {}
    }
  }

  console.log(`\nTotal new Al-Fatah candidates queued: ${candidates.length}. Ingesting...\n`);

  let attempted = 0;
  let ingested = 0;
  let skipped = 0;

  for (const cand of candidates) {
    if (currentCount >= TARGET_ALFATAH_OFFERS) {
      console.log(`\nTarget ${TARGET_ALFATAH_OFFERS} Al-Fatah offers reached (${currentCount})!`);
      break;
    }

    attempted++;
    try {
      const outcome = await ingestWithEnrichment({
        supabase,
        ingestion,
        scraped: cand.item,
        storeId: store.id,
        meta,
        hintCategorySlug: cand.hintCat,
      });

      if (outcome.ok) {
        ingested++;
        if (outcome.action === 'inserted_product' || outcome.action === 'inserted_variant' || ingested % 20 === 0) {
          currentCount = await getStoreOfferCount(supabase, store.id);
        }
        if (ingested % 10 === 0 || outcome.action === 'inserted_product') {
          console.log(`  [${ingested}] [${outcome.action}] ${cand.item.name.slice(0, 50)} @ Rs. ${cand.item.price.toLocaleString()} (total~${currentCount})`);
        }
      } else {
        skipped++;
      }
    } catch {
      skipped++;
    }
  }

  const finalCount = await getStoreOfferCount(supabase, store.id);
  console.log('\n-----------------------------------------------------------------');
  console.log(`Al-Fatah Summary: attempted=${attempted}, ingested=${ingested}, skipped=${skipped}, total_offers=${finalCount}`);
  console.log('-----------------------------------------------------------------\n');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
