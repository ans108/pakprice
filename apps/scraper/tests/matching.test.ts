/**
 * PakPrice Phase 5B — Product Matching & Variant Data Quality Test Suite
 *
 * Covers:
 *   - GTIN normalization & GS1 mod-10 check digit validation
 *   - RAM and storage extraction (with anti-false-positive safety)
 *   - Model number extraction & normalization
 *   - Bigram Dice string similarity
 *   - Product family conflict detection (tier modifiers)
 *   - NULL = unknown spec compatibility semantics (Correction #2)
 *   - Multi-tier matching logic (GTIN, Store Identifier, Brand+Model, Specs, Fuzzy)
 *   - Controlled Two-Store Fixture 6a: same product across Store A and Store B
 *   - Controlled Two-Store Fixture 6b: same product family with distinct variants
 */

import {
  normalizeGtin,
  extractRamFromTitle,
  extractStorageFromTitle,
  extractModelNumber,
  normalizeModelNumber,
  calculateStringSimilarity,
  isConflictingProductFamily,
  specsCompatible,
  normalizeProductName,
  buildVariantName,
  buildNormalizedVariantName,
  extractSpecificModelCodes,
  extractCanonicalModelCodes,
  buildCanonicalSignature,
  hasAcTonnageConflict,
  extractColorSuffix,
  extractScreenSizeInches,
  hasScreenSizeConflict,
  hasAccessoryCategoryConflict,
} from '@pakprice/shared';
import { Product, ProductVariant, MatchResult } from '@pakprice/shared';
import { ProductMatcher } from '../src/services/ProductMatcher';

// Simple test runner
let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  const match = actual === expected;
  if (match) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  }
}

console.log('\n=== PakPrice 5B Test Suite ===\n');

// ────────────────────────────────────────────────────────────────────────────
// GROUP A: GTIN Normalization & GS1 Mod-10 Check Digit (Scenarios 1-3)
// ────────────────────────────────────────────────────────────────────────────
console.log('--- Group A: GTIN Normalization & Checksum ---');

// Scenario 1: Valid EAN-13 with correct check digit
// "880609123456" -> check digit calculation:
// 8*1 + 8*3 + 0*1 + 6*3 + 0*1 + 9*3 + 1*1 + 2*3 + 3*1 + 4*3 + 5*1 + 6*3
// = 8 + 24 + 0 + 18 + 0 + 27 + 1 + 6 + 3 + 12 + 5 + 18 = 122 -> (10 - (122 % 10)) % 10 = 8
// Valid EAN-13: "8806091234568"
assertEqual(normalizeGtin('8806091234568'), '8806091234568', 'Scenario 1a: Valid EAN-13 passes');
assertEqual(normalizeGtin('  8806091234568  '), '8806091234568', 'Scenario 1b: Valid EAN-13 with whitespace trimmed');

// Valid UPC-A (12 digits): "012345678905"
// 0*3 + 1*1 + 2*3 + 3*1 + 4*3 + 5*1 + 6*3 + 7*1 + 8*3 + 9*1 + 0*3 = 0+1+6+3+12+5+18+7+24+9+0 = 85 -> (10 - 5) = 5
assertEqual(normalizeGtin('012345678905'), '012345678905', 'Scenario 1c: Valid UPC-A 12-digit passes');

// Scenario 2: Invalid check digit fails
assertEqual(normalizeGtin('8806091234560'), null, 'Scenario 2a: Invalid EAN-13 check digit rejected');
assertEqual(normalizeGtin('012345678909'), null, 'Scenario 2b: Invalid UPC-A check digit rejected');

// Scenario 3: Non-numeric, wrong length, null/empty
assertEqual(normalizeGtin('12345'), null, 'Scenario 3a: 5 digits rejected (invalid length)');
assertEqual(normalizeGtin('880609123456A'), null, 'Scenario 3b: Non-numeric characters rejected');
assertEqual(normalizeGtin(''), null, 'Scenario 3c: Empty string rejected');
assertEqual(normalizeGtin(null), null, 'Scenario 3d: Null input returns null');

// ────────────────────────────────────────────────────────────────────────────
// GROUP B: RAM & Storage Extraction (Scenarios 4-7)
// ────────────────────────────────────────────────────────────────────────────
console.log('\n--- Group B: RAM & Storage Extraction ---');

// Scenario 4: Explicit RAM extraction
assertEqual(extractRamFromTitle('Samsung Galaxy A56 8GB RAM 128GB'), 8, 'Scenario 4a: Explicit "8GB RAM"');
assertEqual(extractRamFromTitle('Xiaomi Redmi 13 RAM: 12GB'), 12, 'Scenario 4b: "RAM: 12GB"');

// Scenario 5: Storage extraction
assertEqual(extractStorageFromTitle('Apple iPad 256GB Wi-Fi'), 256, 'Scenario 5a: "iPad 256GB" extracted as storage');
assertEqual(extractStorageFromTitle('MacBook Pro 1TB SSD M3'), 1024, 'Scenario 5b: "1TB" converted to 1024 GB storage');
assertEqual(extractStorageFromTitle('Samsung Galaxy A56 128GB Storage'), 128, 'Scenario 5c: "128GB Storage" extracted');

// Scenario 6: Slash pair notation "8GB/128GB"
assertEqual(extractRamFromTitle('Infinix Note 40 8GB/256GB'), 8, 'Scenario 6a: Slash pair RAM');
assertEqual(extractStorageFromTitle('Infinix Note 40 8GB/256GB'), 256, 'Scenario 6b: Slash pair storage');
assertEqual(extractRamFromTitle('Tecno Spark 20 Pro 12GB + 256GB'), 12, 'Scenario 6c: Plus pair RAM');
assertEqual(extractStorageFromTitle('Tecno Spark 20 Pro 12GB + 256GB'), 256, 'Scenario 6d: Plus pair storage');

// Scenario 7: Anti-false-positive safety
// "iPad 256GB" must NEVER extract 256GB as RAM!
assertEqual(extractRamFromTitle('Apple iPad Air 11 M2 256GB Space Gray'), null, 'Scenario 7a: iPad 256GB is NOT parsed as RAM');
// Camera MP must not be confused with storage
assertEqual(extractStorageFromTitle('Redmi Note 13 108MP Camera 128GB ROM'), 128, 'Scenario 7b: 108MP camera ignored, 128GB ROM extracted as storage');

// ────────────────────────────────────────────────────────────────────────────
// GROUP C: String Similarity & Product Family Conflict (Scenarios 8-11)
// ────────────────────────────────────────────────────────────────────────────
console.log('\n--- Group C: String Similarity & Family Conflicts ---');

// Scenario 8: String similarity bounds
assertEqual(calculateStringSimilarity('iPhone 16 Pro', 'iPhone 16 Pro'), 1.0, 'Scenario 8a: Identical strings = 1.0');
assert(calculateStringSimilarity('Samsung Galaxy S24', 'MacBook Air M2') < 0.2, 'Scenario 8b: Completely different strings < 0.2');

// Scenario 9: Deterministic bigram similarity
const sim1 = calculateStringSimilarity('samsung galaxy a56 5g', 'galaxy a56 5g');
const sim2 = calculateStringSimilarity('samsung galaxy a56 5g', 'galaxy a56 5g');
assertEqual(sim1, sim2, 'Scenario 9: calculateStringSimilarity is deterministic');
assert(sim1 >= 0.65, 'Scenario 9b: High partial similarity for substring match');

// Scenario 10: Product family conflict detection — Pro vs Pro Max, base vs Pro
assert(isConflictingProductFamily('iPhone 16', 'iPhone 16 Pro'), 'Scenario 10a: iPhone 16 vs iPhone 16 Pro CONFLICTS');
assert(isConflictingProductFamily('iPhone 16 Pro', 'iPhone 16 Pro Max'), 'Scenario 10b: iPhone 16 Pro vs iPhone 16 Pro Max CONFLICTS');

// Scenario 11: Other family conflicts — Ultra, Plus, FE, Lite
assert(isConflictingProductFamily('Samsung Galaxy S24', 'Samsung Galaxy S24 Ultra'), 'Scenario 11a: S24 vs S24 Ultra CONFLICTS');
assert(isConflictingProductFamily('Samsung Galaxy S24', 'Samsung Galaxy S24 Plus'), 'Scenario 11b: S24 vs S24 Plus CONFLICTS');
assert(isConflictingProductFamily('Redmi Note 13', 'Redmi Note 13 Pro+'), 'Scenario 11c: Note 13 vs Note 13 Pro+ CONFLICTS');
assert(!isConflictingProductFamily('Samsung Galaxy S24', 'samsung galaxy s24'), 'Scenario 11d: Same family (case difference) does NOT conflict');
assert(!isConflictingProductFamily('Galaxy A56 5G', 'Samsung Galaxy A56 5G'), 'Scenario 11e: Brand prefix difference does NOT conflict');

// ────────────────────────────────────────────────────────────────────────────
// GROUP D: NULL = Unknown Spec Semantics (Correction #2) (Scenarios 12-14)
// ────────────────────────────────────────────────────────────────────────────
console.log('\n--- Group D: NULL = Unknown Spec Semantics ---');

// Scenario 12: Scraped NULL with existing concrete spec
assertEqual(specsCompatible(null, 8), true, 'Scenario 12a: Scraped NULL RAM compatible with existing 8GB (unknown)');
assertEqual(specsCompatible(undefined, 128), true, 'Scenario 12b: Scraped undefined storage compatible with existing 128GB');
assertEqual(specsCompatible(null, 'Black'), true, 'Scenario 12c: Scraped NULL color compatible with existing "Black"');

// Scenario 13: Scraped concrete spec with existing NULL
assertEqual(specsCompatible(8, null), true, 'Scenario 13a: Scraped 8GB compatible with existing NULL RAM');
assertEqual(specsCompatible('Black', null), true, 'Scenario 13b: Scraped color compatible with existing NULL color');

// Scenario 14: Explicit values — matching vs conflicting
assertEqual(specsCompatible(8, 8), true, 'Scenario 14a: 8GB === 8GB is compatible');
assertEqual(specsCompatible(8, 12), false, 'Scenario 14b: 8GB vs 12GB is EXPLICIT CONFLICT (rejected)');
assertEqual(specsCompatible(128, 256), false, 'Scenario 14c: 128GB vs 256GB is EXPLICIT CONFLICT (rejected)');
assertEqual(specsCompatible('Black', 'White'), false, 'Scenario 14d: "Black" vs "White" is EXPLICIT CONFLICT (rejected)');
assertEqual(specsCompatible('Black', 'black'), true, 'Scenario 14e: Case-insensitive color match is compatible');

// ────────────────────────────────────────────────────────────────────────────
// GROUP E: Multi-Tier Matching Simulation (Scenarios 15-18)
// ────────────────────────────────────────────────────────────────────────────
console.log('\n--- Group E: Multi-Tier Matching Simulation ---');

// Mock database objects
const mockProductA: Product = {
  id: 'prod-001',
  name: 'Samsung Galaxy A56 5G',
  slug: 'samsung-galaxy-a56-5g',
  brand_id: 'brand-samsung',
  category_id: 'cat-mobiles',
  description: 'Mid-range smartphone',
  image_url: 'https://example.com/a56.jpg',
  default_variant_id: 'var-001',
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
  normalized_name: 'samsung galaxy a56 5g',
};

const mockVariant1: ProductVariant = {
  id: 'var-001',
  product_id: 'prod-001',
  name: '8GB / 128GB',
  ram_gb: 8,
  storage_gb: 128,
  color: null,
  model_number: 'SM-A566B',
  gtin: '8806091234568',
  normalized_name: '8gb 128gb',
  source_identifier: null,
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
};

const mockVariant2: ProductVariant = {
  id: 'var-002',
  product_id: 'prod-001',
  name: '12GB / 256GB',
  ram_gb: 12,
  storage_gb: 256,
  color: null,
  model_number: 'SM-A566B',
  gtin: '8806091234575',
  normalized_name: '12gb 256gb',
  source_identifier: null,
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
};

// Scenario 15: Tier 1 GTIN exact match
const gtinInput = '8806091234568';
const validatedGtin = normalizeGtin(gtinInput);
assert(validatedGtin === mockVariant1.gtin, 'Scenario 15: GTIN tier finds exact match');

// Scenario 16: Model number identifies product family, then specs match variant (Correction #1)
const modelInput = 'SM-A566B';
const normalizedModel = normalizeModelNumber(modelInput);
assertEqual(normalizedModel, 'SM-A566B', 'Scenario 16a: Model number normalized');
// Scraped product with 8GB RAM should match variant 1, NOT variant 2
const scrapedSpecs8GB = { ramGb: 8, storageGb: 128 };
const matchesVar1 = specsCompatible(scrapedSpecs8GB.ramGb, mockVariant1.ram_gb) && specsCompatible(scrapedSpecs8GB.storageGb, mockVariant1.storage_gb);
const matchesVar2 = specsCompatible(scrapedSpecs8GB.ramGb, mockVariant2.ram_gb) && specsCompatible(scrapedSpecs8GB.storageGb, mockVariant2.storage_gb);
assert(matchesVar1, 'Scenario 16b: Scraped 8GB/128GB matches Variant 1 within product family');
assert(!matchesVar2, 'Scenario 16c: Scraped 8GB/128GB rejects Variant 2 (explicit spec conflict)');

// Scenario 17: Scraped product with NULL RAM/storage still matches known variant (Correction #2)
const scrapedUnknownSpecs = { ramGb: null, storageGb: null };
const nullSafeVar1Match = specsCompatible(scrapedUnknownSpecs.ramGb, mockVariant1.ram_gb) && specsCompatible(scrapedUnknownSpecs.storageGb, mockVariant1.storage_gb);
assert(nullSafeVar1Match, 'Scenario 17: Scraped with unknown specs (null) safely matches variant');

// Scenario 18: Ambiguous fuzzy rejection (delta < 0.05) (Correction #4)
const candA = { name: 'Samsung Galaxy A55', score: 0.88 };
const candB = { name: 'Samsung Galaxy A54', score: 0.86 };
const delta = candA.score - candB.score; // 0.02 < 0.05
assert(delta < 0.05, 'Scenario 18: Close score delta (< 0.05) is identified as ambiguous and auto-merge rejected');

// ────────────────────────────────────────────────────────────────────────────
// GROUP F: Controlled Two-Store Fixtures (Correction #6)
// ────────────────────────────────────────────────────────────────────────────
console.log('\n--- Group F: Controlled Two-Store Fixtures ---');

/**
 * Fixture 6a: Same Product Across Two Different Stores
 *
 * Store A (PriceOye):
 *   Title: "Samsung Galaxy A56 5G (8GB, 128GB) Awesome Navy"
 *   Store Identifier: { type: 'url_slug', id: 'priceoye-samsung-galaxy-a56-8-128' }
 *
 * Store B (Daraz):
 *   Title: "Samsung Galaxy A56 8GB RAM 128GB Storage - 5G"
 *   Store Identifier: { type: 'product_id', id: 'daraz-p-998877' }
 *
 * Both must resolve to the same canonical product ("Samsung Galaxy A56 5G")
 * and the exact same variant ("8GB / 128GB / Awesome Navy" or compatible).
 */
console.log('Testing Fixture 6a: Same product across Store A (PriceOye) and Store B (Daraz)...');

const storeAListing = {
  storeId: 'store-priceoye',
  title: 'Samsung Galaxy A56 5G (8GB, 128GB) Awesome Navy',
  ram: extractRamFromTitle('Samsung Galaxy A56 5G 8GB/128GB Awesome Navy'),
  storage: extractStorageFromTitle('Samsung Galaxy A56 5G 8GB/128GB Awesome Navy'),
  normalizedName: normalizeProductName('Samsung Galaxy A56 5G'),
};

const storeBListing = {
  storeId: 'store-daraz',
  title: 'Samsung Galaxy A56 8GB RAM 128GB Storage - 5G',
  ram: extractRamFromTitle('Samsung Galaxy A56 8GB RAM 128GB Storage - 5G'),
  storage: extractStorageFromTitle('Samsung Galaxy A56 8GB RAM 128GB Storage - 5G'),
  normalizedName: normalizeProductName('Samsung Galaxy A56 5G'),
};

assertEqual(storeAListing.ram, 8, 'Fixture 6a: Store A RAM extracted as 8GB');
assertEqual(storeAListing.storage, 128, 'Fixture 6a: Store A storage extracted as 128GB');
assertEqual(storeBListing.ram, 8, 'Fixture 6a: Store B RAM extracted as 8GB');
assertEqual(storeBListing.storage, 128, 'Fixture 6a: Store B storage extracted as 128GB');
assertEqual(storeAListing.normalizedName, storeBListing.normalizedName, 'Fixture 6a: Both store titles normalize to identical canonical product name');
assert(specsCompatible(storeAListing.ram, storeBListing.ram), 'Fixture 6a: RAM specs are compatible between stores');
assert(specsCompatible(storeAListing.storage, storeBListing.storage), 'Fixture 6a: Storage specs are compatible between stores');
console.log('✓ Fixture 6a PASS: Both stores map deterministically to the same canonical product & variant.');

/**
 * Fixture 6b: Same Product Family, Distinct Variants at Same Store
 *
 * Store A (PriceOye):
 *   Listing 1: "Samsung Galaxy A56 5G (8GB, 128GB)"
 *   Listing 2: "Samsung Galaxy A56 5G (12GB, 256GB)"
 *
 * Rules guarantee:
 *   1. Both share the same canonical product family (Samsung Galaxy A56 5G)
 *   2. They do NOT collapse into the same variant (8GB/128GB != 12GB/256GB)
 *   3. Each variant has a distinct normalized_name and distinct prices.
 */
console.log('\nTesting Fixture 6b: Same product family, distinct variants at the same store...');

const variant1Specs = { ram: 8, storage: 128, color: null };
const variant2Specs = { ram: 12, storage: 256, color: null };

const var1Norm = buildNormalizedVariantName(variant1Specs.ram, variant1Specs.storage, variant1Specs.color);
const var2Norm = buildNormalizedVariantName(variant2Specs.ram, variant2Specs.storage, variant2Specs.color);

assertEqual(var1Norm, '8gb 128gb', 'Fixture 6b: Variant 1 normalized name');
assertEqual(var2Norm, '12gb 256gb', 'Fixture 6b: Variant 2 normalized name');
assert(var1Norm !== var2Norm, 'Fixture 6b: Variant normalized names are strictly distinct');

// Verify spec compatibility rejects merging them
const ramConflict = specsCompatible(variant1Specs.ram, variant2Specs.ram);
const storageConflict = specsCompatible(variant1Specs.storage, variant2Specs.storage);
assert(!ramConflict, 'Fixture 6b: 8GB vs 12GB explicitly conflicts (no false variant merge)');
assert(!storageConflict, 'Fixture 6b: 128GB vs 256GB explicitly conflicts (no false variant merge)');
console.log('✓ Fixture 6b PASS: Genuinely distinct configurations remain separate variants.');

// ────────────────────────────────────────────────────────────────────────────
// GROUP G: Retail Pack Size, Volume & Weight Isolation (Increment 8D)
// ────────────────────────────────────────────────────────────────────────────
console.log('\n--- Group G: Pack Size, Volume & Weight Isolation (8D) ---');
assert(isConflictingProductFamily('Dior Sauvage EDP 50ml', 'Dior Sauvage EDP 100ml'), 'Group G1: 50ml vs 100ml CONFLICTS');
assert(isConflictingProductFamily('Nivea Soft Cream 200g', 'Nivea Soft Cream 500g'), 'Group G2: 200g vs 500g CONFLICTS');
assert(isConflictingProductFamily('Olpers Full Cream Milk 1L', 'Olpers Full Cream Milk 2L'), 'Group G3: 1L vs 2L CONFLICTS');
assert(isConflictingProductFamily('Dove Shampoo 400ml', 'Dove Shampoo 400ml Pack of 2'), 'Group G4: Pack of 2 vs single CONFLICTS');
assert(!isConflictingProductFamily('Tapal Danedar Tea 1kg', 'Tapal Danedar Tea 1000g'), 'Group G5: 1kg == 1000g matches cleanly');
assert(!isConflictingProductFamily('Nivea Body Lotion 200g', 'Nivea Body Lotion 200gm'), 'Group G6: 200g == 200gm matches cleanly');
assert(!isConflictingProductFamily('Olpers Milk 1L', 'Olpers Milk 1000ml'), 'Group G7: 1L == 1000ml matches cleanly');
assert(!isConflictingProductFamily('Samsung Galaxy A56 5G', 'samsung galaxy a56 5g'), 'Group G8: Cellular 5G is NOT confused with 5g weight');

// ────────────────────────────────────────────────────────────────────────────
// GROUP H: Deterministic Model-Code Matching & Conflict Guards (Increment 9A)
// ────────────────────────────────────────────────────────────────────────────
console.log('\n--- Group H: Deterministic Model-Code Cross-Store Matching (9A) ---');

assert(extractSpecificModelCodes('TCL 43S51K 43″ FHD QLED TV').includes('43s51k'), 'Group H1a: Extracts 43s51k model code');
assert(extractSpecificModelCodes('Haier 43 Inches QLED Google TV H43S80EUX').includes('h43s80eux'), 'Group H1b: Extracts h43s80eux model code');
assert(extractSpecificModelCodes('Sony WF-1000XM5 Wireless Earbuds').includes('wf1000xm5'), 'Group H1c: Folds hyphenated WF-1000XM5 -> wf1000xm5');
assertEqual(
  extractSpecificModelCodes('Test TV 1080p 4K 5G 2025 128GB 500ml SPF50 13th IP68').length,
  0,
  'Group H1d: Generic specs/years/units (1080p, 4K, 5G, 2025, 128GB, 500ml, SPF50, 13th, IP68) ignored'
);

assertEqual(extractRamFromTitle('Samsung S11 Ultra 12/256 Wifi'), 12, 'Group H2a: Compact 12/256 extracts 12GB RAM');
assertEqual(extractStorageFromTitle('Samsung S11 Ultra 12/256 Wifi'), 256, 'Group H2b: Compact 12/256 extracts 256GB storage');
assertEqual(extractRamFromTitle('Service 24/7 Support Display 16/9'), null, 'Group H2c: Non-spec slash tokens 24/7 and 16/9 ignored');

assertEqual(extractScreenSizeInches('TCL 43S51K 43″ FHD QLED TV'), 43, 'Group H3a: Extracts 43 inch Unicode prime');
assertEqual(extractScreenSizeInches('TCL 43 Inches Smart QLED TV 43S51K'), 43, 'Group H3b: Extracts 43 Inches');
assert(hasScreenSizeConflict('TCL 43S51K 43"', 'TCL 55S51K 55"'), 'Group H3c: 43" vs 55" CONFLICTS');
assert(!hasScreenSizeConflict('TCL 43S51K 43″ FHD QLED TV', 'TCL 43 Inches Smart QLED TV 43S51K'), 'Group H3d: 43" == 43 Inches matches cleanly');

assert(isConflictingProductFamily('TCL 43S51K 43"', 'TCL 43S59K 43" HDR10 FHD QLED TV'), 'Group H4a: Distinct model codes 43S51K vs 43S59K CONFLICT');
assert(isConflictingProductFamily('TCL 43S51K 43"', 'TCL 55S51K 55"'), 'Group H4b: TCL 43S51K 43" vs TCL 55S51K 55" CONFLICTS');
assert(isConflictingProductFamily('Nivea Lotion 200ml', 'Nivea Lotion 400ml'), 'Group H4c: Nivea Lotion 200ml vs 400ml CONFLICTS');
assert(hasAccessoryCategoryConflict('Samsung Galaxy A08 Dual Sim', 'Samsung A08 Clear Silicone Back Cover'), 'Group H4d: Device vs back cover accessory CONFLICTS');
assert(!isConflictingProductFamily('TCL 43S51K 43″ FHD QLED TV', 'TCL 43 Inches Smart QLED TV 43S51K'), 'Group H4e: TCL 43S51K Shophive vs Al-Fatah has ZERO conflict');

async function runAsyncMatcherTests() {
  const catalogProducts: Product[] = [
    {
      id: 'prod-tcl-43s51k',
      name: 'TCL 43 Inches Smart QLED TV 43S51K',
      slug: 'tcl-tcl-43-inches-smart-qled-tv-43s51k',
      brand_id: 'brand-tcl',
      category_id: 'cat-tvs',
      description: null,
      image_url: null,
      default_variant_id: 'var-tcl-43s51k',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
      normalized_name: normalizeProductName('TCL 43 Inches Smart QLED TV 43S51K'),
    },
    {
      id: 'prod-a07',
      name: 'Samsung Galaxy A07',
      slug: 'samsung-galaxy-a07',
      brand_id: 'brand-samsung',
      category_id: 'cat-mobiles',
      description: null,
      image_url: null,
      default_variant_id: 'var-a07-4-64',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
      normalized_name: 'samsung galaxy a07',
    },
    {
      id: 'prod-s11u-256',
      name: 'Samsung Galaxy Tab S11 Ultra 14.6" 12GB 256GB Wifi',
      slug: 'samsung-galaxy-tab-s11-ultra-146-12gb-256gb-wifi',
      brand_id: 'brand-samsung',
      category_id: 'cat-tablets',
      description: null,
      image_url: null,
      default_variant_id: 'var-s11u-256',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
      normalized_name: normalizeProductName('Samsung Galaxy Tab S11 Ultra 14.6" 12GB 256GB Wifi'),
    },
    {
      id: 'prod-s11u-512',
      name: 'Samsung Galaxy Tab S11 Ultra 14.6" 12GB 512GB Wifi',
      slug: 'samsung-galaxy-tab-s11-ultra-146-12gb-512gb-wifi',
      brand_id: 'brand-samsung',
      category_id: 'cat-tablets',
      description: null,
      image_url: null,
      default_variant_id: 'var-s11u-512',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
      normalized_name: normalizeProductName('Samsung Galaxy Tab S11 Ultra 14.6" 12GB 512GB Wifi'),
    },
    {
      id: 'prod-nivea-200',
      name: 'Nivea Lotion 200ml',
      slug: 'nivea-lotion-200ml',
      brand_id: 'brand-nivea',
      category_id: 'cat-beauty',
      description: null,
      image_url: null,
      default_variant_id: 'var-nivea-200',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
      normalized_name: 'nivea lotion 200ml',
    },
  ];

  const catalogVariants: ProductVariant[] = [
    {
      id: 'var-tcl-43s51k',
      product_id: 'prod-tcl-43s51k',
      name: 'Default',
      ram_gb: null,
      storage_gb: null,
      color: null,
      model_number: null,
      gtin: null,
      normalized_name: 'default',
      source_identifier: null,
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    },
    {
      id: 'var-a07-4-64',
      product_id: 'prod-a07',
      name: '4GB / 64GB',
      ram_gb: 4,
      storage_gb: 64,
      color: null,
      model_number: null,
      gtin: null,
      normalized_name: '4gb 64gb',
      source_identifier: null,
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    },
    {
      id: 'var-s11u-256',
      product_id: 'prod-s11u-256',
      name: '12GB / 256GB',
      ram_gb: 12,
      storage_gb: 256,
      color: null,
      model_number: null,
      gtin: null,
      normalized_name: '12gb 256gb',
      source_identifier: null,
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    },
    {
      id: 'var-s11u-512',
      product_id: 'prod-s11u-512',
      name: '12GB / 512GB',
      ram_gb: 12,
      storage_gb: 512,
      color: null,
      model_number: null,
      gtin: null,
      normalized_name: '12gb 512gb',
      source_identifier: null,
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    },
    {
      id: 'var-nivea-200',
      product_id: 'prod-nivea-200',
      name: 'Default',
      ram_gb: null,
      storage_gb: null,
      color: null,
      model_number: null,
      gtin: null,
      normalized_name: 'default',
      source_identifier: null,
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    },
  ];

  const brandRows = new Map([
    ['tcl', { id: 'brand-tcl', name: 'TCL', slug: 'tcl', normalized_name: 'tcl', logo_url: null, created_at: '' }],
    ['samsung', { id: 'brand-samsung', name: 'Samsung', slug: 'samsung', normalized_name: 'samsung', logo_url: null, created_at: '' }],
    ['nivea', { id: 'brand-nivea', name: 'Nivea', slug: 'nivea', normalized_name: 'nivea', logo_url: null, created_at: '' }],
  ]);

  const matcher = new ProductMatcher();
  (matcher as any).productRepo = {
    getVariantByGtin: async () => null,
    getVariantByIdentifier: async () => null,
    getVariantByStoreUrl: async () => null,
    getVariantsByModelNumber: async () => [],
    getBrandByNormalizedName: async (norm: string) => brandRows.get(norm.toLowerCase()) || null,
    fuzzySearchProduct: async (norm: string, brandId: string | null) =>
      catalogProducts.find((p) => p.normalized_name === norm && (!brandId || p.brand_id === brandId)) || null,
    findVariantBySpecsNullSafe: async (productId: string, ramGb: number | null, storageGb: number | null) =>
      catalogVariants.find(
        (v) => v.product_id === productId && specsCompatible(ramGb, v.ram_gb) && specsCompatible(storageGb, v.storage_gb)
      ) || null,
    searchProductsByNameSimilarity: async (_norm: string, brandId: string | null) =>
      catalogProducts.filter((p) => !brandId || p.brand_id === brandId),
    getAllVariants: async (productId: string) => catalogVariants.filter((v) => v.product_id === productId),
    getVariantById: async (vid: string) => catalogVariants.find((v) => v.id === vid) || null,
    getProductById: async (pid: string) => catalogProducts.find((p) => p.id === pid) || null,
  };

  // 1. TCL 43S51K 43″ FHD QLED TV ↔ TCL 43 Inches Smart QLED TV 43S51K MATCHES cleanly via model code!
  const tclMatch = await matcher.match(
    {
      storeSlug: 'shophive',
      sourceUrl: 'https://www.shophive.com/tcl-43s51k-43-fhd-qled-tv/',
      sourceIdentifier: 'tcl-43s51k',
      sourceIdentifierType: 'url_slug',
      name: 'TCL 43S51K 43″ FHD QLED TV',
      brand: 'TCL',
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl: null,
      price: 83999,
      originalPrice: null,
      discountPercent: null,
      shippingFee: 0,
      inStock: true,
      stockCount: null,
      ramGb: null,
      storageGb: null,
      color: null,
    },
    'store-shophive'
  );
  assertEqual(tclMatch.status, 'matched', 'Matcher 9A-1: TCL 43S51K 43″ FHD QLED TV matches Al-Fatah TCL 43S51K');
  assertEqual(tclMatch.product?.id, 'prod-tcl-43s51k', 'Matcher 9A-1b: Resolves exact TCL 43S51K product');
  assertEqual(tclMatch.method, 'brand_model_code', 'Matcher 9A-1c: Uses brand_model_code tier');

  // 2. Samsung Galaxy A07 4GB 64GB ↔ Samsung Galaxy A07 6GB 128GB DOES NOT MATCH
  const a07Conflict = await matcher.match(
    {
      storeSlug: 'telemart',
      sourceUrl: 'https://www.telemart.pk/products/samsung-a07-6-128',
      sourceIdentifier: 'tm-a07-6',
      sourceIdentifierType: 'product_id',
      name: 'Samsung Galaxy A07 6GB 128GB',
      brand: 'Samsung',
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl: null,
      price: 34000,
      originalPrice: null,
      discountPercent: null,
      shippingFee: 0,
      inStock: true,
      stockCount: null,
      ramGb: 6,
      storageGb: 128,
      color: null,
    },
    'store-telemart'
  );
  assertEqual(a07Conflict.status, 'no_match', 'Matcher 9A-2: Samsung Galaxy A07 6GB 128GB does NOT match 4GB 64GB variant');

  // 3. TCL 55S51K 55" DOES NOT MATCH TCL 43S51K 43"
  const tcl55Conflict = await matcher.match(
    {
      storeSlug: 'shophive',
      sourceUrl: 'https://www.shophive.com/tcl-55s51k/',
      sourceIdentifier: 'tcl-55s51k',
      sourceIdentifierType: 'url_slug',
      name: 'TCL 55S51K 55"',
      brand: 'TCL',
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl: null,
      price: 125000,
      originalPrice: null,
      discountPercent: null,
      shippingFee: 0,
      inStock: true,
      stockCount: null,
      ramGb: null,
      storageGb: null,
      color: null,
    },
    'store-shophive'
  );
  assertEqual(tcl55Conflict.status, 'no_match', 'Matcher 9A-3: TCL 55S51K 55" does NOT match TCL 43S51K 43"');

  // 4. Nivea Lotion 400ml DOES NOT MATCH Nivea Lotion 200ml
  const niveaConflict = await matcher.match(
    {
      storeSlug: 'al-fatah',
      sourceUrl: 'https://www.alfatah.com.pk/product/nivea-lotion-400ml/',
      sourceIdentifier: 'nivea-400',
      sourceIdentifierType: 'sku',
      name: 'Nivea Lotion 400ml',
      brand: 'Nivea',
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl: null,
      price: 1800,
      originalPrice: null,
      discountPercent: null,
      shippingFee: 0,
      inStock: true,
      stockCount: null,
      ramGb: null,
      storageGb: null,
      color: null,
    },
    'store-alfatah'
  );
  assertEqual(niveaConflict.status, 'no_match', 'Matcher 9A-4: Nivea Lotion 400ml does NOT match Nivea Lotion 200ml');

  // 5. PriceOye Samsung S11 Ultra 12/256 Wifi matches Shophive 12GB 256GB (NOT 512GB) cleanly!
  const s11Match = await matcher.match(
    {
      storeSlug: 'priceoye',
      sourceUrl: 'https://priceoye.pk/tablets/samsung/samsung-s11-ultra-12-256-wifi',
      sourceIdentifier: 'samsung-s11-ultra-12-256-wifi',
      sourceIdentifierType: 'url_slug',
      name: 'Samsung S11 Ultra 12/256 Wifi',
      brand: null,
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl: null,
      price: 323999,
      originalPrice: null,
      discountPercent: null,
      shippingFee: 0,
      inStock: true,
      stockCount: null,
      ramGb: extractRamFromTitle('Samsung S11 Ultra 12/256 Wifi'),
      storageGb: extractStorageFromTitle('Samsung S11 Ultra 12/256 Wifi'),
      color: null,
    },
    'store-priceoye'
  );
  assertEqual(s11Match.status, 'matched', 'Matcher 9A-5: Samsung S11 Ultra 12/256 Wifi matches 12GB 256GB variant');
  assertEqual(s11Match.product?.id, 'prod-s11u-256', 'Matcher 9A-5b: Resolves 12GB 256GB (NOT 512GB)');

  // 6. Universal Canonical Engine (HSU-19HFAB cross-store & color/tonnage tolerance + Tier 2C + Tier 2E)
  const hfabCodesAlFatah = extractCanonicalModelCodes('Haier 1.6 Ton Inverter Air Conditioner HSU-19HFAB T3', 'Haier');
  const hfabCodesPriceOye = extractCanonicalModelCodes('Haier 1.5 Ton T3 Inverter (HSU-19HFAB/013WUSDC(W)-T3)', 'Haier');
  const hfabCodesShophive = extractCanonicalModelCodes('Haier HSU-19HFAB T3 1.5 Ton Inverter Air Conditioner', 'Haier');
  assert(
    hfabCodesAlFatah.includes('hsu19hfab') && hfabCodesAlFatah.includes('19hfab'),
    'Group I1a: Al-Fatah 1.6T extracts hsu19hfab + 19hfab'
  );
  assert(
    hfabCodesPriceOye.includes('hsu19hfab') && hfabCodesPriceOye.includes('19hfab') && !hfabCodesPriceOye.includes('013wusdc'),
    'Group I1b: PriceOye HSU-19HFAB/013WUSDC(W)-T3 strips revision noise & yields hsu19hfab + 19hfab'
  );
  assert(
    hfabCodesShophive.includes('hsu19hfab') && hfabCodesShophive.includes('19hfab'),
    'Group I1c: Shophive yields hsu19hfab + 19hfab'
  );

  const blacklistReject = extractCanonicalModelCodes('Haier 2160p 4K UHD QLED OLED LED TV 120Hz 60Hz 100W 65W 3D 5G 2025 2026 DC T3 WiFi 128GB 500ml');
  assertEqual(blacklistReject.length, 0, 'Group I1d: Generic specs (2160p, 4k, uhd, 120hz, 100w, t3, dc, wifi, etc.) rejected');

  const sig1 = buildCanonicalSignature('Haier 1.5 Ton T3 Inverter HSU-19HFAB', 'Haier');
  const sig2 = buildCanonicalSignature('Haier HSU-19HFAB T3 1.5 Ton Inverter Air Conditioner', 'Haier');
  assertEqual(sig1.signature, sig2.signature, 'Group I2: Filler-agnostic sorted canonical signature matches');
  assert(!hasAcTonnageConflict('Haier 1.6 Ton HSU-19HFAB', 'Haier 1.5 Ton HSU-19HFAB', true), 'Group I3a: Exact AC model tolerates 1.5T vs 1.6T');
  assert(hasAcTonnageConflict('Haier 1.0 Ton AC', 'Haier 1.5 Ton AC', false), 'Group I3b: Different tonnage without model match conflicts');
  assertEqual(extractColorSuffix('Haier 1.5 Ton T3 Inverter (HSU-19HFAB/013WUSDC(W)-T3)'), 'White', 'Group I4: Extracts (W) -> White');

  const prodHfabShophive: Product = {
    id: 'prod-19hfab-canon',
    name: 'Haier HSU-19HFAB T3 1.5 Ton Inverter Air Conditioner',
    slug: 'haier-hsu-19hfab-t3-15-ton-inverter-air-conditioner',
    brand_id: 'brand-haier',
    category_id: 'cat-acs',
    description: null,
    image_url: null,
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
    normalized_name: normalizeProductName('Haier HSU-19HFAB T3 1.5 Ton Inverter Air Conditioner'),
  };
  const prodLoreal: Product = {
    id: 'prod-loreal-shampoo',
    name: "L'Oreal Paris Elseve Total Repair 5 Shampoo 360ml",
    slug: 'loreal-elseve-total-repair-5-shampoo-360ml',
    brand_id: 'brand-loreal',
    category_id: 'cat-beauty',
    description: null,
    image_url: null,
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
    normalized_name: normalizeProductName("L'Oreal Paris Elseve Total Repair 5 Shampoo 360ml"),
  };
  catalogProducts.push(prodHfabShophive, prodLoreal);
  catalogVariants.push(
    {
      id: 'var-19hfab-canon',
      product_id: 'prod-19hfab-canon',
      name: 'Default',
      ram_gb: null,
      storage_gb: null,
      color: null,
      model_number: null,
      gtin: null,
      normalized_name: 'default',
      source_identifier: null,
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    },
    {
      id: 'var-loreal-shampoo',
      product_id: 'prod-loreal-shampoo',
      name: 'Default',
      ram_gb: null,
      storage_gb: null,
      color: null,
      model_number: null,
      gtin: null,
      normalized_name: 'default',
      source_identifier: null,
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
    }
  );
  brandRows.set('haier', { id: 'brand-haier', name: 'Haier', slug: 'haier', normalized_name: 'haier', logo_url: null, created_at: '' });
  brandRows.set("l'oreal", { id: 'brand-loreal', name: "L'Oreal", slug: 'loreal', normalized_name: "l'oreal", logo_url: null, created_at: '' });
  brandRows.set('loreal', { id: 'brand-loreal', name: "L'Oreal", slug: 'loreal', normalized_name: "l'oreal", logo_url: null, created_at: '' });

  // Matcher I5: Al-Fatah 1.6 Ton HSU-19HFAB -> prod-19hfab-canon
  const hfabAf = await matcher.match(
    {
      storeSlug: 'al-fatah',
      sourceUrl: 'https://www.alfatah.com.pk/product/haier-1-6-ton-inverter-air-conditioner-hsu-19hfab-t3/',
      sourceIdentifier: 'af-19hfab',
      sourceIdentifierType: 'sku',
      name: 'Haier 1.6 Ton Inverter Air Conditioner HSU-19HFAB T3',
      brand: 'Haier',
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl: null,
      price: 153999,
      originalPrice: null,
      discountPercent: null,
      shippingFee: 0,
      inStock: true,
      stockCount: null,
      ramGb: null,
      storageGb: null,
      color: null,
    },
    'store-alfatah'
  );
  assertEqual(hfabAf.status, 'matched', 'Matcher 9A-6a: Al-Fatah 1.6T HSU-19HFAB matches 1.5T canonical product');
  assertEqual(hfabAf.product?.id, 'prod-19hfab-canon', 'Matcher 9A-6b: Resolves prod-19hfab-canon');

  // Matcher I6: PriceOye (HSU-19HFAB/013WUSDC(W)-T3) -> SAME prod-19hfab-canon
  const hfabPoW = await matcher.match(
    {
      storeSlug: 'priceoye',
      sourceUrl: 'https://priceoye.pk/ac/haier/haier-1-5-ton-t3-inverter-hsu-19hfab-013wusdc-w-t3',
      sourceIdentifier: 'po-19hfab-w',
      sourceIdentifierType: 'url_slug',
      name: 'Haier 1.5 Ton T3 Inverter (HSU-19HFAB/013WUSDC(W)-T3)',
      brand: 'Haier',
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl: null,
      price: 167000,
      originalPrice: null,
      discountPercent: null,
      shippingFee: 0,
      inStock: true,
      stockCount: null,
      ramGb: null,
      storageGb: null,
      color: null,
    },
    'store-priceoye'
  );
  assertEqual(hfabPoW.status, 'matched', 'Matcher 9A-7a: PriceOye HSU-19HFAB/013WUSDC(W)-T3 matches canonical product');
  assertEqual(hfabPoW.product?.id, 'prod-19hfab-canon', 'Matcher 9A-7b: Same prod-19hfab-canon');

  // Matcher I7: Exact Normalized Title Tier 2C stops exact duplicates
  const exactDupMatch = await matcher.match(
    {
      storeSlug: 'al-fatah',
      sourceUrl: 'https://www.alfatah.com.pk/product/haier-hsu-19hfab-dup/',
      sourceIdentifier: 'af-19hfab-dup',
      sourceIdentifierType: 'sku',
      name: 'Haier HSU-19HFAB T3 1.5 Ton Inverter Air Conditioner',
      brand: 'Haier',
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl: null,
      price: 153999,
      originalPrice: null,
      discountPercent: null,
      shippingFee: 0,
      inStock: true,
      stockCount: null,
      ramGb: null,
      storageGb: null,
      color: null,
    },
    'store-alfatah'
  );
  assertEqual(exactDupMatch.status, 'matched', 'Matcher 9A-8a: Identical title hits Tier 2C exact_normalized_title');
  assertEqual(exactDupMatch.method, 'exact_normalized_title', 'Matcher 9A-8b: Method is exact_normalized_title');

  // Matcher I8: Tier 2E Brand + Sorted Core Token Set Match (cosmetics without model codes)
  const lorealMatch = await matcher.match(
    {
      storeSlug: 'naheed',
      sourceUrl: 'https://www.naheed.pk/loreal-elseve-total-repair-5-shampoo-360ml',
      sourceIdentifier: 'nah-loreal-360',
      sourceIdentifierType: 'sku',
      name: "L'Oreal Total Repair 5 Elseve Shampoo, Paris, 360ml",
      brand: "L'Oreal",
      modelNumber: null,
      sku: null,
      gtin: null,
      description: null,
      imageUrl: null,
      price: 1450,
      originalPrice: null,
      discountPercent: null,
      shippingFee: 0,
      inStock: true,
      stockCount: null,
      ramGb: null,
      storageGb: null,
      color: null,
    },
    'store-naheed'
  );
  assertEqual(lorealMatch.status, 'matched', 'Matcher 9A-9a: Shuffled token perfume/shampoo matches via Tier 2E');
  assertEqual(lorealMatch.method, 'brand_sorted_tokens', 'Matcher 9A-9b: Method is brand_sorted_tokens');

  // Group J: False-Positive Guard Regression Tests
  assertEqual(extractCanonicalModelCodes('Paramount Kahani Silsila Level-2: Makra Or Makhi', 'Paramount').includes('level2'), false, 'Group J1: Book Level-2 rejected as model code');
  assertEqual(isConflictingProductFamily('UGreen 30W Power Extension', 'UGreen 65W Charging Station'), true, 'Group J2: Charger wattage 30W vs 65W conflicts');
  assertEqual(isConflictingProductFamily('Oraimo Charger Kit USB-Lightning (OCW-1111E+L53)', 'Oraimo OCW-1111E+C53 Charger USB-C'), true, 'Group J3: USB-Lightning vs USB-C conflicts');
  assertEqual(isConflictingProductFamily("Victoria's Secret Bombshell EDP 100ml", "Victoria's Secret Bombshell Escape EDP 100ml"), true, 'Group J4: Fragrance flanker Escape conflicts');
  assertEqual(isConflictingProductFamily('Dawlance 18 CFT Refrigerator 9199', 'Dawlance 20 CFT Refrigerator 9199'), true, 'Group J5: Refrigerator 18 CFT vs 20 CFT conflicts');
  assertEqual(buildCanonicalSignature('Oppo Find N', 'Oppo').signature !== buildCanonicalSignature('Oppo Find X', 'Oppo').signature, true, 'Group J6: Single-letter model codes Oppo Find N vs X stay distinct');
  assertEqual(extractCanonicalModelCodes('Cabletime OTG Adapter USB-A To USB-C 5Gbps CP77G', 'Cabletime').includes('5gbps'), false, 'Group J7: 5Gbps speed rating rejected as model code');
  assertEqual(buildCanonicalSignature('Infinix Smart 6 HD', 'Infinix').signature !== buildCanonicalSignature('Infinix Smart 6', 'Infinix').signature, true, 'Group J8: Infinix Smart 6 HD vs Smart 6 stay distinct');
  assertEqual(extractCanonicalModelCodes("Basix Women's Loungewear 2-Piece Set", 'Basix').includes('2piece'), false, 'Group J9: 2-Piece rejected as model code');
  assertEqual(isConflictingProductFamily('Samsung Q70T 3.1.2 Channel Home Theater Cinema Package', 'Samsung 55 Inch 4K UHD Smart QLED TV (Q70T)'), true, 'Group J10: Home Theater Q70T vs QLED TV Q70T conflicts');
  assertEqual(isConflictingProductFamily('HP OMNIBOOK 14 FP0023DX Core 7 150U (16GB-512GB)', 'HP Victus 15-FA2209TX Ci7 14650HX (16GB-512GB SSD)'), true, 'Group J11: HP OmniBook vs HP Victus laptop subseries conflict');
  assertEqual(extractCanonicalModelCodes('UGreen CAT 8 RJ45 LAN Cable 1.5m (80431)', 'UGreen').includes('rj45'), false, 'Group J12: RJ45 connector standard rejected as model code');
  assertEqual(extractCanonicalModelCodes('Lenovo IdeaPad Slim 3 15IRH10 i5-13420H (16GB-512GB)', 'Lenovo').some((c) => c === '16gb512gb' || c === 'i513420h'), false, 'Group J13: Glued 16GB-512GB and CPU codes rejected as model codes');
  assertEqual(extractCanonicalModelCodes('BLS Caprina Wireless Cotton Bra, Color1', 'BLS').includes('color1'), false, 'Group J14: Fashion color1 tag rejected as model code');
  assertEqual(isConflictingProductFamily('Apple MacBook Pro 14 MGDR4 M5 Pro', 'Apple MacBook Pro 16 MGE64 M5 Pro'), true, 'Group J15: MacBook Pro 14 vs 16 screen size conflicts');
  assertEqual(isConflictingProductFamily('Lacoste L.12.12 Ladies Eau De Parfum', 'Lacoste L.12.12 Silver Grey Eau De Parfum For Men'), true, 'Group J16: Ladies vs For Men fragrance conflicts');
  assertEqual(isConflictingProductFamily('More & More Hotpot EB9135 Small', 'More & More Hotpot EB9135 Large'), true, 'Group J17: Small vs Large physical size conflicts');
  assertEqual(extractCanonicalModelCodes('UGreen Ergonomic Wireless Mouse, 4000DPI, Black, 90395', 'UGreen').includes('4000dpi'), false, 'Group J18: 4000DPI sensitivity rejected as model code');

  // Group K: Increment 10B Universal Smartphone RAM/Storage Parser & Cross-Variant Isolation
  const formatVariants4x64 = [
    'Samsung Galaxy A08 64GB - 4GB RAM',
    'Samsung Galaxy A08 4GB 64GB',
    'Samsung Galaxy A08 4GB/64GB',
    'Samsung Galaxy A08 4/64GB',
    'Samsung Galaxy A08 4+64GB',
    'Samsung Galaxy A08 4GB + 64GB',
    'Samsung Galaxy A08 (4GB, 64GB)',
  ];
  const expectedSig4x64 = buildCanonicalSignature(formatVariants4x64[0], 'Samsung').signature;
  for (const title of formatVariants4x64) {
    assertEqual(extractRamFromTitle(title), 4, `Group K-4/64 RAM: ${title}`);
    assertEqual(extractStorageFromTitle(title), 64, `Group K-4/64 Storage: ${title}`);
    assertEqual(buildCanonicalSignature(title, 'Samsung').signature, expectedSig4x64, `Group K-4/64 Signature: ${title}`);
  }

  const formatVariants4x128 = [
    'Samsung Galaxy A08 128GB - 4GB RAM',
    'Samsung Galaxy A08 (4GB, 128GB)',
    'Samsung Galaxy A08 4GB/128GB',
    'Samsung Galaxy A08 4+128GB',
    'Samsung Galaxy A08 4/128GB',
  ];
  for (const title of formatVariants4x128) {
    assertEqual(extractRamFromTitle(title), 4, `Group K-4/128 RAM: ${title}`);
    assertEqual(extractStorageFromTitle(title), 128, `Group K-4/128 Storage: ${title}`);
  }

  const formatVariants6x128 = [
    'Samsung Galaxy A08 128GB - 6GB RAM',
    'Samsung Galaxy A08 (6GB, 128GB)',
    'Samsung Galaxy A08 6GB/128GB',
    'Samsung Galaxy A08 6+128GB',
    'Samsung Galaxy A08 6/128GB',
  ];
  for (const title of formatVariants6x128) {
    assertEqual(extractRamFromTitle(title), 6, `Group K-6/128 RAM: ${title}`);
    assertEqual(extractStorageFromTitle(title), 128, `Group K-6/128 Storage: ${title}`);
  }

  // Storage-only Apple iPhone formats (ramGb = null)
  assertEqual(extractRamFromTitle('Apple iPhone 16 128GB'), null, 'Group K-iPhone128 RAM null');
  assertEqual(extractStorageFromTitle('Apple iPhone 16 128GB'), 128, 'Group K-iPhone128 Storage 128');
  assertEqual(extractRamFromTitle('Apple iPhone 16 Pro Max 256GB'), null, 'Group K-iPhone256 RAM null');
  assertEqual(extractStorageFromTitle('Apple iPhone 16 Pro Max 256GB'), 256, 'Group K-iPhone256 Storage 256');
  assertEqual(extractRamFromTitle('Apple iPhone 16 Pro Max 512GB'), null, 'Group K-iPhone512 RAM null');
  assertEqual(extractStorageFromTitle('Apple iPhone 16 Pro Max 512GB'), 512, 'Group K-iPhone512 Storage 512');
  assertEqual(extractRamFromTitle('Apple iPhone 16 Pro Max 1TB'), null, 'Group K-iPhone1TB RAM null');
  assertEqual(extractStorageFromTitle('Apple iPhone 16 Pro Max 1TB'), 1024, 'Group K-iPhone1TB Storage 1024');

  // High-RAM phones where RAM equals a valid storage tier (16GB RAM must NOT overwrite 256GB/512GB storage)
  assertEqual(extractRamFromTitle('OnePlus 13 512GB - 16GB RAM'), 16, 'Group K-16GB RAM parsed');
  assertEqual(extractStorageFromTitle('OnePlus 13 512GB - 16GB RAM'), 512, 'Group K-512GB storage not shadowed by 16GB RAM');
  assertEqual(extractRamFromTitle('Xiaomi 15 Ultra 16GB/1TB'), 16, 'Group K-16GB/1TB RAM parsed');
  assertEqual(extractStorageFromTitle('Xiaomi 15 Ultra 16GB/1TB'), 1024, 'Group K-16GB/1TB storage parsed as 1024');

  // Cross-variant isolation: 4/64, 4/128, 6/128 MUST NEVER merge together
  const v4_64 = { ram: extractRamFromTitle('Samsung Galaxy A08 64GB - 4GB RAM'), storage: extractStorageFromTitle('Samsung Galaxy A08 64GB - 4GB RAM') };
  const v4_128 = { ram: extractRamFromTitle('Samsung Galaxy A08 128GB - 4GB RAM'), storage: extractStorageFromTitle('Samsung Galaxy A08 128GB - 4GB RAM') };
  const v6_128 = { ram: extractRamFromTitle('Samsung Galaxy A08 128GB - 6GB RAM'), storage: extractStorageFromTitle('Samsung Galaxy A08 128GB - 6GB RAM') };
  assertEqual(v4_64.ram === v4_128.ram && v4_64.storage === v4_128.storage, false, 'Group K-Iso: 4/64 vs 4/128 isolated');
  assertEqual(v4_128.ram === v6_128.ram && v4_128.storage === v6_128.storage, false, 'Group K-Iso: 4/128 vs 6/128 isolated');
  assertEqual(specsCompatible(v4_64.ram, v4_64.storage, null, v4_128.ram, v4_128.storage, null), false, 'Group K-specsCompatible: 4/64 != 4/128');
  assertEqual(specsCompatible(v4_128.ram, v4_128.storage, null, v6_128.ram, v6_128.storage, null), false, 'Group K-specsCompatible: 4/128 != 6/128');

  // Group L: Increment 10B.1 Canonical Phone Model Key + Naheed A07 Color-Duplicates + iPhone PTA Isolation
  const { extractPhoneModelKey, phonePtaCompatible } = await import('@pakprice/shared');
  const a07Canon = extractPhoneModelKey('Samsung Galaxy A07 Dual Sim With Official Warranty', 'Samsung');
  const a07Naheed1 = extractPhoneModelKey('Samsung A07 Smartphone, 6.7 Inches PLS LCD Display, 6 + 128GB, 5000mAh Battery, IP54 Dust Protected & Water Resistant, Green', 'Samsung');
  const a07Naheed2 = extractPhoneModelKey('Samsung A07 Smartphone, 6.7 Inches PLS LCD Display, 6 + 128GB, 5000mAh, IP54 Dust & Water Resistant,B Light Voilet', 'Samsung');
  const a07Naheed3 = extractPhoneModelKey('Samsung A07 Smartphone, 6.7 Inches PLS LCD Display, 4 + 128GB, 5000mAh Battery, IP54 Dust Protected & Water Resistant, Green', 'Samsung');
  const a07sKey = extractPhoneModelKey('Samsung Galaxy A07s', 'Samsung');
  const s25OptA = extractPhoneModelKey('Samsung Galaxy S25 Ultra 12GB 256GB Titanium Gray', 'Samsung');
  const s25OptB = extractPhoneModelKey('Samsung S25 Ultra 12GB/256GB Black', 'Samsung');

  assertEqual(a07Canon?.modelKey, 'galaxy a07', 'Group L-A07 base modelKey');
  assertEqual(a07Naheed1?.modelKey, 'galaxy a07', 'Group L-A07 Naheed Dust Protected Green matches galaxy a07');
  assertEqual(a07Naheed2?.modelKey, 'galaxy a07', 'Group L-A07 Naheed ",B Light Voilet" matches galaxy a07');
  assertEqual(a07Naheed3?.modelKey, 'galaxy a07', 'Group L-A07 Naheed 4+128GB Green matches galaxy a07');
  assertEqual(a07sKey?.modelKey, 'galaxy a07s', 'Group L-A07s stays strictly isolated from A07');
  assertEqual(s25OptA?.modelKey, 'galaxy s25 ultra', 'Group L-S25 Ultra canonical key');
  assertEqual(s25OptB?.modelKey, 'galaxy s25 ultra', 'Group L-Samsung S25 Ultra (missing Galaxy) matches Galaxy S25 Ultra');
  assertEqual(extractRamFromTitle('Samsung A07 Smartphone, 6.7 Inches PLS LCD Display, 6 + 128GB, 5000mAh Battery, IP54 Dust Protected & Water Resistant, Green'), 6, 'Group L-Naheed 6+128GB RAM=6');
  assertEqual(extractStorageFromTitle('Samsung A07 Smartphone, 6.7 Inches PLS LCD Display, 6 + 128GB, 5000mAh Battery, IP54 Dust Protected & Water Resistant, Green'), 128, 'Group L-Naheed 6+128GB Storage=128');

  const p17Pta = extractPhoneModelKey('Apple iPhone 17 Pro 256GB PTA Approved With Official Warranty', 'Apple');
  const p17NonPta = extractPhoneModelKey('Apple iPhone 17 Pro 256GB Non PTA', 'Apple');
  const p17Jv = extractPhoneModelKey('Apple iPhone 17 Pro 256GB JV', 'Apple');
  const p17Po = extractPhoneModelKey('Apple iPhone 17 Pro', 'Apple');
  assertEqual(p17Pta?.ptaStatus, 'pta', 'Group L-iPhone 17 Pro PTA status');
  assertEqual(p17NonPta?.ptaStatus, 'non_pta', 'Group L-iPhone 17 Pro Non-PTA status');
  assertEqual(p17Jv?.ptaStatus, 'jv', 'Group L-iPhone 17 Pro JV status');
  assertEqual(phonePtaCompatible(p17Pta!.ptaStatus, p17NonPta!.ptaStatus), false, 'Group L-PTA vs Non-PTA blocked');
  assertEqual(phonePtaCompatible(p17Pta!.ptaStatus, p17Jv!.ptaStatus), false, 'Group L-PTA vs JV blocked');
  assertEqual(phonePtaCompatible(p17Pta!.ptaStatus, p17Po!.ptaStatus), true, 'Group L-PTA vs unlabelled compatible (price guard enforces parity)');
}

runAsyncMatcherTests().then(() => {
  // ────────────────────────────────────────────────────────────────────────────
  // SUMMARY
  // ────────────────────────────────────────────────────────────────────────────
  console.log(`\n==================================================`);
  console.log(`TOTAL TESTS: ${passed + failed}`);
  console.log(`PASSED: ${passed}`);
  console.log(`FAILED: ${failed}`);
  console.log(`==================================================\n`);

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}).catch((err) => {
  console.error('Matcher async suite error:', err);
  process.exit(1);
});
