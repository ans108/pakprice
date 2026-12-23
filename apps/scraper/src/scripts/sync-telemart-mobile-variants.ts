/**
 * Telemart Multi-Storage Mobile & Tablet Variant Sync
 *
 * Mirrors PriceOye's Increment 10B multi-variant backfill for Telemart Shopify
 * mobiles/tablets: groups color variants by canonical (ramGb, storageGb) tier
 * (`inStock = anyVariantInTierAvailable`, lowest in-stock price or lowest OOS
 * price when all colors in that tier are sold out) and ingests EVERY missing
 * storage tier into Supabase via PriceIngestionService.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/sync-telemart-mobile-variants.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/sync-telemart-mobile-variants.ts --apply
 *   npx tsx apps/scraper/src/scripts/sync-telemart-mobile-variants.ts --apply --handles=samsung-galaxy-s26-ultra-dual-sim-with-official-warranty
 */

import dotenv from 'dotenv';
import path from 'path';
import { extractShopifyPrimaryImageUrl } from '@pakprice/shared';
import { TelemartScraper } from '../scrapers/stores/TelemartScraper';
import { PriceIngestionService } from '../services/PriceIngestionService';
import { delay } from '../utils/scraperUtils';
import { fetchWithBackoff, measureDbStorage } from './crawl-checkpoint';
import {
  BULK_BROWSER_USER_AGENT,
  createBulkSupabaseClient,
  extractTelemartHandleAndVariant,
  finalizeBulkRun,
} from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const STORAGE_ABORT_MB = 440;
const COLLECTIONS: ReadonlyArray<{ handle: string; categoryHint: string; maxPages: number }> = [
  { handle: 'smart-phones', categoryHint: 'mobiles', maxPages: 12 },
  { handle: 'tablets', categoryHint: 'tablets', maxPages: 6 },
];

function parseHandlesArg(argv: string[]): string[] {
  const handles: string[] = [];
  for (const a of argv) {
    if (a.startsWith('--handles=')) {
      handles.push(
        ...a
          .slice('--handles='.length)
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      );
    }
  }
  return Array.from(new Set(handles));
}

async function fetchExistingTelemartMobileHandles(
  supabase: any,
  storeId: string
): Promise<Set<string>> {
  const { data: cats } = await supabase.from('categories').select('id, slug').in('slug', ['mobiles', 'tablets']);
  const catIds = (cats || []).map((c: any) => c.id);
  const handles = new Set<string>();
  if (catIds.length === 0) return handles;

  // Page through prices for telemart joined via product_variants -> products
  let lastId: string | null = null;
  while (true) {
    let q = supabase
      .from('prices')
      .select('id, product_url, product_variants!inner(product_id, products!inner(category_id, is_active))')
      .eq('store_id', storeId)
      .in('product_variants.products.category_id', catIds)
      .eq('product_variants.products.is_active', true)
      .order('id', { ascending: true })
      .limit(1000);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) throw new Error(`fetchExistingTelemartMobileHandles failed: ${error.message}`);
    const batch = data || [];
    for (const row of batch) {
      const { handle } = extractTelemartHandleAndVariant(String(row.product_url || ''));
      if (handle) handles.add(handle);
    }
    if (batch.length < 1000) break;
    lastId = batch[batch.length - 1].id;
  }
  return handles;
}

async function run() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply;
  const cliHandles = parseHandlesArg(process.argv.slice(2));
  const supabase = createBulkSupabaseClient();
  const scraper = new TelemartScraper();
  const ingestion = new PriceIngestionService();

  const { data: storeRow, error: storeErr } = await supabase
    .from('stores')
    .select('id')
    .eq('slug', 'telemart')
    .single();
  if (storeErr || !storeRow?.id) throw new Error(`Telemart store not found: ${storeErr?.message}`);
  const storeId: string = storeRow.id;

  const storageBefore = await measureDbStorage(supabase);
  console.log(
    `=== Telemart Multi-Storage Mobile/Tablet Sync | mode=${apply ? 'APPLY' : 'DRY-RUN'} | db=${storageBefore?.databaseMb ?? 'n/a'} MB ===`
  );
  if (apply && storageBefore && storageBefore.databaseMb >= STORAGE_ABORT_MB) {
    throw new Error(`Aborting: DB size ${storageBefore.databaseMb} MB >= ${STORAGE_ABORT_MB} MB guardrail`);
  }

  let activeOrigin = 'https://www.telex.pk';
  const discoveredProducts = new Map<string, { raw: any; pricesInMinorUnits: boolean; categoryHint: string }>();

  if (cliHandles.length > 0) {
    for (const handle of cliHandles) {
      const url = `${activeOrigin}/products/${handle}.js`;
      try {
        const res = await fetchWithBackoff<any>(url, {
          headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/json' },
          timeout: 15000,
          maxRetries: 4,
          baseBackoffMs: 2500,
        });
        if (res.data && res.data.title) {
          discoveredProducts.set(handle, {
            raw: res.data,
            pricesInMinorUnits: true,
            categoryHint: 'mobiles',
          });
        }
        await delay(1200);
      } catch (err: any) {
        console.warn(`[Telemart Sync] Failed fetching .js for ${handle}: ${err?.message || err}`);
      }
    }
  } else {
    // 1. Pull smart-phones & tablets collections (bulk 250/page — minimal HTTP footprint)
    for (const col of COLLECTIONS) {
      for (let page = 1; page <= col.maxPages; page++) {
        const apiUrl = `${activeOrigin}/collections/${col.handle}/products.json?limit=250&page=${page}`;
        try {
          const res = await fetchWithBackoff<{ products?: any[] }>(apiUrl, {
            headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/json' },
            timeout: 20000,
            maxRetries: 4,
            baseBackoffMs: 5000,
          });
          try {
            const finalUrl = res.request?.res?.responseUrl || '';
            if (finalUrl) activeOrigin = new URL(finalUrl).origin;
          } catch {}
          const items = Array.isArray(res.data?.products) ? res.data.products : [];
          if (items.length === 0) break;
          for (const raw of items) {
            if (!raw || raw.published_at === null) continue;
            const handle = String(raw.handle || '').toLowerCase().trim();
            if (!handle) continue;
            if (!discoveredProducts.has(handle)) {
              discoveredProducts.set(handle, {
                raw,
                pricesInMinorUnits: false,
                categoryHint: col.categoryHint,
              });
            }
          }
          console.log(`  [Collection ${col.handle}] page=${page}, items=${items.length}, totalUnique=${discoveredProducts.size}`);
          if (items.length < 250) break;
          await delay(2500);
        } catch (err: any) {
          console.warn(`[Telemart Sync] Collection ${col.handle} p${page} stopped: ${err?.message || err}`);
          break;
        }
      }
    }

    // 2. Fallback to paginated catalog /products.json?limit=250 if collections were empty/rate-limited
    if (discoveredProducts.size === 0) {
      for (const fallbackOrigin of ['https://www.telemart.pk', 'https://www.telex.pk']) {
        console.log(`[Telemart Sync] Falling back to ${fallbackOrigin}/products.json bulk scan...`);
        for (let page = 1; page <= 20; page++) {
          try {
            const res = await fetchWithBackoff<{ products?: any[] }>(
              `${fallbackOrigin}/products.json?limit=250&page=${page}`,
              {
                headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/json' },
                timeout: 20000,
                maxRetries: 3,
                baseBackoffMs: 5000,
              }
            );
            try {
              const finalUrl = res.request?.res?.responseUrl || '';
              if (finalUrl) activeOrigin = new URL(finalUrl).origin;
            } catch {}
            const items = Array.isArray(res.data?.products) ? res.data.products : [];
            if (items.length === 0) break;
            for (const raw of items) {
              if (!raw || raw.published_at === null) continue;
              const pType = String(raw.product_type || '').toLowerCase();
              const isMob = /\b(?:smart\s*phones?|mobiles?|tablets?|ipads?|handsets?)\b/.test(pType) ||
                /\b(?:iphone|galaxy\s*[aszmfe]\d|samsung\s+[aszmfe]\d|redmi|poco|infinix|tecno|vivo|oppo|realme|honor|oneplus|pixel|itel|ipad)\b/i.test(String(raw.title || ''));
              if (!isMob) continue;
              const handle = String(raw.handle || '').toLowerCase().trim();
              if (!handle || discoveredProducts.has(handle)) continue;
              discoveredProducts.set(handle, {
                raw,
                pricesInMinorUnits: false,
                categoryHint: /\b(?:tablet|ipad|tab\s)/i.test(String(raw.title || '')) ? 'tablets' : 'mobiles',
              });
            }
            if (items.length < 250) break;
            await delay(2500);
          } catch (err: any) {
            console.warn(`[Telemart Sync] ${fallbackOrigin} p${page} stopped: ${err?.message || err}`);
            break;
          }
        }
        if (discoveredProducts.size > 0) break;
      }
    }

    // 3. Ensure any missing DB multi-storage mobile handles can be queried politely via .js
    if (!process.argv.includes('--skip-js')) {
      const dbHandles = await fetchExistingTelemartMobileHandles(supabase, storeId);
      const missingHandles = Array.from(dbHandles).filter((h) => !discoveredProducts.has(h));
      console.log(`DB Telemart mobile/tablet handles: ${dbHandles.size} | Not in collections: ${missingHandles.length}`);

      const toEnrichViaJs: Array<{ handle: string; categoryHint: string }> = [];
      for (const [handle, entry] of discoveredProducts.entries()) {
        const variants: any[] = Array.isArray(entry.raw?.variants) ? entry.raw.variants : [];
        if (variants.length < 2) continue;
        if (!variants.some((v) => typeof v?.available === 'boolean')) {
          toEnrichViaJs.push({ handle, categoryHint: entry.categoryHint });
        }
      }
      for (const h of missingHandles.slice(0, 40)) {
        toEnrichViaJs.push({ handle: h, categoryHint: 'mobiles' });
      }
      console.log(`Handles needing .js availability enrichment / lookup: ${toEnrichViaJs.length} (capped at 60)`);

      for (const item of toEnrichViaJs.slice(0, 60)) {
        const url = `${activeOrigin}/products/${item.handle}.js`;
        try {
          const res = await fetchWithBackoff<any>(url, {
            headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'application/json' },
            timeout: 15000,
            maxRetries: 2,
            baseBackoffMs: 5000,
          });
          if (res.data && res.data.title) {
            discoveredProducts.set(item.handle, {
              raw: res.data,
              pricesInMinorUnits: true,
              categoryHint: item.categoryHint,
            });
          }
          await delay(2500);
        } catch (err: any) {
          if (err?.response?.status === 404) continue;
          console.warn(`[Telemart Sync] .js fetch skipped for ${item.handle}: ${err?.message || err}`);
          if (err?.response?.status === 429) {
            console.warn('[Telemart Sync] Hit 429 on .js enrichment; stopping .js loop cleanly to preserve IP goodwill.');
            break;
          }
        }
      }
    }
  }

  let multiTierProducts = 0;
  let tiersEvaluated = 0;
  let insertedVariant = 0;
  let insertedProduct = 0;
  let updatedPrice = 0;
  let rejected = 0;
  let errors = 0;

  for (const [handle, entry] of discoveredProducts.entries()) {
    const tiers = scraper.extractAllVariantsFromShopifyProduct(entry.raw, activeOrigin, {
      pricesInMinorUnits: entry.pricesInMinorUnits,
    });
    if (tiers.length < 2) continue;
    multiTierProducts++;

    const shopifyImg = extractShopifyPrimaryImageUrl(entry.raw);
    console.log(
      `  [Multi-Tier] ${handle} -> ${tiers.length} tiers: ${tiers
        .map((t) => `${t.ramGb ?? '?'}GB/${t.storageGb ?? '?'}GB Rs.${t.price} (${t.inStock ? 'In Stock' : 'Out of Stock'})`)
        .join(' | ')}`
    );

    for (const tier of tiers) {
      tiersEvaluated++;
      if (shopifyImg) tier.imageUrl = shopifyImg;
      const validated = (scraper as any).validateProduct(tier);
      if (!validated) {
        rejected++;
        continue;
      }
      try {
        const res = await ingestion.ingest(validated, storeId, dryRun, {
          allowCreate: true,
          categorySlugHint: entry.categoryHint,
        });
        if (res.action === 'inserted_variant') insertedVariant++;
        else if (res.action === 'inserted_product') insertedProduct++;
        else if (res.action === 'updated_price' || res.action === 'validation_corrected') updatedPrice++;
        else if (res.action === 'dry_run_new') insertedVariant++;
        else if (res.action === 'dry_run_matched') updatedPrice++;
        else {
          rejected++;
          console.log(`    [Skip ${res.action}] ${tier.name}: ${res.reason || ''}`);
        }
      } catch (err: any) {
        errors++;
        console.warn(`    [Error] ${tier.name}: ${err?.message || err}`);
      }
    }
  }

  let storageAfter: typeof storageBefore | null = storageBefore;
  if (apply && (insertedVariant > 0 || insertedProduct > 0 || updatedPrice > 0)) {
    storageAfter = await finalizeBulkRun(supabase, 'Telemart Multi-Storage Sync');
  }

  console.log('\n=== Telemart Multi-Storage Sync Summary ===');
  console.log(
    JSON.stringify(
      {
        mode: apply ? 'APPLY' : 'DRY-RUN',
        productsScanned: discoveredProducts.size,
        multiTierProducts,
        tiersEvaluated,
        insertedProduct,
        insertedVariant,
        updatedPrice,
        rejected,
        errors,
        databaseMb: storageAfter?.databaseMb ?? null,
      },
      null,
      2
    )
  );
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Telemart Multi-Storage Sync Fatal]', err);
    process.exit(1);
  });
