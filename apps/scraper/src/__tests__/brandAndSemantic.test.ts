/**
 * Increment 15 Unit Tests — Brand Extractor, Semantic Synonym Normalizer,
 * Smart Tiered Price Gate, Cross-Category Blocking Key & Laptop GPU/CPU Veto
 */

import {
  extractLeadingBrand,
  detectHijackedBrand,
  isGuardlistBrand,
  normalizeSemanticText,
  extractLaptopSpecs,
  canOffersMatch,
  buildSemanticBlockingKey,
  resolveCategoryFamily,
} from '@pakprice/shared';

let passed = 0;
let failed = 0;

function assert(cond: boolean, label: string, extra?: string) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}${extra ? ` -> ${extra}` : ''}`);
  }
}

console.log('=== Increment 15 Brand & Semantic Entity Resolution Tests ===');

const knownBrands = new Set([
  'qcy', 'sony', 'jbl', 'noise', 'nothing', 'anker', 'soundpeats',
  'samsung', 'apple', 'xiaomi', 'pitaka', 'max', 'pure', 'prime', 'royal', 'lenovo',
]);

// 1. Leading-token brand extraction & guardlist
{
  const qcy = extractLeadingBrand(
    'QCY T13 Active Noise Cancelling Wireless Earbuds',
    knownBrands,
    'Noise'
  );
  assert(qcy.brandSlug === 'qcy', 'QCY T13 Active Noise Cancelling -> qcy (never noise)', JSON.stringify(qcy));

  const sony = extractLeadingBrand(
    'Sony WH-1000XM5 Active Noise Cancelling Headphones',
    knownBrands,
    'Noise'
  );
  assert(sony.brandSlug === 'sony', 'Sony WH-1000XM5 Active Noise Cancelling -> sony (never noise)', JSON.stringify(sony));

  const noise = extractLeadingBrand(
    'Noise ColorFit Pro 5 Smartwatch',
    knownBrands,
    'Noise'
  );
  assert(noise.brandSlug === 'noise', 'Noise ColorFit Pro 5 Smartwatch -> noise (starts with Noise)', JSON.stringify(noise));

  const noiseOnly = extractLeadingBrand(
    'Noise ColorFit Pro 5 Smartwatch',
    knownBrands
  );
  assert(noiseOnly.brandSlug === 'noise', 'Noise at position 0 allowed without structuredBrand', JSON.stringify(noiseOnly));

  const noiseDesc = extractLeadingBrand(
    'Noise Cancelling Wireless Earbuds Generic',
    knownBrands,
    'Noise'
  );
  assert(noiseDesc.brandSlug === null, 'Leading "Noise Cancelling" descriptor rejected as brand Noise', JSON.stringify(noiseDesc));

  const pitaka = extractLeadingBrand(
    'Pitaka iPhone 18 Pro Max Edge Case',
    knownBrands,
    'Max'
  );
  assert(pitaka.brandSlug === 'pitaka', 'Pitaka iPhone 18 Pro Max Edge Case -> pitaka (never max)', JSON.stringify(pitaka));

  assert(isGuardlistBrand('noise') && isGuardlistBrand('max') && !isGuardlistBrand('qcy'), 'Guardlist identifies noise/max, not qcy');

  const hijack = detectHijackedBrand(
    'QCY T13 Active Noise Cancelling Wireless Earbuds',
    'noise',
    knownBrands
  );
  assert(
    hijack.hijacked && hijack.trueBrandSlug === 'qcy',
    'detectHijackedBrand flags Noise hijacking QCY T13',
    JSON.stringify(hijack)
  );

  const validNoise = detectHijackedBrand(
    'Noise ColorFit Pro 5 Smartwatch',
    'noise',
    knownBrands
  );
  assert(!validNoise.hijacked, 'detectHijackedBrand leaves genuine Noise ColorFit alone', JSON.stringify(validNoise));

  const maxHijack = detectHijackedBrand(
    'Pitaka iPhone 18 Pro Max Edge Case',
    'max',
    knownBrands
  );
  assert(
    maxHijack.hijacked && maxHijack.trueBrandSlug === 'pitaka',
    'detectHijackedBrand flags Max hijacking Pitaka',
    JSON.stringify(maxHijack)
  );
}

// 2. Semantic synonym normalization
{
  const norm = normalizeSemanticText('QCY T13 Active Noise Cancelling True Wireless Earphones Bluetooth');
  assert(
    norm.includes('anc') && norm.includes('tws') && norm.includes('earbuds') && norm.includes('bt'),
    `Semantic normalizer maps ANC/TWS/earbuds/bt ("${norm}")`
  );

  const norm2 = normalizeSemanticText('Noise Fit Pro 5 Smart Watch Full HD Ultra HD 11 Cubic Feet Power Bank Water Dispenser');
  assert(
    norm2.includes('smartwatch') && norm2.includes('fhd') && norm2.includes('uhd') && norm2.includes('cft') && norm2.includes('powerbank') && norm2.includes('dispenser'),
    `Semantic normalizer maps smartwatch/fhd/uhd/cft/powerbank/dispenser ("${norm2}")`
  );
}

// 3. QCY T13 ANC (Rs. 4,499) vs QCY T13 Active Noise Cancelling (Rs. 6,999) + blocking keys
{
  const match = canOffersMatch(
    {
      title: 'QCY T13 ANC Wireless Earphones',
      url: 'https://priceoye.pk/wireless-earbuds/qcy/qcy-t13-anc-wireless-earphones',
      categorySlug: 'headphones-audio',
    },
    {
      title: 'QCY T13 Active Noise Cancelling Wireless Earbuds',
      url: 'https://www.shophive.com/qcy-t13-active-noise-cancelling-wireless-earbuds/',
      categorySlug: 'headphones-audio',
    },
    { priceA: 4499, priceB: 6999 }
  );
  assert(match.allowed, 'QCY T13 ANC (4,499) matches QCY T13 Active Noise Cancelling (6,999) — 1.55x <= 1.85x', JSON.stringify(match));

  const tooWide = canOffersMatch(
    { title: 'QCY T13 ANC Wireless Earphones', categorySlug: 'headphones-audio' },
    { title: 'QCY T13 Active Noise Cancelling Wireless Earbuds', categorySlug: 'headphones-audio' },
    { priceA: 4499, priceB: 9500 }
  );
  assert(!tooWide.allowed && tooWide.vetoReason === 'price_outlier_spread', '2.11x budget spread still vetoed', JSON.stringify(tooWide));

  const keyA = buildSemanticBlockingKey('qcy', 'headphones-audio', 'QCY T13 ANC Wireless Earphones');
  const keyB = buildSemanticBlockingKey('qcy', 'mobile-accessories', 'QCY T13 Active Noise Cancelling Wireless Earbuds');
  assert(
    keyA === 'qcy|audio|t13-anc' && keyA === keyB,
    `Cross-category blocking keys match identically (${keyA} === ${keyB})`
  );

  const keyPro = buildSemanticBlockingKey('qcy', 'headphones-audio', 'QCY T13 Pro Anc Wireless Earbuds');
  assert(keyPro === 'qcy|audio|t13-anc-pro' && keyPro !== keyA, `QCY T13 Pro ANC isolated (${keyPro})`);

  assert(
    resolveCategoryFamily('headphones-audio') === 'audio' &&
    resolveCategoryFamily('speakers') === 'audio' &&
    resolveCategoryFamily('earbuds') === 'audio' &&
    resolveCategoryFamily('smartwatches') === 'wearables' &&
    resolveCategoryFamily('smart-watches') === 'wearables',
    'Category families group audio and wearables consistently'
  );
}

// 4. Laptop GPU / CPU veto (Lenovo LOQ Essential 15IRX11 RTX 5060 vs RTX 5050, i5 vs i7)
{
  const specs5060 = extractLaptopSpecs('Lenovo 83SC007RUS LOQ Essential 15IRX11 Intel Core i7-13650HX 16GB RTX 5060 8GB');
  const specs5050 = extractLaptopSpecs('Lenovo LOQ 15 Essential Raptor Lake i7-13650HX 16GB RTX5050 8GB');
  assert(specs5060.gpuTier === 'rtx5060' && specs5050.gpuTier === 'rtx5050', 'extractLaptopSpecs distinguishes rtx5060 vs rtx5050');
  assert(specs5060.cpuTier === 'i7' && specs5060.cpuModel === 'i7-13650hx', 'extractLaptopSpecs extracts i7-13650hx');

  const gpuVeto = canOffersMatch(
    {
      title: 'Lenovo LOQ Essential 15IRX11 i7-13650HX 16GB 512GB RTX 5060 8GB',
      categorySlug: 'gaming-laptops',
    },
    {
      title: 'Lenovo LOQ Essential 15IRX11 i7-13650HX 16GB 512GB RTX 5050 8GB',
      categorySlug: 'gaming-laptops',
    },
    { skipPriceOutlier: true }
  );
  assert(!gpuVeto.allowed && gpuVeto.vetoReason === 'spec_mismatch', 'RTX 5060 vs RTX 5050 vetoed as spec_mismatch', JSON.stringify(gpuVeto));

  const cpuVeto = canOffersMatch(
    {
      title: 'Lenovo LOQ Essential 15IRX11 Intel Core i5-13450HX 16GB 512GB RTX 5050',
      categorySlug: 'gaming-laptops',
    },
    {
      title: 'Lenovo LOQ Essential 15IRX11 Intel Core i7-13650HX 16GB 512GB RTX 5050',
      categorySlug: 'gaming-laptops',
    },
    { skipPriceOutlier: true }
  );
  assert(!cpuVeto.allowed && cpuVeto.vetoReason === 'spec_mismatch', 'i5-13450HX vs i7-13650HX vetoed as spec_mismatch', JSON.stringify(cpuVeto));
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
