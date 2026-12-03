/**
 * Increment 9A — Phase 1: Diagnose 3 User-Reported Pre-Launch Cases
 * Checks live websites/APIs/sitemaps AND PakPrice Supabase DB without modifying anything.
 */

import path from 'path';
import dotenv from 'dotenv';
import * as cheerio from 'cheerio';
import { createClient } from '@supabase/supabase-js';
import { USER_AGENT } from './lib/ingest-helpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

async function fetchText(url: string, accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8') {
  let lastErr: any = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: accept,
          'Accept-Language': 'en-US,en;q=0.9',
        },
        redirect: 'follow',
        signal: controller.signal,
      });
      const text = await res.text();
      return { status: res.status, finalUrl: res.url, text };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, attempt * 1000));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function extractXmlLocs(xml: string): string[] {
  const locs: string[] = [];
  const re = /<loc>\s*(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const val = m[1].trim();
    if (val) locs.push(val);
  }
  return locs;
}

function extractJsonLdSummary($: cheerio.CheerioAPI) {
  const out: any[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const parsed = JSON.parse($(el).text() || '{}');
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item['@graph'] && Array.isArray(item['@graph'])) {
          out.push(...item['@graph'].filter((n: any) => String(n?.['@type'] || '').includes('Product')));
        } else if (String(item?.['@type'] || '').includes('Product')) {
          out.push(item);
        }
      }
    } catch {
      // ignore invalid json-ld
    }
  });
  return out;
}

async function queryDbByTerm(supabase: any, term: string, urlSub: string) {
  const { data: prods } = await supabase
    .from('products')
    .select(
      'id, name, slug, is_active, brand_id, category_id, product_variants(id, is_active, ram_gb, storage_gb, model_number, prices(id, price, in_stock, product_url, last_scraped_at, stores(slug, name)))'
    )
    .ilike('name', `%${term}%`)
    .limit(20);

  const { data: byUrl } = await supabase
    .from('prices')
    .select(
      'id, price, in_stock, product_url, stores(slug), product_variants(id, product_id, products(id, name, slug, is_active))'
    )
    .ilike('product_url', `%${urlSub}%`)
    .limit(20);

  const { data: fastRes, error: fastErr } = await supabase.rpc('search_products_fast', {
    p_query: term,
    p_store_slug: null,
    p_category_slug: null,
    p_brand_slug: null,
    p_min_price: null,
    p_max_price: null,
    p_in_stock_only: null,
    p_min_stores: null,
    p_sort: 'relevance',
    p_limit: 10,
    p_offset: 0,
  });

  return {
    productsByNameCount: (prods || []).length,
    productsByName: (prods || []).map((p: any) => ({
      id: p.id,
      name: p.name,
      slug: p.slug,
      is_active: p.is_active,
      variants: (p.product_variants || []).map((v: any) => ({
        id: v.id,
        ram_gb: v.ram_gb,
        storage_gb: v.storage_gb,
        model_number: v.model_number,
        offers: (v.prices || []).map((pr: any) => ({
          store: pr.stores?.slug,
          price: pr.price,
          in_stock: pr.in_stock,
          url: pr.product_url,
          last_scraped_at: pr.last_scraped_at,
        })),
      })),
    })),
    pricesByUrlCount: (byUrl || []).length,
    pricesByUrl: byUrl || [],
    searchProductsFastError: fastErr?.message || null,
    searchProductsFastCount: (fastRes || []).length,
    searchProductsFastFirstTotal: fastRes?.[0]?.total_count ?? 0,
    searchProductsFastIds: (fastRes || []).map((r: any) => r.product_id),
  };
}

async function main() {
  const supabase = createClient(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  console.log('=================================================================');
  console.log('INCREMENT 9A PHASE 1 — DIAGNOSTIC REPORT (READ-ONLY)');
  console.log('=================================================================\n');

  // Pre-fetch Al-Fatah product sitemaps once
  const alfatahIndex = await fetchText('https://www.alfatah.com.pk/sitemap_index.xml', 'application/xml,text/xml');
  const alfatahProductSitemaps = extractXmlLocs(alfatahIndex.text).filter((u) => u.includes('product-sitemap'));
  const alfatahSitemapUrls: string[] = [];
  for (const sm of alfatahProductSitemaps) {
    const res = await fetchText(sm, 'application/xml,text/xml');
    alfatahSitemapUrls.push(...extractXmlLocs(res.text));
  }

  // Case 1: 43s80 Haier LED
  console.log('--- CASE 1: 43s80 Haier LED ---');
  const afSearchHtml = await fetchText('https://www.alfatah.com.pk/?s=43s80&post_type=product');
  const $afS = cheerio.load(afSearchHtml.text);
  const afSearchMatches = $afS('li.product, .product-grid-item, .product-small, a[href*="/product/"]')
    .map((_, el) => ({
      href: $afS(el).find('a[href*="/product/"]').first().attr('href') || $afS(el).attr('href'),
      text: $afS(el).text().replace(/\s+/g, ' ').trim().slice(0, 140),
    }))
    .get()
    .filter((x) => x.href && /43s80/i.test(`${x.href} ${x.text}`));

  const afApi43s80 = await fetchText(
    'https://www.alfatah.com.pk/wp-json/wc/store/v1/products?search=43s80',
    'application/json'
  );
  let afApiItems: any[] = [];
  try {
    afApiItems = JSON.parse(afApi43s80.text);
  } catch {
    afApiItems = [];
  }
  const afSitemap43s80 = alfatahSitemapUrls.filter((u) => /43s80/i.test(u));

  const afCandidateUrls = Array.from(
    new Set([
      ...afSitemap43s80,
      ...afSearchMatches.map((m) => m.href).filter(Boolean) as string[],
      ...afApiItems.map((i) => i.permalink).filter(Boolean),
    ])
  );
  const afPdpDetails: any[] = [];
  for (const url of afCandidateUrls.slice(0, 3)) {
    const pdp = await fetchText(url);
    const $p = cheerio.load(pdp.text);
    const bdiPrices = $p('p.price bdi, .summary bdi, .price bdi, .woocommerce-Price-amount')
      .map((_, e) => $p(e).text().replace(/\s+/g, ' ').trim())
      .get()
      .slice(0, 8);
    const stockText = $p('.stock, .out-of-stock, .in-stock').first().text().trim();
    const jsonLd = extractJsonLdSummary($p);
    afPdpDetails.push({
      url,
      status: pdp.status,
      title: $p('h1.product_title, h1').first().text().trim(),
      bdiPrices,
      stockText,
      jsonLdOffers: jsonLd.map((n) => n.offers),
    });
  }

  console.log('Al-Fatah Woo Store API search=43s80:', {
    status: afApi43s80.status,
    count: afApiItems.length,
    items: afApiItems.map((i: any) => ({
      id: i.id,
      name: i.name,
      type: i.type,
      slug: i.slug,
      permalink: i.permalink,
      is_in_stock: i.is_in_stock,
      prices: i.prices,
      variationCount: Array.isArray(i.variations) ? i.variations.length : 0,
    })),
  });
  console.log('Al-Fatah Sitemaps checked:', alfatahProductSitemaps.length, 'Total URLs:', alfatahSitemapUrls.length);
  console.log('Al-Fatah Sitemap *43s80*:', afSitemap43s80);
  console.log('Al-Fatah Search HTML *43s80*:', afSearchMatches.slice(0, 5));
  console.log('Al-Fatah Live PDP inspection:', JSON.stringify(afPdpDetails, null, 2));
  console.log('PakPrice DB (%43s80%):', JSON.stringify(await queryDbByTerm(supabase, '43s80', '43s80'), null, 2));

  // Case 2: 43s51k TCL LED
  console.log('\n--- CASE 2: 43s51k TCL LED ---');
  const shSitemapIdx = await fetchText('https://www.shophive.com/sitemap.xml', 'application/xml,text/xml');
  const shIdxLocs = extractXmlLocs(shSitemapIdx.text);
  const shChildXmls = shIdxLocs.filter((u) => u.endsWith('.xml'));
  const shUrls: string[] = [];
  if (shChildXmls.length > 0) {
    for (const cm of shChildXmls) {
      const r = await fetchText(cm, 'application/xml,text/xml');
      shUrls.push(...extractXmlLocs(r.text));
    }
  } else {
    shUrls.push(...shIdxLocs);
  }
  const shSitemap43s51k = shUrls.filter((u) => /43s51k/i.test(u));

  const shSearch = await fetchText('https://www.shophive.com/catalogsearch/result/?q=43s51k');
  const $shS = cheerio.load(shSearch.text);
  const shSearchItems = $shS('li.product-item, .product-item-info')
    .map((_, el) => ({
      name: $shS(el).find('a.product-item-link').text().replace(/\s+/g, ' ').trim(),
      href: $shS(el).find('a.product-item-link').attr('href'),
      price: $shS(el).find('.price').first().text().trim(),
      dataPrice: $shS(el).find('[data-price-amount]').first().attr('data-price-amount'),
    }))
    .get();

  const shCandidateUrls = Array.from(
    new Set([...shSitemap43s51k, ...shSearchItems.map((i) => i.href).filter(Boolean) as string[]])
  );
  const shPdpDetails: any[] = [];
  for (const url of shCandidateUrls.slice(0, 3)) {
    const pdp = await fetchText(url);
    const $p = cheerio.load(pdp.text);
    const jsonLd = extractJsonLdSummary($p);
    shPdpDetails.push({
      url,
      status: pdp.status,
      title: $p('h1.page-title span, h1').first().text().trim(),
      dataPriceAmount: $p('[data-price-amount]').first().attr('data-price-amount'),
      priceBoxText: $p('.product-info-price .price, .price-wrapper .price').first().text().trim(),
      stockText: $p('.stock.available, .stock.unavailable').first().text().replace(/\s+/g, ' ').trim(),
      jsonLdOffers: jsonLd.map((n) => n.offers),
      hasConfigurable: pdp.text.includes('Magento_ConfigurableProduct'),
    });
  }

  const afApi43s51k = await fetchText(
    'https://www.alfatah.com.pk/wp-json/wc/store/v1/products?search=43s51k',
    'application/json'
  );
  console.log('Shophive Sitemaps child count:', shChildXmls.length, 'Total URLs:', shUrls.length);
  console.log('Shophive Sitemap *43s51k*:', shSitemap43s51k);
  console.log('Shophive Search *43s51k*:', shSearchItems);
  console.log('Shophive Live PDP inspection:', JSON.stringify(shPdpDetails, null, 2));
  console.log('Al-Fatah Store API search=43s51k:', afApi43s51k.status, afApi43s51k.text.slice(0, 500));
  console.log('PakPrice DB (%43s51k%):', JSON.stringify(await queryDbByTerm(supabase, '43s51k', '43s51k'), null, 2));

  // Case 3: Tab S11 Ultra (PriceOye + DB)
  console.log('\n--- CASE 3: Samsung Galaxy Tab S11 Ultra ---');
  const poSm = await fetchText('https://priceoye.pk/sitemap-product.xml', 'application/xml,text/xml');
  const poLocs = extractXmlLocs(poSm.text);
  const poTabUrls = poLocs.filter((u) => /tab[-_ ]?s11[-_ ]?ultra/i.test(u) || /s11[-_ ]?ultra/i.test(u));

  const poSearch = await fetchText('https://priceoye.pk/search?q=samsung+galaxy+tab+s11+ultra');
  const $poS = cheerio.load(poSearch.text);
  const poSearchLinks = $poS('a[href]')
    .map((_, el) => ({
      href: $poS(el).attr('href'),
      text: $poS(el).text().replace(/\s+/g, ' ').trim().slice(0, 120),
    }))
    .get()
    .filter((x) => x.href && /s11/i.test(`${x.href} ${x.text}`))
    .slice(0, 10);

  const poCandidateUrls = Array.from(
    new Set([
      ...poTabUrls,
      ...poSearchLinks
        .map((x) => (x.href!.startsWith('http') ? x.href! : `https://priceoye.pk${x.href}`))
        .filter((u) => u.includes('/tablets/') || u.includes('s11')),
    ])
  );
  const poPdpDetails: any[] = [];
  for (const url of poCandidateUrls.slice(0, 4)) {
    const pdp = await fetchText(url);
    const $p = cheerio.load(pdp.text);
    const jsonLd = extractJsonLdSummary($p);
    const summaryPrice = $p('.summary-price, .product-price, span.summary-price').first().text().trim();
    const rsMatches = (pdp.text.match(/Rs\.?\s*[0-9,]+/gi) || []).slice(0, 10);
    poPdpDetails.push({
      url,
      status: pdp.status,
      title: $p('h1').first().text().trim(),
      summaryPrice,
      stockText: $p('.stock-status, .out-of-stock, .po-btn, button').text().replace(/\s+/g, ' ').trim().slice(0, 200),
      rsMatches,
      jsonLdOffers: jsonLd.map((n) => n.offers),
    });
  }

  console.log('PriceOye Sitemap total URLs:', poLocs.length, '*s11-ultra* matches:', poTabUrls);
  console.log('PriceOye Search matches:', poSearchLinks);
  console.log('PriceOye Live PDP inspection:', JSON.stringify(poPdpDetails, null, 2));
  console.log(
    'PakPrice DB (%tab s11 ultra%):',
    JSON.stringify(await queryDbByTerm(supabase, 'tab s11 ultra', 'tab-s11-ultra'), null, 2)
  );
  console.log(
    'PakPrice DB (%s11% priceoye URLs):',
    JSON.stringify(await queryDbByTerm(supabase, 's11 ultra', 's11-ultra'), null, 2)
  );

  console.log('\n--- ROBOTS.TXT & SITEMAP DISCOVERY ---');
  for (const rUrl of [
    'https://www.shophive.com/robots.txt',
    'https://priceoye.pk/robots.txt',
    'https://www.telemart.pk/robots.txt',
    'https://www.alfatah.com.pk/robots.txt',
  ]) {
    try {
      const r = await fetchText(rUrl, 'text/plain');
      console.log(`ROBOTS ${rUrl} -> HTTP ${r.status}`);
      console.log(r.text.split('\n').filter((l) => /sitemap|disallow/i.test(l)).slice(0, 10).join('\n'));
    } catch (e: any) {
      console.log(`ROBOTS ${rUrl} -> ERR ${e.message}`);
    }
  }
}

main().catch((err) => {
  console.error('DIAGNOSTIC ERROR:', err);
  process.exit(1);
});
