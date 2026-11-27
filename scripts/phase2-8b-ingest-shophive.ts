/**
 * Increment 8B — Phase 2: Deep Catalog Ingestion for Shophive
 * Target: >= 320+ total verified offers for shophive in prices table
 *
 * Crawls paginated Magento 2 category pages with polite HTTP requests, extracts
 * live PDP data using ShophiveScraper.extractProductFromHtml(), and ingests via
 * PriceIngestionService (PriceValidator + variant isolation).
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';
import { ShophiveScraper } from '../apps/scraper/src/scrapers/stores/ShophiveScraper';
import { PriceIngestionService } from '../apps/scraper/src/services/PriceIngestionService';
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

const TARGET_SHOPHIVE_OFFERS = parseInt(process.env.SHOPHIVE_TARGET || '330', 10);

const CATEGORIES: Array<{ url: string; maxPages: number; categorySlug: string }> = [
  { url: 'https://www.shophive.com/mobile-phones', maxPages: 12, categorySlug: 'mobiles' },
  { url: 'https://www.shophive.com/laptops-computers', maxPages: 12, categorySlug: 'laptops' },
  { url: 'https://www.shophive.com/smart-watches', maxPages: 8, categorySlug: 'smart-watches' },
  { url: 'https://www.shophive.com/tablets', maxPages: 6, categorySlug: 'tablets' },
  { url: 'https://www.shophive.com/audio', maxPages: 8, categorySlug: 'headphones-audio' },
  { url: 'https://www.shophive.com/appliances', maxPages: 12, categorySlug: 'home-appliances' },
  { url: 'https://www.shophive.com/apple/iphone', maxPages: 4, categorySlug: 'mobiles' },
  { url: 'https://www.shophive.com/apple/mac', maxPages: 4, categorySlug: 'laptops' },
  { url: 'https://www.shophive.com/cameras', maxPages: 4, categorySlug: 'cameras' },
  { url: 'https://www.shophive.com/printers-scanners', maxPages: 4, categorySlug: 'printers' },
];

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8B — PHASE 2: SHOPHIVE DEEP CATALOG INGESTION');
  console.log('=================================================================\n');

  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  const { data: store, error: sErr } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', 'shophive')
    .single();

  if (sErr || !store) throw new Error(`Shophive store not found: ${sErr?.message}`);

  const meta = await loadCatalogMeta(supabase);
  const existingUrls = await getExistingStoreOfferUrls(supabase, store.id);
  let currentCount = await getStoreOfferCount(supabase, store.id);

  console.log(`Starting Shophive offers: ${currentCount} | Target: ${TARGET_SHOPHIVE_OFFERS}\n`);

  const scraper = new ShophiveScraper();
  const ingestion = new PriceIngestionService();

  const seenUrls = new Set<string>(existingUrls);
  const candidates: Array<{ url: string; categorySlug: string }> = [];

  for (const cat of CATEGORIES) {
    if (candidates.length >= (TARGET_SHOPHIVE_OFFERS - currentCount) + 200) {
      break;
    }

    for (let page = 1; page <= cat.maxPages; page++) {
      const pageUrl = page === 1 ? cat.url : `${cat.url}?p=${page}`;
      try {
        const res = await axios.get(pageUrl, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
          timeout: 15000,
        });

        if (res.status !== 200 || typeof res.data !== 'string') break;
        const $ = cheerio.load(res.data);

        const pageLinks: string[] = [];
        $('a.product-item-link, ol.products li a.product-item-link').each((_, el) => {
          const href = $(el).attr('href')?.split('#')[0]?.split('?')[0];
          if (
            href &&
            href.startsWith('https://www.shophive.com/') &&
            !href.includes('/checkout/') &&
            !href.includes('/customer/') &&
            !href.includes('/wishlist/') &&
            !href.includes('/contact')
          ) {
            pageLinks.push(href);
          }
        });

        let newCount = 0;
        for (const link of new Set(pageLinks)) {
          if (!seenUrls.has(link)) {
            seenUrls.add(link);
            candidates.push({ url: link, categorySlug: cat.categorySlug });
            newCount++;
          }
        }

        console.log(`[DISCOVER] ${pageUrl} -> ${pageLinks.length} links (${newCount} new)`);
        // Magento repeats the last page or has fewer than 16 items when exhausted
        if (pageLinks.length === 0 || (page > 1 && newCount === 0)) break;
        await sleep(1000);
      } catch (err: any) {
        console.warn(`[WARN] Category fetch failed ${pageUrl}: ${err.message}`);
        break;
      }
    }
  }

  console.log(`\nTotal new Shophive candidate PDPs discovered: ${candidates.length}\n`);

  let attempted = 0;
  let ingested = 0;
  let failed = 0;

  for (const cand of candidates) {
    if (currentCount >= TARGET_SHOPHIVE_OFFERS) {
      console.log(`\nTarget of ${TARGET_SHOPHIVE_OFFERS} Shophive offers reached (${currentCount})!`);
      break;
    }

    attempted++;
    if (attempted > 1) await sleep(1500);

    try {
      const res = await axios.get(cand.url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
        timeout: 15000,
        maxRedirects: 5,
      });

      if (res.status !== 200 || typeof res.data !== 'string') {
        failed++;
        continue;
      }

      const finalUrl: string = res.request?.res?.responseUrl || cand.url;
      const extracted = scraper.extractProductFromHtml(res.data, finalUrl, cand.categorySlug);
      if (!extracted) {
        failed++;
        continue;
      }

      const valid = (scraper as any).validateProduct(extracted);
      if (!valid) {
        failed++;
        continue;
      }

      const outcome = await ingestWithEnrichment({
        supabase,
        ingestion,
        scraped: valid,
        storeId: store.id,
        meta,
        hintCategorySlug: cand.categorySlug,
      });

      if (outcome.ok) {
        ingested++;
        if (ingested % 10 === 0 || outcome.action === 'inserted_product') {
          currentCount = await getStoreOfferCount(supabase, store.id);
        }
        console.log(`  [${ingested}] [${outcome.action}] ${valid.name.slice(0, 50)} @ Rs. ${valid.price.toLocaleString()} (total~${currentCount})`);
      } else {
        failed++;
        console.log(`  [SKIP] ${valid.name.slice(0, 45)} -> ${outcome.action}`);
      }
    } catch (err: any) {
      failed++;
      console.warn(`  [ERR] ${cand.url}: ${err.message}`);
    }
  }

  const finalCount = await getStoreOfferCount(supabase, store.id);
  console.log('\n-----------------------------------------------------------------');
  console.log(`Shophive Summary: attempted=${attempted}, ingested=${ingested}, skipped=${failed}, total_offers=${finalCount}`);
  console.log('-----------------------------------------------------------------\n');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
