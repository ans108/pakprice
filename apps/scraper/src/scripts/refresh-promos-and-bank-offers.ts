/**
 * Increment 13 — Part 2: Automated Daily Real Coupons & Bank Offers Scraper
 *
 * Strict Zero-Fabrication Rules:
 *   1. Purges all synthetic Jan 1, 2028 / Dec 31, 2027 seed rows (and fake codes).
 *   2. Fetches live public homepage/announcement/bank-discount pages across the
 *      5 core Pakistani stores (PriceOye, Telemart, Shophive, Naheed, Al-Fatah).
 *   3. Inserts/updates ONLY verbatim promo codes & bank card offers confirmed on
 *      HTTP 200 live pages, recording `source_url`, `last_verified_at`, `auto_scraped=true`,
 *      and deterministic `offer_hash`.
 *   4. Automatically marks previously `auto_scraped=true` offers `is_active=false`
 *      when no longer present on the store's live page or past `valid_until`.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/refresh-promos-and-bank-offers.ts
 *   npx tsx apps/scraper/src/scripts/refresh-promos-and-bank-offers.ts --dry-run
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import {
  extractVisibleTextSegments,
  extractPromoCodesFromText,
  extractBankOffersFromText,
  planAutoExpiryDeactivations,
  ParsedPromoCode,
  ParsedBankOffer,
} from '@pakprice/shared';
import { BULK_BROWSER_USER_AGENT, createBulkSupabaseClient } from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const FAKE_SEED_CODES = [
  'TMDEAL1000',
  'PO500',
  'APPFIRST',
  'SUPERTECH',
  'SHOPSAVE',
  'NAHEED10',
  'ONLINE1000',
  'HIVE500',
];

const STORE_PROMO_TARGETS: ReadonlyArray<{ storeSlug: string; urls: string[] }> = [
  {
    storeSlug: 'priceoye',
    urls: [
      'https://priceoye.pk/',
      'https://priceoye.pk/bank-discounts',
      'https://priceoye.pk/installments',
      'https://priceoye.pk/deals',
    ],
  },
  {
    storeSlug: 'naheed',
    urls: [
      'https://www.naheed.pk/',
      'https://www.naheed.pk/promotions',
      'https://www.naheed.pk/bank-offers',
    ],
  },
  {
    storeSlug: 'telemart',
    urls: [
      'https://www.telemart.pk/',
      'https://www.telemart.pk/pages/bank-discounts',
      'https://www.telemart.pk/pages/deals',
    ],
  },
  {
    storeSlug: 'al-fatah',
    urls: [
      'https://alfatah.com.pk/',
      'https://alfatah.com.pk/pages/promotions',
      'https://alfatah.com.pk/pages/bank-discounts',
    ],
  },
  {
    storeSlug: 'shophive',
    urls: [
      'https://www.shophive.com/',
      'https://www.shophive.com/deals',
      'https://www.shophive.com/bank-offers',
    ],
  },
];

async function fetchPageHtml(url: string): Promise<{ finalUrl: string; html: string } | null> {
  try {
    const res = await axios.get(url, {
      headers: {
        'User-Agent': BULK_BROWSER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      timeout: 15000,
      maxRedirects: 5,
      validateStatus: (s) => s >= 200 && s < 400,
    });
    if (res.status !== 200 || typeof res.data !== 'string' || res.data.length < 200) return null;
    const finalUrl = res.request?.res?.responseUrl || url;
    return { finalUrl, html: res.data };
  } catch {
    return null;
  }
}

async function purgeFakeSeeds(supabase: any, dryRun: boolean): Promise<{ couponsDeleted: number; bankOffersDeleted: number }> {
  const { data: allCoupons } = await supabase.from('coupons').select('id, code, valid_until');
  const fakeCouponIds = (allCoupons || [])
    .filter((c: any) => {
      const code = String(c.code || '').toUpperCase();
      const exp = c.valid_until ? new Date(c.valid_until).getTime() : 0;
      const cutoff = new Date('2027-12-31T00:00:00Z').getTime();
      return FAKE_SEED_CODES.includes(code) || (exp > 0 && exp >= cutoff);
    })
    .map((c: any) => c.id);

  const { data: allBanks } = await supabase.from('bank_offers').select('id, bank_name, valid_until');
  const cutoff = new Date('2027-12-31T00:00:00Z').getTime();
  const fakeBankIds = (allBanks || [])
    .filter((b: any) => b.valid_until && new Date(b.valid_until).getTime() >= cutoff)
    .map((b: any) => b.id);

  if (!dryRun) {
    if (fakeCouponIds.length > 0) {
      await supabase.from('coupons').delete().in('id', fakeCouponIds);
    }
    if (fakeBankIds.length > 0) {
      await supabase.from('bank_offers').delete().in('id', fakeBankIds);
    }
  }
  return { couponsDeleted: fakeCouponIds.length, bankOffersDeleted: fakeBankIds.length };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const supabase = createBulkSupabaseClient();
  const nowIso = new Date().toISOString();
  console.log(`=== Increment 13 Live Promos & Bank Offers Refresh | mode=${dryRun ? 'DRY-RUN' : 'APPLY'} ===\n`);

  // 1. Always purge fake Jan 1, 2028 / Dec 31, 2027 seed rows first
  const purged = await purgeFakeSeeds(supabase, dryRun);
  console.log('1) Purged synthetic seed rows:', purged);

  const { data: stores } = await supabase.from('stores').select('id, slug').eq('is_active', true);
  const storeIdBySlug = new Map<string, string>((stores || []).map((s: any) => [s.slug, s.id]));
  const storeSlugById = new Map<string, string>((stores || []).map((s: any) => [s.id, s.slug]));

  const foundCoupons: ParsedPromoCode[] = [];
  const foundBankOffers: ParsedBankOffer[] = [];
  const liveCouponHashes = new Map<string, Set<string>>();
  const liveBankHashes = new Map<string, Set<string>>();
  const scannedStores = new Set<string>();
  const pageStatus: Record<string, Array<{ url: string; status: string }>> = {};

  // 2. Fetch and strictly parse live HTTP 200 pages across all 5 stores
  for (const target of STORE_PROMO_TARGETS) {
    pageStatus[target.storeSlug] = [];
    const cSet = new Set<string>();
    const bSet = new Set<string>();
    let gotAnyOk = false;

    for (const url of target.urls) {
      const page = await fetchPageHtml(url);
      if (!page) {
        pageStatus[target.storeSlug].push({ url, status: 'unavailable' });
        continue;
      }
      gotAnyOk = true;
      pageStatus[target.storeSlug].push({ url: page.finalUrl, status: 'HTTP 200' });

      const segments = extractVisibleTextSegments(page.html);
      const promos = extractPromoCodesFromText(segments, target.storeSlug, page.finalUrl);
      const banks = extractBankOffersFromText(segments, target.storeSlug, page.finalUrl);

      for (const p of promos) {
        if (!cSet.has(p.offerHash)) {
          cSet.add(p.offerHash);
          foundCoupons.push(p);
        }
      }
      for (const b of banks) {
        if (!bSet.has(b.offerHash)) {
          bSet.add(b.offerHash);
          foundBankOffers.push(b);
        }
      }
    }

    if (gotAnyOk) scannedStores.add(target.storeSlug);
    liveCouponHashes.set(target.storeSlug, cSet);
    liveBankHashes.set(target.storeSlug, bSet);
  }

  console.log('\n2) Live Pages Scanned:');
  for (const [slug, statuses] of Object.entries(pageStatus)) {
    console.log(`  [${slug}]`, statuses.map((s) => `${s.status}: ${s.url}`).join(' | '));
  }
  console.log(`\n3) Verbatim live promo codes extracted: ${foundCoupons.length}`);
  for (const c of foundCoupons) console.log(`  - [${c.storeSlug}] ${c.code} (${c.discountType}:${c.discountValue}) | ${c.sourceUrl}`);
  console.log(`4) Verbatim live bank offers extracted: ${foundBankOffers.length}`);
  for (const b of foundBankOffers) {
    console.log(
      `  - [${b.storeSlug}] ${b.bankName} ${b.discountPercent ? `${b.discountPercent}% OFF` : `${b.cashbackPercent}% CB`} | ${b.sourceUrl}`
    );
  }

  if (dryRun) {
    console.log('\n[DRY-RUN] Zero live upserts/deactivations executed.');
    return;
  }

  // Probe whether migration 018 provenance columns exist yet
  const { error: colErr } = await supabase.from('coupons').select('offer_hash, source_url, last_verified_at, auto_scraped').limit(1);
  const hasProvenanceCols = !colErr;
  if (!hasProvenanceCols) {
    console.warn(
      `\n[Notice] Migration 018 columns not yet deployed (${colErr.message}). Inserted base fields only if any live offers exist; paste database/migrations/018_live_promos_and_bank_offers.sql to enable offer_hash idempotency and auto-expiry.`
    );
  }

  // 3. Upsert live coupons
  let couponsUpserted = 0;
  for (const c of foundCoupons) {
    const storeId = storeIdBySlug.get(c.storeSlug);
    if (!storeId) continue;
    const payload: Record<string, any> = {
      store_id: storeId,
      code: c.code,
      description: c.description,
      discount_type: c.discountType,
      discount_value: c.discountValue,
      min_order: c.minOrder,
      valid_until: null,
      is_active: true,
    };
    if (hasProvenanceCols) {
      payload.source_url = c.sourceUrl;
      payload.last_verified_at = nowIso;
      payload.auto_scraped = true;
      payload.offer_hash = c.offerHash;
      const { error } = await supabase.from('coupons').upsert(payload, { onConflict: 'offer_hash' });
      if (!error) couponsUpserted++;
    } else {
      const { data: exists } = await supabase.from('coupons').select('id').eq('store_id', storeId).eq('code', c.code).maybeSingle();
      if (!exists) {
        const { error } = await supabase.from('coupons').insert(payload);
        if (!error) couponsUpserted++;
      }
    }
  }

  // 4. Upsert live bank offers
  let bankOffersUpserted = 0;
  for (const b of foundBankOffers) {
    const storeId = storeIdBySlug.get(b.storeSlug);
    if (!storeId) continue;
    const payload: Record<string, any> = {
      store_id: storeId,
      bank_name: b.bankName,
      card_type: b.cardType,
      discount_percent: b.discountPercent,
      cashback_percent: b.cashbackPercent,
      description: b.description,
      valid_until: null,
      is_active: true,
    };
    if (hasProvenanceCols) {
      payload.source_url = b.sourceUrl;
      payload.last_verified_at = nowIso;
      payload.auto_scraped = true;
      payload.offer_hash = b.offerHash;
      const { error } = await supabase.from('bank_offers').upsert(payload, { onConflict: 'offer_hash' });
      if (!error) bankOffersUpserted++;
    } else {
      const { data: exists } = await supabase
        .from('bank_offers')
        .select('id')
        .eq('store_id', storeId)
        .eq('bank_name', b.bankName)
        .eq('description', b.description)
        .maybeSingle();
      if (!exists) {
        const { error } = await supabase.from('bank_offers').insert(payload);
        if (!error) bankOffersUpserted++;
      }
    }
  }

  // 5. Auto-deactivate expired or removed auto_scraped rows
  let couponsDeactivated = 0;
  let bankOffersDeactivated = 0;
  if (hasProvenanceCols) {
    const { data: existingAutoCoupons } = await supabase
      .from('coupons')
      .select('id, store_id, offer_hash, valid_until, is_active')
      .eq('auto_scraped', true)
      .eq('is_active', true);

    const deactivateCouponIds = planAutoExpiryDeactivations(
      (existingAutoCoupons || []).map((r: any) => ({
        id: r.id,
        offer_hash: r.offer_hash,
        valid_until: r.valid_until,
        is_active: Boolean(r.is_active),
        store_slug: storeSlugById.get(r.store_id) || '',
      })),
      liveCouponHashes,
      scannedStores,
      nowIso
    );
    if (deactivateCouponIds.length > 0) {
      await supabase.from('coupons').update({ is_active: false }).in('id', deactivateCouponIds);
      couponsDeactivated = deactivateCouponIds.length;
    }

    const { data: existingAutoBanks } = await supabase
      .from('bank_offers')
      .select('id, store_id, offer_hash, valid_until, is_active')
      .eq('auto_scraped', true)
      .eq('is_active', true);

    const deactivateBankIds = planAutoExpiryDeactivations(
      (existingAutoBanks || []).map((r: any) => ({
        id: r.id,
        offer_hash: r.offer_hash,
        valid_until: r.valid_until,
        is_active: Boolean(r.is_active),
        store_slug: storeSlugById.get(r.store_id) || '',
      })),
      liveBankHashes,
      scannedStores,
      nowIso
    );
    if (deactivateBankIds.length > 0) {
      await supabase.from('bank_offers').update({ is_active: false }).in('id', deactivateBankIds);
      bankOffersDeactivated = deactivateBankIds.length;
    }
  }

  console.log('\n=== Live Promos & Bank Offers Summary ===');
  console.log(
    JSON.stringify(
      {
        purged,
        scannedStores: Array.from(scannedStores),
        couponsUpserted,
        couponsDeactivated,
        bankOffersUpserted,
        bankOffersDeactivated,
        hasProvenanceCols,
      },
      null,
      2
    )
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Refresh Promos Failed]', err);
    process.exit(1);
  });
