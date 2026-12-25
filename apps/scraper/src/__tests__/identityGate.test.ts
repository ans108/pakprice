/**
 * Increment 12 Unit Tests — Hard-Veto Identity Gate & Canonical Variant Key
 *
 * Verifies:
 *   1. Haier HRF-246EB 9 CFT vs Al-Fatah HRF-538TIDGA URL slug -> MUST VETO
 *   2. Haier HRF-246EP vs Al-Fatah HRF-316IDGA URL slug -> MUST VETO
 *   3. Haier HRF-246EPG vs HRF-246IPGA -> MUST VETO (model_series_mismatch)
 *   4. Apple iPhone Duo 256GB (TM-IPHONEDUO256 vs PriceOye 256GB) -> identical "256gb"
 *   5. PTA vs Non-PTA vs JV isolation ("256gb" vs "256gb-non-pta" vs "256gb-jv")
 *   6. AC tonnage (1 Ton vs 1.5 Ton), TV size (43" vs 55"), perfume volume (100ml vs 200ml)
 *   7. Tier modifiers (Pro vs base, 5G vs base, ANC vs non-ANC, Fold vs Flip)
 *   8. >45% Price-Outlier Circuit Breaker (vetoes without exact full model code, allows when exact)
 */

import {
  extractIdentitySignature,
  canOffersMatch,
  buildCanonicalVariantKey,
  buildSemanticBlockingKey,
  cleanCanonicalTitle,
  extractBaseModelKey,
  extractStorageFromTitle,
} from '@pakprice/shared';
import { validatePrice, MAX_VALID_PRICE_PKR } from '../validation/PriceValidator';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail?: string) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

console.log('Running Increment 12 Identity Gate & Canonical Variant Key Tests...\n');

// 1. Exact real bug: Haier HRF-246EB 9 CFT vs Al-Fatah haier-refrigerator-hrf-538tidga-inverter
{
  const haier246 = {
    title: 'Haier HRF-246EB 9 CFT Refrigerator',
    url: 'https://www.telemart.pk/products/haier-hrf-246-ebs-ebd-e-star-double-door-refrigerator-9-cubic-feet-with-official-warranty',
    categorySlug: 'refrigerators',
  };
  const haier538 = {
    title: 'Haier 11 CFT Top Mount Inverter Refrigerator HRF-538TIDGA',
    url: 'https://alfatah.com.pk/products/haier-refrigerator-hrf-538tidga-inverter',
    categorySlug: 'refrigerators',
  };

  const decision = canOffersMatch(haier246, haier538, { priceA: 69999, priceB: 120000 });
  assert(!decision.allowed, 'Haier 246 vs 538 MUST be vetoed');
  assert(
    decision.allVetoReasons.includes('model_number_mismatch'),
    'Haier 246 vs 538 includes model_number_mismatch',
    JSON.stringify(decision)
  );
  assert(
    decision.allVetoReasons.includes('spec_mismatch'),
    'Haier 9 CFT vs 11 CFT includes spec_mismatch',
    JSON.stringify(decision)
  );
  assert(
    decision.allVetoReasons.includes('price_outlier_spread'),
    'Haier 69,999 vs 120,000 includes price_outlier_spread',
    JSON.stringify(decision)
  );

  // Also test checking parent title against bare Al-Fatah URL (Sweep A scenario!)
  const decisionUrlOnly = canOffersMatch(
    { title: 'Haier HRF-246EB 9 CFT Refrigerator', categorySlug: 'refrigerators' },
    { title: '', url: 'https://alfatah.com.pk/products/haier-refrigerator-hrf-538tidga-inverter', categorySlug: 'refrigerators' },
    { priceA: 69999, priceB: 120000 }
  );
  assert(!decisionUrlOnly.allowed, 'Haier 246 title vs Al-Fatah HRF-538 URL slug ONLY must veto');
  assert(
    decisionUrlOnly.allVetoReasons.includes('model_number_mismatch'),
    'URL-only slug catches model_number_mismatch',
    JSON.stringify(decisionUrlOnly)
  );
}

// 2. Real bug #2: Haier HRF-246EP vs Al-Fatah HRF-316IDGA
{
  const d = canOffersMatch(
    { title: 'Haier HRF-246EP Refrigerator', categorySlug: 'refrigerators' },
    { title: '', url: 'https://alfatah.com.pk/products/haier-refrigerator-hrf-316idga-inverter', categorySlug: 'refrigerators' },
    { priceA: 72000, priceB: 92000 }
  );
  assert(!d.allowed && d.vetoReason === 'model_number_mismatch', 'HRF-246EP vs HRF-316IDGA URL vetoed', JSON.stringify(d));
}

// 3. Real bug #3: Haier HRF-246EPG vs HRF-246IPGA (same digits, different series)
{
  const d = canOffersMatch(
    { title: 'Haier 8 CFT Top Mount Refrigerator HRF-246EPG', categorySlug: 'refrigerators' },
    { title: '', url: 'https://alfatah.com.pk/products/haier-8-cft-top-mount-refrigerator-hrf-246ipga', categorySlug: 'refrigerators' }
  );
  assert(!d.allowed, 'HRF-246EPG vs HRF-246IPGA MUST be vetoed', JSON.stringify(d));
  assert(
    d.allVetoReasons.includes('model_series_mismatch'),
    'HRF-246EPG vs HRF-246IPGA reports model_series_mismatch',
    JSON.stringify(d)
  );
}

// 4. Legitimate Haier same-model merge allowed
{
  const d = canOffersMatch(
    {
      title: 'Haier HRF-246EB 9 CFT Refrigerator',
      url: 'https://www.telemart.pk/products/haier-hrf-246-ebs-ebd-e-star-double-door-refrigerator-9-cubic-feet-with-official-warranty',
      categorySlug: 'refrigerators',
    },
    {
      title: 'Haier 9 CFT Refrigerator HRF-246EBD',
      url: 'https://priceoye.pk/refrigerators/haier/haier-9-cu-ft-refrigerator-hrf-246ebd',
      categorySlug: 'refrigerators',
    },
    { priceA: 69999, priceB: 81900 }
  );
  assert(d.allowed, 'Haier HRF-246EBS/EBD 9 CFT matches HRF-246EBD 9 CFT legitimately', JSON.stringify(d));
}

// 5. Apple iPhone Duo 256GB canonical variant key unification
{
  const tmKey = buildCanonicalVariantKey(
    { name: '256GB', ram_gb: null, storage_gb: 256, color: 'Black', sku: 'TM-iPhoneDuo256', model_number: 'TM-IPHONEDUO256' },
    'mobiles'
  );
  const poKey = buildCanonicalVariantKey(
    { name: '256GB', ram_gb: null, storage_gb: 256, color: null, sku: null, model_number: null },
    'mobiles'
  );
  assert(tmKey.key === '256gb', `Telemart iPhone Duo key === "256gb" (got ${tmKey.key})`);
  assert(poKey.key === '256gb', `PriceOye iPhone Duo key === "256gb" (got ${poKey.key})`);
  assert(tmKey.key === poKey.key, 'Telemart and PriceOye iPhone Duo produce identical key');
  assert(tmKey.displayLabel === '256GB', `Display label === "256GB" (got ${tmKey.displayLabel})`);
}

// 6. PTA vs Non-PTA vs JV isolation
{
  const pta = buildCanonicalVariantKey({ name: '256GB PTA Approved', storage_gb: 256 }, 'mobiles');
  const nonPta = buildCanonicalVariantKey({ name: '256GB Non-PTA', storage_gb: 256 }, 'mobiles');
  const jv = buildCanonicalVariantKey({ name: '256GB JV', storage_gb: 256 }, 'mobiles');
  assert(pta.key === '256gb', `PTA key === 256gb (got ${pta.key})`);
  assert(nonPta.key === '256gb-non-pta', `Non-PTA key === 256gb-non-pta (got ${nonPta.key})`);
  assert(jv.key === '256gb-jv', `JV key === 256gb-jv (got ${jv.key})`);
  assert(nonPta.displayLabel === '256GB (Non-PTA)', `Non-PTA label clean (got ${nonPta.displayLabel})`);
  assert(jv.displayLabel === '256GB (JV)', `JV label clean (got ${jv.displayLabel})`);

  const ptaMatch = canOffersMatch(
    { title: 'Apple iPhone 16 Pro 256GB PTA Approved', categorySlug: 'mobiles' },
    { title: 'Apple iPhone 16 Pro 256GB Non-PTA', categorySlug: 'mobiles' }
  );
  assert(!ptaMatch.allowed && ptaMatch.vetoReason === 'spec_mismatch', 'PTA vs Non-PTA vetoed', JSON.stringify(ptaMatch));
}

// 7. RAM/Storage mobile variant keys
{
  const k1 = buildCanonicalVariantKey({ name: 'Default', ram_gb: 8, storage_gb: 256, color: 'Blue' }, 'mobiles');
  const k2 = buildCanonicalVariantKey({ name: '8GB / 256GB', ram_gb: 8, storage_gb: 256, sku: 'XYZ-99' }, 'mobiles');
  const k3 = buildCanonicalVariantKey({ name: '12GB / 256GB', ram_gb: 12, storage_gb: 256 }, 'mobiles');
  assert(k1.key === '8gb-256gb' && k1.key === k2.key, '8GB/256GB keys unify ignoring color & SKU');
  assert(k1.key !== k3.key, '8GB/256GB !== 12GB/256GB');

  const tb = buildCanonicalVariantKey({ name: '2TB', storage_gb: 2048 }, 'mobiles');
  assert(tb.key === '2tb' && tb.displayLabel === '2TB', `2048GB normalizes to 2tb/2TB (got ${tb.key})`);
}

// 8. AC tonnage, TV size, Perfume volume
{
  const acConflict = canOffersMatch(
    { title: 'Haier 1 Ton Inverter AC HSU-12HFC', categorySlug: 'air-conditioners' },
    { title: 'Haier 1.5 Ton Inverter AC HSU-18HFC', categorySlug: 'air-conditioners' }
  );
  assert(!acConflict.allowed, 'AC 1 Ton vs 1.5 Ton vetoed', JSON.stringify(acConflict));

  const tvConflict = canOffersMatch(
    { title: 'TCL 43 inch QLED 4K Smart TV', categorySlug: 'tvs' },
    { title: 'TCL 55 inch QLED 4K Smart TV', categorySlug: 'tvs' }
  );
  assert(!tvConflict.allowed && tvConflict.vetoReason === 'spec_mismatch', 'TV 43" vs 55" vetoed', JSON.stringify(tvConflict));

  const perfumeConflict = canOffersMatch(
    { title: 'Dior Sauvage EDP 100ml', categorySlug: 'fragrances-perfumes' },
    { title: 'Dior Sauvage EDP 200ml', categorySlug: 'fragrances-perfumes' }
  );
  assert(!perfumeConflict.allowed && perfumeConflict.vetoReason === 'spec_mismatch', 'Perfume 100ml vs 200ml vetoed', JSON.stringify(perfumeConflict));
}

// 9. Tier modifier vetoes & accessory veto
{
  const t13 = canOffersMatch(
    { title: 'QCY T13 ANC Wireless Earbuds', categorySlug: 'headphones-audio' },
    { title: 'QCY T13 Pro ANC Wireless Earbuds', categorySlug: 'headphones-audio' }
  );
  assert(!t13.allowed && t13.vetoReason === 'tier_mismatch', 'QCY T13 vs T13 Pro vetoed', JSON.stringify(t13));

  const anc = canOffersMatch(
    { title: 'Soundpeats Q3 Earbuds', categorySlug: 'headphones-audio' },
    { title: 'Soundpeats Q3 ANC Earbuds', categorySlug: 'headphones-audio' }
  );
  assert(!anc.allowed && anc.vetoReason === 'tier_mismatch', 'ANC vs non-ANC vetoed', JSON.stringify(anc));

  const g5 = canOffersMatch(
    { title: 'Xiaomi Redmi 17', categorySlug: 'mobiles' },
    { title: 'Xiaomi Redmi 17 5G', categorySlug: 'mobiles' }
  );
  assert(!g5.allowed && g5.vetoReason === 'tier_mismatch', 'Redmi 17 vs 17 5G vetoed', JSON.stringify(g5));

  const acc = canOffersMatch(
    { title: 'Apple iPhone 16', categorySlug: 'mobiles' },
    { title: 'Apple iPhone 16 Transparent Case', categorySlug: 'electronics' }
  );
  assert(!acc.allowed && acc.vetoReason === 'accessory_mismatch', 'Phone vs Case vetoed', JSON.stringify(acc));
}

// 10. >45% Price-Outlier Circuit Breaker
{
  const outlier = canOffersMatch(
    { title: 'Sony Wireless Headphones Black', categorySlug: 'headphones-audio' },
    { title: 'Sony Wireless Headphones Black', categorySlug: 'headphones-audio' },
    { priceA: 10000, priceB: 15000 }
  );
  assert(!outlier.allowed && outlier.vetoReason === 'price_outlier_spread', '50% spread without full model code vetoed', JSON.stringify(outlier));

  const exactModelAllowed = canOffersMatch(
    { title: 'Haier Inverter AC HSU-19HFAB', categorySlug: 'air-conditioners' },
    { title: 'Haier 1.5 Ton AC HSU-19HFAB', categorySlug: 'air-conditioners' },
    { priceA: 100000, priceB: 150000 }
  );
  assert(exactModelAllowed.allowed, 'Exact full model code overrides price_outlier_spread', JSON.stringify(exactModelAllowed));

  const within45 = canOffersMatch(
    { title: 'Sony Wireless Headphones Black', categorySlug: 'headphones-audio' },
    { title: 'Sony Wireless Headphones Black', categorySlug: 'headphones-audio' },
    { priceA: 10000, priceB: 14000 }
  );
  assert(within45.allowed, '40% spread allowed cleanly', JSON.stringify(within45));
}

// 11. Appliance variant keys
{
  const epba = buildCanonicalVariantKey({ name: 'EPBA - Black' }, 'refrigerators');
  const epbaRaw = buildCanonicalVariantKey({ name: 'EPBA' }, 'refrigerators');
  assert(epba.key === 'epba' && epba.key === epbaRaw.key, `Appliance EPBA keys unify (${epba.key} === ${epbaRaw.key})`);
}

// 12. Signature extraction sanity check for URL slug
{
  const sig = extractIdentitySignature(
    'Haier Refrigerator',
    'https://alfatah.com.pk/products/haier-refrigerator-hrf-538tidga-inverter',
    'refrigerators'
  );
  assert(
    sig.applianceModels.some((m) => m.family === 'hrf' && m.number === '538'),
    'URL slug extracts hrf-538',
    JSON.stringify(sig.applianceModels)
  );
  assert(sig.tierModifiers.includes('inverter'), 'URL slug extracts inverter modifier');
}

// 13. Increment 14 — PTA/unmarked compatibility, Non-PTA/CPID isolation, TB normalization & PriceValidator bounds
{
  // PTA Approved (Shophive) vs unmarked official (PriceOye / Telemart) -> COMPATIBLE & identical "1tb" key
  const ptaMatch = canOffersMatch(
    {
      title: 'Apple iPhone 18 Pro 1TB PTA Approved',
      url: 'https://www.shophive.com/apple-iphone-18-pro-1tb-pta-approved/',
      categorySlug: 'mobiles',
      storageGb: 1024,
    },
    {
      title: 'Apple iPhone 18 Pro 1TB',
      url: 'https://priceoye.pk/mobiles/apple/apple-iphone-18-pro?storage=1tb',
      categorySlug: 'mobiles',
      storageGb: 1024,
    },
    { priceA: 759999, priceB: 766345 }
  );
  assert(ptaMatch.allowed, 'iPhone 18 Pro 1TB PTA Approved matches unmarked 1TB', JSON.stringify(ptaMatch));

  const keyShophive = buildCanonicalVariantKey(
    { name: 'Apple iPhone 18 Pro 1TB PTA Approved', storage_gb: 1024, pta_status: 'pta' },
    'mobiles'
  );
  const keyPriceOye = buildCanonicalVariantKey(
    { name: '1TB', storage_gb: 1024, pta_status: null },
    'mobiles'
  );
  assert(
    keyShophive.key === '1tb' && keyPriceOye.key === '1tb',
    `PTA Approved & unmarked 1TB both hash to "1tb" (${keyShophive.key} === ${keyPriceOye.key})`
  );

  // cleanCanonicalTitle strips "PTA Approved" while preserving "Non-PTA"
  assert(
    cleanCanonicalTitle('Apple iPhone 18 Pro PTA Approved', 'mobiles') === 'Apple iPhone 18 Pro',
    'cleanCanonicalTitle strips PTA Approved'
  );
  assert(
    /non[\s-]*pta/i.test(cleanCanonicalTitle('Apple iPhone 18 Pro 1TB Non-PTA', 'mobiles')),
    'cleanCanonicalTitle preserves Non-PTA'
  );

  // Non-PTA vs PTA Approved -> MUST VETO & isolate key
  const nonPtaVsPta = canOffersMatch(
    { title: 'Apple iPhone 18 Pro 1TB Non-PTA', categorySlug: 'mobiles', storageGb: 1024 },
    { title: 'Apple iPhone 18 Pro 1TB PTA Approved', categorySlug: 'mobiles', storageGb: 1024 }
  );
  assert(
    !nonPtaVsPta.allowed && nonPtaVsPta.vetoReason === 'spec_mismatch',
    'Non-PTA vs PTA Approved vetoed as spec_mismatch',
    JSON.stringify(nonPtaVsPta)
  );

  const nonPtaVsUnmarked = canOffersMatch(
    { title: 'Apple iPhone 18 Pro 1TB Non-PTA', categorySlug: 'mobiles', storageGb: 1024 },
    { title: 'Apple iPhone 18 Pro 1TB', categorySlug: 'mobiles', storageGb: 1024 }
  );
  assert(
    !nonPtaVsUnmarked.allowed && nonPtaVsUnmarked.vetoReason === 'spec_mismatch',
    'Non-PTA vs unmarked official vetoed as spec_mismatch',
    JSON.stringify(nonPtaVsUnmarked)
  );

  const nonPtaKey = buildCanonicalVariantKey({ name: '1TB Non-PTA', storage_gb: 1024 }, 'mobiles');
  assert(nonPtaKey.key === '1tb-non-pta', `Non-PTA isolated key is "1tb-non-pta" (got ${nonPtaKey.key})`);

  // CPID vs PTA/unmarked -> MUST VETO & isolate key
  const cpidVsOfficial = canOffersMatch(
    { title: 'Samsung Galaxy S25 Ultra 512GB CPID', categorySlug: 'mobiles', storageGb: 512 },
    { title: 'Samsung Galaxy S25 Ultra 512GB', categorySlug: 'mobiles', storageGb: 512 }
  );
  assert(
    !cpidVsOfficial.allowed && cpidVsOfficial.vetoReason === 'spec_mismatch',
    'CPID vs official vetoed as spec_mismatch',
    JSON.stringify(cpidVsOfficial)
  );
  const cpidKey = buildCanonicalVariantKey({ name: '1TB CPID', storage_gb: 1024 }, 'mobiles');
  assert(cpidKey.key === '1tb-cpid', `CPID isolated key is "1tb-cpid" (got ${cpidKey.key})`);

  // 2TB / 4TB / 8TB + 16GB/1TB SSD extraction and base model stripping
  assert(extractStorageFromTitle('Apple iPhone 18 Pro 2TB PTA Approved') === 2048, '2TB extracts as 2048GB');
  assert(extractStorageFromTitle('Apple MacBook Pro 16GB / 1TB SSD') === 1024, '16GB / 1TB SSD extracts as 1024GB');
  assert(extractStorageFromTitle('Apple MacBook Pro 64GB / 8TB SSD') === 8192, '8TB extracts as 8192GB');

  const tb2Match = canOffersMatch(
    { title: 'Apple iPhone 18 Pro 2TB PTA Approved', categorySlug: 'mobiles', storageGb: 2048 },
    { title: 'Apple iPhone 18 Pro 2TB', categorySlug: 'mobiles', storageGb: 2048 },
    { priceA: 1074999, priceB: 1073999 }
  );
  assert(tb2Match.allowed, 'iPhone 18 Pro 2TB PTA Approved matches unmarked 2TB', JSON.stringify(tb2Match));

  const tb8Bmk = extractBaseModelKey('Apple MacBook Pro 64GB 8TB SSD', 'Apple', 'laptops');
  assert(
    !/8\s*tb|64\s*gb|ssd/i.test(tb8Bmk.parentDisplayName),
    `8TB SSD stripped from parent display name (got "${tb8Bmk.parentDisplayName}")`
  );

  // PriceValidator realistic ceiling: Rs. 1,074,999 accepted; Rs. 10,000,000 rejected
  const flagValid = validatePrice({
    price: 1074999,
    originalPrice: null,
    discountPercent: null,
    shippingFee: 0,
    inStock: true,
    stockCount: null,
    previousPrice: null,
    previousOriginalPrice: null,
  });
  assert(
    flagValid.action === 'accepted' && MAX_VALID_PRICE_PKR === 3_000_000,
    'Rs. 1,074,999 accepted by PriceValidator (ceiling 3,000,000)',
    JSON.stringify(flagValid)
  );

  const typoRejected = validatePrice({
    price: 10_000_000,
    originalPrice: null,
    discountPercent: null,
    shippingFee: 0,
    inStock: true,
    stockCount: null,
    previousPrice: null,
    previousOriginalPrice: null,
  });
  assert(
    typoRejected.action === 'rejected' && typoRejected.rejectReason === 'invalid_price',
    'Rs. 10,000,000 typo price rejected by PriceValidator',
    JSON.stringify(typoRejected)
  );
}

// 14. Sub-brand-agnostic mobile blocking keys ("Samsung S26 Ultra" === "Samsung Galaxy S26 Ultra")
{
  const kNaheed = buildSemanticBlockingKey(
    'samsung',
    'mobiles',
    'Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set',
    'https://www.naheed.pk/samsung-s26-ultra-12-256gb-cobalt-violet-mobile-set'
  );
  const kCan = buildSemanticBlockingKey(
    'samsung',
    'mobiles',
    'Samsung Galaxy S26 Ultra',
    'https://priceoye.pk/mobiles/samsung/samsung-galaxy-s26-ultra'
  );
  assert(
    kNaheed === 'samsung|mobiles|s26-ultra' && kCan === 'samsung|mobiles|s26-ultra',
    `Both S26 Ultra forms hash identically to "samsung|mobiles|s26-ultra" (got ${kNaheed} vs ${kCan})`
  );

  const s26Match = canOffersMatch(
    {
      title: 'Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set',
      url: 'https://www.naheed.pk/samsung-s26-ultra-12-256gb-cobalt-violet-mobile-set',
      categorySlug: 'mobiles',
    },
    {
      title: 'Samsung Galaxy S26 Ultra 12GB / 256GB',
      url: 'https://www.shophive.com/samsung-galaxy-s26-ultra-12gb-256gb/',
      categorySlug: 'mobiles',
    },
    { priceA: 474999, priceB: 379999 }
  );
  assert(s26Match.allowed, 'Samsung S26 Ultra Naheed 12 256GB matches Shophive 12GB/256GB', JSON.stringify(s26Match));

  const s26Key = buildCanonicalVariantKey(
    { name: 'Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set' },
    'mobiles'
  );
  assert(s26Key.key === '12gb-256gb', `Variant key for "12 256GB" is "12gb-256gb" (got ${s26Key.key})`);

  const tabSig = extractIdentitySignature('Samsung Galaxy Tab S10 Ultra', null, 'tablets');
  assert(tabSig.deviceLineKey === null, `Galaxy Tab S10 does not collide with phone deviceLineKey (got ${tabSig.deviceLineKey})`);
}

// 15. Increment 17 — Smart CFT rounding, Non-Inverter vs unmarked EP, and appliance finish keys
{
  const epRvsW = canOffersMatch(
    { title: 'Haier 15 CFT E-Star Series (HRF-438EPB-R)', categorySlug: 'refrigerators' },
    { title: 'Haier HRF-438EPB-W E-STAR Non Inverter Refrigerator', categorySlug: 'refrigerators' },
    { priceA: 92000, priceB: 94500 }
  );
  assert(epRvsW.allowed, 'HRF-438EPB-R matches HRF-438EPB-W Non Inverter cleanly', JSON.stringify(epRvsW));

  const epWvsUnmarked = canOffersMatch(
    { title: 'Haier HRF-438EPB-W E-STAR Non Inverter Refrigerator', categorySlug: 'refrigerators' },
    { title: 'Haier HRF-438EP Refrigerator', categorySlug: 'refrigerators' },
    { priceA: 94500, priceB: 92000 }
  );
  assert(epWvsUnmarked.allowed, 'HRF-438EPB-W Non Inverter matches unmarked HRF-438EP', JSON.stringify(epWvsUnmarked));

  const epVsIfVeto = canOffersMatch(
    { title: 'Haier HRF-438EP Refrigerator', categorySlug: 'refrigerators' },
    { title: 'Haier HRF-438 IFGA / IFPA / IFRA Digital Inverter 16 CFT Double Door Refrigerator', categorySlug: 'refrigerators' },
    { priceA: 92000, priceB: 121399 }
  );
  assert(!epVsIfVeto.allowed, 'HRF-438EP MUST stay vetoed against HRF-438IF Inverter', JSON.stringify(epVsIfVeto));

  const cft538Ep = canOffersMatch(
    { title: 'Haier HRF-538 EPB EPC EPG EPR E Star 19 CFT Double Door Refrigerator', categorySlug: 'refrigerators' },
    { title: 'Haier 18CFT Top Mount Refrigerator HRF-538EPR', categorySlug: 'refrigerators' },
    { priceA: 113999, priceB: 107999 }
  );
  assert(cft538Ep.allowed, 'HRF-538EP 19 CFT matches HRF-538EPR 18 CFT (1-CFT rounding allowed)', JSON.stringify(cft538Ep));

  const cft538Ia = canOffersMatch(
    { title: 'Haier HRF-538IA 18 CFT Inverter Refrigerator', categorySlug: 'refrigerators' },
    { title: 'Haier 19 CFT Inverter Anti-bacterial Series (HRF-538IARA+)', categorySlug: 'refrigerators' },
    { priceA: 123999, priceB: 123999 }
  );
  assert(cft538Ia.allowed, 'HRF-538IA 18 CFT matches HRF-538IARA+ 19 CFT (1-CFT rounding allowed)', JSON.stringify(cft538Ia));

  const iaVsEpVeto = canOffersMatch(
    { title: 'Haier 19 CFT Inverter Anti-bacterial Series (HRF-538IARA+)', categorySlug: 'refrigerators' },
    { title: 'Haier 18CFT Top Mount Refrigerator HRF-538EPR', categorySlug: 'refrigerators' },
    { priceA: 123999, priceB: 107999 }
  );
  assert(!iaVsEpVeto.allowed, 'HRF-538IARA+ Inverter MUST stay vetoed against HRF-538EPR Non-Inverter', JSON.stringify(iaVsEpVeto));

  const cftTooWide = canOffersMatch(
    { title: 'Haier HRF-538EP 17 CFT Refrigerator', categorySlug: 'refrigerators' },
    { title: 'Haier HRF-538EP 20 CFT Refrigerator', categorySlug: 'refrigerators' }
  );
  assert(!cftTooWide.allowed && cftTooWide.vetoReason === 'spec_mismatch', '3-CFT difference still strictly vetoed', JSON.stringify(cftTooWide));

  const kEpbr = buildCanonicalVariantKey({ name: 'EPB-R (Red)' }, 'refrigerators');
  const kEpbrRaw = buildCanonicalVariantKey({ name: 'EPB-R' }, 'refrigerators');
  assert(kEpbr.key === 'epb-r' && kEpbr.key === kEpbrRaw.key, `EPB-R finish pills unify (${kEpbr.key})`);

  const kIaraPlus = buildCanonicalVariantKey({ name: 'IARA+ (Red)' }, 'refrigerators');
  const kIaraRaw = buildCanonicalVariantKey({ name: 'IARA - Red' }, 'refrigerators');
  assert(kIaraPlus.key === 'iara' && kIaraPlus.key === kIaraRaw.key, `IARA+ and IARA pills unify cleanly (${kIaraPlus.key})`);
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
