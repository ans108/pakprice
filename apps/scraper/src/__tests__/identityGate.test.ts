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
} from '@pakprice/shared';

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

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
