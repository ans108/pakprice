/**
 * Increment 8B — Phase 2: Deep Catalog Ingestion for PriceOye
 * Target: >= 450+ total verified offers for priceoye in prices table
 *
 * Crawls paginated live category pages across smartphones, watches, earbuds,
 * tablets, laptops, power banks, speakers, and groomers, fetches each PDP cleanly
 * with 1,500ms polite delay, extracts specs & JSON-LD with PriceOyeScraper,
 * and persists via PriceIngestionService (PriceValidator + variant isolation).
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';
import { PriceOyeScraper } from '../apps/scraper/src/scrapers/stores/PriceOyeScraper';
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

const TARGET_PRICEOYE_OFFERS = parseInt(process.env.PRICEOYE_TARGET || '450', 10);

const CATEGORIES: Array<{ baseUrl: string; maxPages: number; categorySlug: string }> = [
  { baseUrl: 'https://priceoye.pk/mobiles', maxPages: 6, categorySlug: 'mobiles' },
  { baseUrl: 'https://priceoye.pk/smart-watches', maxPages: 4, categorySlug: 'smart-watches' },
  { baseUrl: 'https://priceoye.pk/wireless-earbuds', maxPages: 4, categorySlug: 'headphones-audio' },
  { baseUrl: 'https://priceoye.pk/tablets', maxPages: 3, categorySlug: 'tablets' },
  { baseUrl: 'https://priceoye.pk/laptops', maxPages: 4, categorySlug: 'laptops' },
  { baseUrl: 'https://priceoye.pk/power-banks', maxPages: 3, categorySlug: 'computer-accessories' },
  { baseUrl: 'https://priceoye.pk/bluetooth-speakers', maxPages: 3, categorySlug: 'headphones-audio' },
  { baseUrl: 'https://priceoye.pk/trimmers-shaver', maxPages: 3, categorySlug: 'electronics' },
];

async function run() {
  console.log('=================================================================');
  console.log('  INCREMENT 8B — PHASE 2: PRICEOYE DEEP CATALOG INGESTION');
  console.log('=================================================================\n');

  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  const { data: store, error: sErr } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', 'priceoye')
    .single();

  if (sErr || !store) throw new Error(`PriceOye store not found: ${sErr?.message}`);

  const meta = await loadCatalogMeta(supabase);
  const existingUrls = await getExistingStoreOfferUrls(supabase, store.id);
  let currentCount = await getStoreOfferCount(supabase, store.id);

  console.log(`Starting PriceOye offers: ${currentCount} | Target: ${TARGET_PRICEOYE_OFFERS}\n`);

  const scraper = new PriceOyeScraper();
  const ingestion = new PriceIngestionService();

  const discoveredLinks: Array<{ url: string; categorySlug: string }> = [];
  const seenCandidateUrls = new Set<string>(existingUrls);

  for (const cat of CATEGORIES) {
    if (discoveredLinks.length >= (TARGET_PRICEOYE_OFFERS - currentCount) + 180 && currentCount < TARGET_PRICEOYE_OFFERS) {
      // Collect enough buffer links cleanly without over-crawling unnecessary pages
      break;
    }

    for (let page = 1; page <= cat.maxPages; page++) {
      const pageUrl = page === 1 ? cat.baseUrl : `${cat.baseUrl}?page=${page}`;
      try {
        const res = await axios.get(pageUrl, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
          timeout: 15000,
        });

        if (res.status !== 200 || typeof res.data !== 'string') break;

        const $ = cheerio.load(res.data);
        const pageLinks: string[] = [];
        $('.productBox a, .product-list a, .product-card a').each((_, el) => {
          const href = $(el).attr('href');
          if (!href) return;
          const full = href.startsWith('http') ? href.split('?')[0] : `https://priceoye.pk${href.split('?')[0]}`;
          if (full.startsWith('https://priceoye.pk/') && !full.includes('/search')) {
            pageLinks.push(full);
          }
        });

        let newOnPage = 0;
        for (const link of new Set(pageLinks)) {
          if (!seenCandidateUrls.has(link)) {
            seenCandidateUrls.add(link);
            discoveredLinks.push({ url: link, categorySlug: cat.categorySlug });
            newOnPage++;
          }
        }

        console.log(`[DISCOVER] ${pageUrl} -> ${pageLinks.length} links (${newOnPage} new candidates)`);
        if (newOnPage === 0 && pageLinks.length === 0) break;
        await sleep(1000);
      } catch (err: any) {
        console.warn(`[WARN] Category fetch failed ${pageUrl}: ${err.message}`);
        break;
      }
    }
  }

  console.log(`\nTotal new PriceOye candidate PDPs discovered: ${discoveredLinks.length}\n`);

  let attempted = 0;
  let ingested = 0;
  let failed = 0;

  for (const item of discoveredLinks) {
    if (currentCount >= TARGET_PRICEOYE_OFFERS) {
      console.log(`\nTarget of ${TARGET_PRICEOYE_OFFERS} PriceOye offers reached (${currentCount})!`);
      break;
    }

    attempted++;
    if (attempted > 1) await sleep(1500);

    try {
      const res = await axios.get(item.url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
        timeout: 15000,
        maxRedirects: 5,
      });

      if (res.status !== 200 || typeof res.data !== 'string') {
        failed++;
        continue;
      }

      const finalUrl: string = res.request?.res?.responseUrl || item.url;
      const extracted = scraper.extractProductFromHtml(res.data, finalUrl);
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
        hintCategorySlug: item.categorySlug,
      });

      if (outcome.ok) {
        ingested++;
        if (outcome.action === 'inserted_product' || outcome.action === 'inserted_variant' || ingested % 10 === 0) {
          currentCount = await getStoreOfferCount(supabase, store.id);
        } else {
          // Re-check periodically in case existing offer updated vs new
        }
        console.log(`  [${ingested}] [${outcome.action}] ${valid.name.slice(0, 50)} @ Rs. ${valid.price.toLocaleString()} (total~${currentCount})`);
      } else {
        failed++;
        console.log(`  [SKIP] ${valid.name.slice(0, 45)} -> ${outcome.action}`);
      }
    } catch (err: any) {
      failed++;
      console.warn(`  [ERR] ${item.url}: ${err.message}`);
    }
  }

  const finalCount = await getStoreOfferCount(supabase, store.id);
  console.log('\n-----------------------------------------------------------------');
  console.log(`PriceOye Summary: attempted=${attempted}, ingested=${ingested}, skipped=${failed}, total_offers=${finalCount}`);
  console.log('-----------------------------------------------------------------\n');
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
