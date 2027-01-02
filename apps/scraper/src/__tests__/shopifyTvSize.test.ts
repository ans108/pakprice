import { extractShopifyTvVariantScreenSize } from '../utils/shopifyTvSize';

let passed = 0;
let failed = 0;

function eq<T>(label: string, actual: T, expected: T) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${label}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
  }
}

console.log('=== Shopify TV Variant Screen-Size Extractor Unit Tests ===');

// Multi-variant TV with matched variant option1 ("43 Inch")
const tclS51k = {
  title: 'TCL S51K FHD Google TV with Official Warranty',
  product_type: 'LED TV',
  options: [{ name: 'Size' }],
  variants: [
    { id: 1001, option1: '32 Inch', title: '32 Inch', sku: 'TM-TCL-S51K-32' },
    { id: 1002, option1: '43 Inch', title: '43 Inch', sku: 'TM-TCL-S51K-43' },
  ],
};
eq('Matched 43" variant extracted from option1', extractShopifyTvVariantScreenSize(tclS51k, tclS51k.variants[1]), 43);
eq('Matched 32" variant extracted from option1', extractShopifyTvVariantScreenSize(tclS51k, tclS51k.variants[0]), 32);
eq('Multi-variant with null matchedVariant returns null (never guesses)', extractShopifyTvVariantScreenSize(tclS51k, null), null);

// Bare integer option ("55") when option name is Size
const bareSizeTv = {
  title: 'EcoStar Q964 4K QLED Google TV',
  product_type: 'TV',
  options: [{ name: 'Screen Size' }],
  variants: [
    { id: 2001, option1: '55', title: '55', sku: 'ES-Q964-A' },
    { id: 2002, option1: '65', title: '65', sku: 'ES-Q964-B' },
  ],
};
eq('Bare integer 55" extracted when option name is Screen Size', extractShopifyTvVariantScreenSize(bareSizeTv, bareSizeTv.variants[0]), 55);

// Single-variant TV with size in SKU or body_html
const singleSkuTv = {
  title: 'Dawlance E22 Blaze Series 2K FHD Google TV',
  product_type: 'LED TV',
  options: [{ name: 'Title' }],
  variants: [{ id: 3001, option1: 'Default Title', title: 'Default Title', sku: 'TM-E22-43' }],
};
eq('Single variant extracts SKU trailing size 43', extractShopifyTvVariantScreenSize(singleSkuTv, null), 43);

const singleBodyTv = {
  title: 'EcoStar Q965 4K QLED Google TV',
  product_type: 'QLED TV',
  options: [{ name: 'Title' }],
  body_html: '<table><tr><th>Screen Size</th><td>75 Inches</td></tr></table>',
  variants: [{ id: 4001, option1: 'Default Title', title: 'Default Title', sku: 'ES-Q965' }],
};
eq('Single variant falls back to body_html Screen Size', extractShopifyTvVariantScreenSize(singleBodyTv, singleBodyTv.variants[0]), 75);

// Ignore non-TV products (monitor / laptop / wall mount)
const monitor = {
  title: 'ASUS ROG Swift 27" OLED Gaming Monitor',
  product_type: 'Monitors',
  variants: [{ id: 5001, option1: '27 Inch', title: '27 Inch' }],
};
eq('Non-TV monitor returns null', extractShopifyTvVariantScreenSize(monitor, monitor.variants[0]), null);

const wallMount = {
  title: 'TCL 50 Inch QLED TV Wall Mount Bracket',
  product_type: 'Accessories',
  variants: [{ id: 6001, option1: '50 Inch', title: '50 Inch' }],
};
eq('TV wall mount returns null', extractShopifyTvVariantScreenSize(wallMount, wallMount.variants[0]), null);

// Conflicting option1 vs title -> null (never guess)
const conflicting = {
  title: 'TCL P8L 4K QD-Mini QLED Google TV',
  product_type: 'TV',
  options: [{ name: 'Size' }],
  variants: [{ id: 7001, option1: '55 Inch', title: '65 Inch' }],
};
eq('Conflicting option1 vs title returns null', extractShopifyTvVariantScreenSize(conflicting, conflicting.variants[0]), null);

// Embedded model code inside variant title (e.g. H50S800UX)
const haierVar = {
  title: 'Haier S800UX QLED Google TV',
  product_type: 'Smart TV',
  variants: [{ id: 8001, option1: 'H50S800UX', title: 'H50S800UX' }],
};
eq('Embedded model code H50S800UX extracts 50', extractShopifyTvVariantScreenSize(haierVar, haierVar.variants[0]), 50);

// TV with "voice remote" / "free wall mount" must NOT be excluded, and curly quote 43” / 43inch must match
const tvWithRemote = {
  title: 'TCL S51K FHD Google TV with Voice Remote and Free Wall Mount',
  product_type: 'LED TV',
  options: [{ name: 'Size' }],
  variants: [{ id: 9001, option1: '43\u201d', title: '43\u201d' }],
};
eq('TV with voice remote & free wall mount extracts curly-quote 43”', extractShopifyTvVariantScreenSize(tvWithRemote, tvWithRemote.variants[0]), 43);

const tvGluedInch = {
  title: 'EcoStar Q964 4K QLED Google TV',
  product_type: 'TV',
  variants: [{ id: 9002, option1: '55inch', title: '55inch' }],
};
eq('Glued 55inch extracted cleanly', extractShopifyTvVariantScreenSize(tvGluedInch, tvGluedInch.variants[0]), 55);

console.log(`Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
