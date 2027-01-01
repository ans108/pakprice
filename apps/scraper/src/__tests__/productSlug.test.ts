import { generateProductSlug } from '@pakprice/shared';

let passed = 0;
let failed = 0;

function check(label: string, actual: string, expected: string) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${label}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
  }
}

console.log('=== Product Slug Generator Unit Tests ===');

check('single-word duplicate brand', generateProductSlug('Xiaomi', 'Xiaomi 33W Power Bank'), 'xiaomi-33w-power-bank');
check('multi-word duplicate brand', generateProductSlug('Skin Deep', 'Skin Deep Clinical Gel'), 'skin-deep-clinical-gel');
check('multi-word brand Red N Bed', generateProductSlug('Red N Bed', 'Red N Bed Cotton Bedsheet'), 'red-n-bed-cotton-bedsheet');
check('Unknown brand omitted', generateProductSlug('Unknown', 'Naviforce NF-6119'), 'naviforce-nf-6119');
check('Generic brand omitted', generateProductSlug('Generic', 'USB-C Braided Cable 1m'), 'usb-c-braided-cable-1m');
check('N/A brand omitted', generateProductSlug('N/A', 'HDMI 2.1 Adapter'), 'hdmi-21-adapter');
check('empty brand omitted', generateProductSlug('', 'Samsung Galaxy S26'), 'samsung-galaxy-s26');
check('null brand omitted', generateProductSlug(null, 'Sony WH-1000XM5'), 'sony-wh-1000xm5');
check('item placeholder omitted', generateProductSlug('item', 'HP 15 Laptop'), 'hp-15-laptop');
check('normal non-duplicate brand', generateProductSlug('Apple', 'iPhone 16e'), 'apple-iphone-16e');
check('case-insensitive duplicate brand', generateProductSlug('HP', 'hp 15-fd0000 Laptop'), 'hp-15-fd0000-laptop');

console.log(`Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
