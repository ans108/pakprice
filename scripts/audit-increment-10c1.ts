/**
 * Increment 10C.1 — Phase 3: Live Verification, 25-URL Store Spot-Check & DB/API Audit
 *
 * Verifies:
 *   1. Priority Check 1: QCY T13 Pro Anc Wireless Earbuds (PriceOye) -> in_stock = false
 *   2. Priority Check 2: QCY T13 ANC True Bluetooth Wireless Earbuds (Telemart) -> dead 404 purged (0 rows) or live 200
 *   3. 25-URL Live Spot-Check: 5 random `in_stock = true` offers per store across all 5 core stores
 *      checking HTTP 200, !isSoft404Html, and live inStock === true (0 dead 404s, 0 false In Stock)
 *   4. Global SQL invariants (0 duplicate `(variant_id, store_id)`, 0 active 0-offer variants/products)
 *   5. Express API search sync verification
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import axios from 'axios';
import {
  extractPriceOyeVariantsFromDataPrices,
  inspectPriceOyePageStatus,
  isSoft404Html,
  matchPriceOyeVariantOffer,
} from '@pakprice/shared';
import app from '../apps/api/src/app';
import { ShophiveScraper } from '../apps/scraper/src/scrapers/stores/ShophiveScraper';
import { NaheedScraper } from '../apps/scraper/src/scrapers/stores/NaheedScraper';
import { TelemartScraper } from '../apps/scraper/src/scrapers/stores/TelemartScraper';
import { AlFatahScraper } from '../apps/scraper/src/scrapers/stores/AlFatahScraper';
import { measureDbStorage } from '../apps/scraper/src/scripts/crawl-checkpoint';
import { BULK_BROWSER_USER_AGENT, createBulkSupabaseClient } from '../apps/scraper/src/utils/bulkRefreshHelpers';
import { delay } from '../apps/scraper/src/utils/scraperUtils';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const CORE_STORES = ['priceoye', 'telemart', 'shophive', 'naheed', 'al-fatah'] as const;

async function fetchAllKeyset<T extends { id: string }>(
  supabase: any,
  table: string,
  cols: string,
  filterFn?: (q: any) => any
): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  let lastId: string | null = null;
  while (true) {
    let q = supabase.from(table).select(cols).order('id', { ascending: true }).limit(PAGE);
    if (filterFn) q = filterFn(q);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) throw new Error(`fetchAllKeyset(${table}) failed: ${error.message}`);
    const rows = (data as T[]) || [];
    out.push(...rows);
    if (rows.length < PAGE) break;
    lastId = rows[rows.length - 1].id;
  }
  return out;
}

let pwBrowser: any = null;
const pwPagesByOrigin = new Map<string, any>();

function normalizeBrowserOriginAndPath(rawUrl: string): { origin: string; pathAndQuery: string } {
  const u = new URL(rawUrl);
  let origin = u.origin;
  if (/(^|\.)(telemart|telex)\.pk$/i.test(u.hostname)) {
    origin = 'https://www.telex.pk';
  } else if (/(^|\.)alfatah\.com\.pk$/i.test(u.hostname)) {
    origin = 'https://alfatah.com.pk';
  }
  return { origin, pathAndQuery: `${u.pathname}${u.search}` || '/' };
}

async function fetchViaBrowserSession(url: string): Promise<{ status: number; finalUrl: string; html: string }> {
  const { origin, pathAndQuery } = normalizeBrowserOriginAndPath(url);
  if (!pwBrowser) {
    const pw = await import('playwright');
    pwBrowser = await pw.chromium.launch({ headless: true });
  }
  let page = pwPagesByOrigin.get(origin);
  if (!page) {
    const ctx = await pwBrowser.newContext({ userAgent: BULK_BROWSER_USER_AGENT });
    page = await ctx.newPage();
    await page.route('**/*', (r: any) =>
      ['image', 'stylesheet', 'font', 'media', 'script'].includes(r.request().resourceType())
        ? r.abort()
        : r.continue()
    );
    await page.goto(`${origin}/robots.txt`, { waitUntil: 'domcontentloaded', timeout: 25000 });
    pwPagesByOrigin.set(origin, page);
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const res: { status: number; url: string; html: string } = await page.evaluate(
      async ({ targetPath, baseOrigin }: { targetPath: string; baseOrigin: string }) => {
        try {
          const sig =
            typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
              ? AbortSignal.timeout(12000)
              : undefined;
          const r = await fetch(targetPath, { method: 'GET', redirect: 'follow', signal: sig });
          const html = await r.text();
          const finalUrl = r.url || `${baseOrigin}${targetPath}`;
          return { status: r.status, url: finalUrl, html };
        } catch {
          return { status: 0, url: `${baseOrigin}${targetPath}`, html: '' };
        }
      },
      { targetPath: pathAndQuery, baseOrigin: origin }
    );
    if ((res.status === 429 || res.status === 0) && attempt === 0) {
      await delay(5000);
      continue;
    }
    if (res.status === 0) {
      const ctx2 = await pwBrowser.newContext({ userAgent: BULK_BROWSER_USER_AGENT });
      const p2 = await ctx2.newPage();
      try {
        await p2.route('**/*', (r: any) =>
          ['image', 'stylesheet', 'font', 'media', 'script'].includes(r.request().resourceType())
            ? r.abort()
            : r.continue()
        );
        const nav = await p2.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        return {
          status: nav?.status() ?? 0,
          finalUrl: p2.url() || url,
          html: await p2.content(),
        };
      } catch {
        return { status: 0, finalUrl: url, html: '' };
      } finally {
        await ctx2.close().catch(() => {});
      }
    }
    return { status: res.status, finalUrl: res.url, html: res.html };
  }
  return { status: 429, finalUrl: url, html: '' };
}

async function closeBrowserSession(): Promise<void> {
  pwPagesByOrigin.clear();
  if (pwBrowser) {
    try {
      await pwBrowser.close();
    } catch {}
    pwBrowser = null;
  }
}

async function fetchLiveWithBackoff(
  url: string,
  opts?: { preferBrowser?: boolean }
): Promise<{ status: number; finalUrl: string; html: string }> {
  if (opts?.preferBrowser || /(telemart|telex)\.pk/i.test(url)) {
    return fetchViaBrowserSession(url);
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await axios.get<string>(url, {
      headers: { 'User-Agent': BULK_BROWSER_USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
      maxRedirects: 5,
      timeout: 20000,
      validateStatus: () => true,
    });
    if (res.status === 429) {
      if (attempt >= 1) {
        return fetchViaBrowserSession(url);
      }
      const ra = Number(res.headers?.['retry-after'] || 0);
      await delay(ra > 0 ? Math.min(ra * 1000 + 500, 15000) : 3000 * (attempt + 1));
      continue;
    }
    return {
      status: res.status,
      finalUrl: String((res.request as any)?.res?.responseUrl || url),
      html: typeof res.data === 'string' ? res.data : '',
    };
  }
  return { status: 429, finalUrl: url, html: '' };
}

async function main() {
  console.log('=== Increment 10C.1 Live Verification & 25-URL Spot-Check Audit ===\n');
  const supabase = createBulkSupabaseClient();

  const summaryPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/phase2-10c1-summary.json');
  if (fs.existsSync(summaryPath)) {
    console.log('Phase 2 Summary loaded from:', summaryPath);
  }

  const dbStats = await measureDbStorage(supabase);
  console.log('DB Storage Stats:', {
    databaseMb: dbStats.databaseMb,
    quotaMb: dbStats.quotaMb,
    pctOfQuota: dbStats.pctOfQuota,
    tableCounts: dbStats.tableCounts,
  });
  assert.ok(dbStats.databaseMb < 440, `DB storage ${dbStats.databaseMb} MB >= 440 MB limit`);

  const { data: stores } = await supabase.from('stores').select('id, slug').in('slug', [...CORE_STORES]);
  const storeIdBySlug = new Map((stores || []).map((s: any) => [s.slug, s.id]));

  // Final per-store stock counts
  const storeStockCounts: Record<string, { inStockTrue: number; inStockFalse: number; total: number }> = {};
  for (const slug of CORE_STORES) {
    const sid = storeIdBySlug.get(slug);
    if (!sid) continue;
    const [{ count: t }, { count: f }] = await Promise.all([
      supabase.from('prices').select('id', { count: 'exact', head: true }).eq('store_id', sid).eq('in_stock', true),
      supabase.from('prices').select('id', { count: 'exact', head: true }).eq('store_id', sid).eq('in_stock', false),
    ]);
    storeStockCounts[slug] = { inStockTrue: t ?? 0, inStockFalse: f ?? 0, total: (t ?? 0) + (f ?? 0) };
  }
  console.log('\nPer-Store Final Verified Offers:', storeStockCounts);

  // Priority Check 1: QCY T13 Pro Anc Wireless Earbuds (PriceOye -> in_stock=false)
  const { data: qcyProRows } = await supabase
    .from('prices')
    .select('id, price, in_stock, product_url, last_scraped_at')
    .ilike('product_url', '%qcy-t13-pro-anc-wireless-earbuds%')
    .eq('store_id', storeIdBySlug.get('priceoye'));
  console.log('\nPriority Check 1 — PriceOye QCY T13 Pro Anc Wireless Earbuds:', qcyProRows);
  assert.ok((qcyProRows || []).length >= 1, 'Expected PriceOye QCY T13 Pro Anc Wireless Earbuds offer row to exist');
  assert.equal(qcyProRows![0].in_stock, false, 'Expected PriceOye QCY T13 Pro Anc Wireless Earbuds in_stock=false');

  // Priority Check 2: QCY T13 ANC True Bluetooth Wireless Earbuds (Telemart 404 purged cleanly)
  const { data: qcyTmDeadRows } = await supabase
    .from('prices')
    .select('id, price, in_stock, product_url')
    .ilike('product_url', '%qcy-t13-anc-true-bluetooth-wireless-earbuds%');
  console.log('\nPriority Check 2 — Telemart dead 404 URL remaining rows:', qcyTmDeadRows);
  assert.equal((qcyTmDeadRows || []).length, 0, 'Expected dead Telemart 404 URL qcy-t13-anc-true-bluetooth-wireless-earbuds to be purged (0 rows)');

  // 25-URL Live Spot-Check (5 random in_stock=true offers per store across all 5 core stores)
  console.log('\n=== 25-URL Live Spot-Check (5 random in_stock=true per store) ===');
  const shParser = new ShophiveScraper();
  const nhParser = new NaheedScraper();
  const tmParser = new TelemartScraper();
  const afParser = new AlFatahScraper();

  let spotTotal = 0;
  let spotPassed = 0;
  const spotFailures: any[] = [];

  for (const slug of CORE_STORES) {
    const sid = storeIdBySlug.get(slug);
    const totalInStock = storeStockCounts[slug]?.inStockTrue || 0;
    const maxOffset = Math.max(0, totalInStock - 40);
    const randOffset = maxOffset > 0 ? Math.floor(Math.random() * maxOffset) : 0;

    const { data: pool } = await supabase
      .from('prices')
      .select('id, price, in_stock, product_url, product_variants!inner(ram_gb, storage_gb)')
      .eq('store_id', sid)
      .eq('in_stock', true)
      .not('product_url', 'is', null)
      .range(randOffset, randOffset + 39);

    const shuffled = [...(pool || [])].sort(() => Math.random() - 0.5).slice(0, 5);
    for (const row of shuffled as any[]) {
      spotTotal++;
      if (slug === 'al-fatah') await delay(1000);
      if (slug === 'telemart') await delay(350);

      const url = slug === 'priceoye' ? String(row.product_url).split('?')[0] : String(row.product_url);
      const pv = Array.isArray(row.product_variants) ? row.product_variants[0] : row.product_variants;
      const live = await fetchLiveWithBackoff(url, { preferBrowser: slug === 'telemart' });
      const soft404 = isSoft404Html(live.html, live.finalUrl);

      let liveInStock = false;
      if (live.status === 200 && !soft404) {
        if (slug === 'priceoye') {
          const st = inspectPriceOyePageStatus(live.html);
          const dataOffers = extractPriceOyeVariantsFromDataPrices(live.html);
          if (dataOffers.length >= 2) {
            const m = matchPriceOyeVariantOffer(dataOffers, {
              ramGb: pv?.ram_gb ?? null,
              storageGb: pv?.storage_gb ?? null,
              productUrl: row.product_url,
            });
            liveInStock = Boolean(m?.inStock && !st.isDiscontinued && !st.ldOutOfStock);
          } else if (dataOffers.length === 1) {
            liveInStock = dataOffers[0].inStock && st.inStock;
          } else {
            liveInStock = st.inStock;
          }
        } else if (slug === 'telemart') {
          // Prefer Shopify Ajax .js check if available, fallback to HTML extractor
          const mHandle = String(live.finalUrl).match(/\/products\/([^/?#]+)/i);
          let jsStock: boolean | null = null;
          if (mHandle?.[1]) {
            await delay(300);
            const jsUrl = `${new URL(live.finalUrl).origin}/products/${mHandle[1]}.js`;
            const jsRes = await fetchLiveWithBackoff(jsUrl, { preferBrowser: true });
            if (jsRes.status === 200) {
              try {
                const parsed = JSON.parse(jsRes.html || '{}');
                jsStock = Array.isArray(parsed?.variants) && parsed.variants.some((v: any) => v?.available === true);
              } catch {}
            }
          }
          const ext = tmParser.extractFromHtml(live.html, live.finalUrl);
          liveInStock = jsStock !== null ? jsStock : Boolean(ext?.inStock);
        } else if (slug === 'al-fatah') {
          const ext = String(live.finalUrl).includes('/products/')
            ? tmParser.extractFromHtml(live.html, live.finalUrl)
            : afParser.extractProductFromHtml(live.html, live.finalUrl);
          liveInStock = Boolean(ext?.inStock);
        } else if (slug === 'shophive') {
          const ext = shParser.extractProductFromHtml(live.html, live.finalUrl, 'electronics');
          liveInStock = Boolean(ext?.inStock);
        } else if (slug === 'naheed') {
          const ext = nhParser.extractProductFromHtml(live.html, live.finalUrl, 'electronics');
          liveInStock = Boolean(ext?.inStock);
        }
      }

      const ok = live.status === 200 && !soft404 && liveInStock;
      if (ok) spotPassed++;
      else spotFailures.push({ slug, url: row.product_url, status: live.status, soft404, liveInStock });
      console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${slug} | HTTP ${live.status} | soft404=${soft404} | liveInStock=${liveInStock} | ${row.product_url}`);
    }
  }
  console.log(`Spot-Check Score: ${spotPassed}/${spotTotal}`);
  assert.equal(spotFailures.length, 0, `Spot-check failures: ${JSON.stringify(spotFailures)}`);

  // Global SQL invariants
  const [activeProds, activeVars, allPrices] = await Promise.all([
    fetchAllKeyset<{ id: string }>(supabase, 'products', 'id', (q) => q.eq('is_active', true)),
    fetchAllKeyset<{ id: string; product_id: string }>(supabase, 'product_variants', 'id, product_id', (q) => q.eq('is_active', true)),
    fetchAllKeyset<{ id: string; variant_id: string; store_id: string }>(supabase, 'prices', 'id, variant_id, store_id'),
  ]);

  const seenVarStore = new Set<string>();
  let dupVarStoreCount = 0;
  const priceVarIds = new Set<string>();
  for (const pr of allPrices) {
    priceVarIds.add(pr.variant_id);
    const k = `${pr.variant_id}::${pr.store_id}`;
    if (seenVarStore.has(k)) dupVarStoreCount++;
    seenVarStore.add(k);
  }
  const activeZeroOfferVars = activeVars.filter((v) => !priceVarIds.has(v.id)).length;
  const prodWithOffers = new Set(activeVars.filter((v) => priceVarIds.has(v.id)).map((v) => v.product_id));
  const activeZeroOfferProds = activeProds.filter((p) => !prodWithOffers.has(p.id)).length;

  console.log('\nGlobal SQL Invariants:', {
    activeProds: activeProds.length,
    activeVars: activeVars.length,
    totalPrices: allPrices.length,
    dupVarStoreCount,
    activeZeroOfferVars,
    activeZeroOfferProds,
  });
  assert.equal(dupVarStoreCount, 0);
  assert.equal(activeZeroOfferVars, 0);
  assert.equal(activeZeroOfferProds, 0);

  // Express API check
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const rQcyPro = await fetch(`${baseUrl}/api/v1/products?q=qcy+t13+pro+anc&limit=5`);
    assert.equal(rQcyPro.status, 200);
    const jQcyPro: any = await rQcyPro.json();
    console.log('\nAPI QCY T13 Pro ANC:', (jQcyPro.data || []).slice(0, 2).map((x: any) => ({ name: x.name, slug: x.slug, inStock: x.in_stock ?? x.inStock })));

    const rQcyAnc = await fetch(`${baseUrl}/api/v1/products?q=qcy+t13+anc+true+bluetooth&limit=5`);
    assert.equal(rQcyAnc.status, 200);
    const jQcyAnc: any = await rQcyAnc.json();
    const deadHits = (jQcyAnc.data || []).filter((x: any) => /qcy\s*t13\s*anc\s*true\s*bluetooth/i.test(x.name || ''));
    console.log('API QCY T13 ANC True Bluetooth hits:', deadHits.length);
    assert.equal(deadHits.length, 0, 'Expected deleted Telemart QCY T13 ANC product to be absent from API search');

    console.log('\nALL INCREMENT 10C.1 AUDIT CHECKS PASSED.');
  } finally {
    (server as any).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main()
  .finally(closeBrowserSession)
  .catch((err) => {
    console.error('[Audit 10C.1 Failed]', err);
    process.exit(1);
  });
