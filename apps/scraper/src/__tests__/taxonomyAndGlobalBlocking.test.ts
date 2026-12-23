/**
 * Increment 16 Unit Tests — Catch-All Taxonomy Classifier & Category-Agnostic Global Blocking
 *
 * Verifies:
 *   1. "Vivo V80 Dual Sim With Official Warranty" in electronics -> promoted to mobiles
 *   2. Catch-all accessories (cases, chargers, filters, mounts, straps) are NOT promoted to device categories
 *   3. Clear earbuds/smart-watches/tvs/laptops/tablets/appliances promote accurately
 *   4. Global blocking key ignores category_slug:
 *      - Vivo V80 (electronics) === Vivo V80 (mobiles) === "vivo|0|v80"
 *      - Vivo V80 Silicone Case (electronics) === "vivo|1|v80" (isolated!)
 *      - Vivo V80 Lite 5G & Vivo V80 FE isolated from base Vivo V80
 *      - Samsung Q70T TV isolated from Samsung Q70T Soundbar
 *      - Xiaomi Air Purifier 4 Pro isolated from replacement filter
 */

import {
  classifySpecificCategory,
  isCatchAllCategory,
  buildGlobalBlockingKey,
  classifyDeviceType,
  cleanCanonicalTitle,
} from '@pakprice/shared';

let passed = 0;
let failed = 0;

function assert(cond: boolean, label: string, detail?: unknown) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${label}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${label}`, detail !== undefined ? detail : '');
  }
}

console.log('=== Increment 16 Taxonomy Classifier & Global Blocking Tests ===\n');

// 1. Catch-all detection
assert(isCatchAllCategory('electronics') === true, 'electronics is catch-all');
assert(isCatchAllCategory('other') === true, 'other is catch-all');
assert(isCatchAllCategory('uncategorized') === true, 'uncategorized is catch-all');
assert(isCatchAllCategory('mobiles') === false, 'mobiles is NOT catch-all');
assert(isCatchAllCategory('headphones-audio') === false, 'headphones-audio is NOT catch-all');

// 2. Taxonomy promotion rules
assert(
  classifySpecificCategory(
    'Vivo V80 Dual Sim With Official Warranty',
    'https://www.telemart.pk/products/vivo-v80-dual-sim-with-official-warranty',
    'electronics'
  ) === 'mobiles',
  'Vivo V80 Dual Sim With Official Warranty in electronics promotes to mobiles'
);
assert(
  classifySpecificCategory('Vivo V80 Dual Sim With Official Warranty', null, 'laptops') === null,
  'Does not overwrite already-specific category without force'
);
assert(
  classifySpecificCategory('Vivo V80 Silicone Back Cover Case', null, 'electronics') !== 'mobiles',
  'Vivo V80 Silicone Case is NEVER promoted to mobiles'
);
assert(
  classifySpecificCategory('Samsung Galaxy Tab S10 Lite WiFi', null, 'electronics') === 'tablets',
  'Galaxy Tab S10 promotes to tablets (not mobiles)'
);
assert(
  classifySpecificCategory('QCY T13 Active Noise Cancelling Wireless Earbuds', null, 'electronics') === 'headphones-audio',
  'QCY T13 earbuds in electronics promote to headphones-audio'
);
assert(
  classifySpecificCategory('Amazfit GTR 4 Smart Watch', null, 'electronics') === 'smart-watches',
  'Amazfit smart watch promotes to smart-watches'
);
assert(
  classifySpecificCategory('Apple Watch Silicone Strap 45mm', null, 'electronics') !== 'smart-watches',
  'Watch strap is NOT promoted to smart-watches'
);
assert(
  classifySpecificCategory('TCL 55 Inch 4K QLED Smart TV', null, 'electronics') === 'tvs',
  'TCL 55 Inch QLED Smart TV promotes to tvs'
);
assert(
  classifySpecificCategory('Samsung Q70T 3.1.2 Home Theater Soundbar', null, 'electronics') === 'headphones-audio',
  'Soundbar promotes to headphones-audio (not tvs)'
);
assert(
  classifySpecificCategory('Lenovo LOQ Essential 15IRX11 Gaming Laptop', null, 'electronics') === 'gaming-laptops',
  'Lenovo LOQ Essential promotes to gaming-laptops'
);
assert(
  classifySpecificCategory('Haier 1.5 Ton Inverter Air Conditioner HSU-19HFAB', null, 'electronics') === 'air-conditioners',
  'Haier 1.5 Ton AC promotes to air-conditioners'
);
assert(
  classifySpecificCategory('Xiaomi Smart Air Purifier 4 Pro Filter', null, 'electronics') === 'home-appliances',
  'Air purifier filter stays in home-appliances (never confused with purifier)'
);
assert(
  classifySpecificCategory('Apple 20W USB-C Power Adapter', null, 'electronics') === 'computer-accessories',
  'Power adapter routes to computer-accessories'
);
assert(
  classifySpecificCategory('Asus TUF Gaming 1200W Gold Power Supply', null, 'electronics') !== 'gaming-laptops',
  'PC Power Supply with TUF Gaming name is NOT promoted to gaming-laptops'
);
assert(
  classifySpecificCategory('Asus ROG Strix Z890-F DDR5 WIFI Gaming Motherboard', null, 'electronics') !== 'gaming-laptops',
  'PC Motherboard with ROG Strix name is NOT promoted to gaming-laptops'
);

// 3. Category-agnostic global blocking keys
const v80Elec = buildGlobalBlockingKey(
  'vivo',
  'Vivo V80 Dual Sim With Official Warranty',
  'https://www.telemart.pk/products/vivo-v80-dual-sim-with-official-warranty',
  'electronics'
);
const v80Mob = buildGlobalBlockingKey(
  'vivo',
  'Vivo V80',
  'https://priceoye.pk/mobiles/vivo/vivo-v80',
  'mobiles'
);
const v80Case = buildGlobalBlockingKey(
  'vivo',
  'Vivo V80 Silicone Case',
  null,
  'electronics'
);
const v80Lite = buildGlobalBlockingKey('vivo', 'Vivo V80 Lite 5G', null, 'mobiles');
const v80Fe = buildGlobalBlockingKey('vivo', 'Vivo V80 FE', null, 'mobiles');

assert(v80Elec === 'vivo|0|v80', `Vivo V80 (electronics) -> "vivo|0|v80" (got ${v80Elec})`);
assert(v80Mob === 'vivo|0|v80', `Vivo V80 (mobiles) -> "vivo|0|v80" (got ${v80Mob})`);
assert(v80Elec === v80Mob, 'Vivo V80 in electronics & mobiles share IDENTICAL global blocking key');
assert(v80Case === 'vivo|1|v80' && v80Case !== v80Mob, `Vivo V80 Silicone Case isolated as "vivo|1|v80" (got ${v80Case})`);
assert(v80Lite !== v80Mob && v80Fe !== v80Mob, `Vivo V80 Lite 5G (${v80Lite}) & FE (${v80Fe}) stay separate from Vivo V80`);

// Dropped "Galaxy" & "Mobile Set" still unify globally
const s26Naheed = buildGlobalBlockingKey('samsung', 'Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set', null, 'electronics');
const s26Can = buildGlobalBlockingKey('samsung', 'Samsung Galaxy S26 Ultra', null, 'mobiles');
assert(s26Naheed === 'samsung|0|s26-ultra' && s26Can === 'samsung|0|s26-ultra', 'S26 Ultra global keys match across categories');

// QCY T13 ANC global key
const qcyPo = buildGlobalBlockingKey('qcy', 'QCY T13 ANC Wireless Earphones', null, 'headphones-audio');
const qcySh = buildGlobalBlockingKey('qcy', 'QCY T13 Active Noise Cancelling Wireless Earbuds', null, 'electronics');
assert(qcyPo === 'qcy|0|t13-anc' && qcySh === 'qcy|0|t13-anc', `QCY T13 ANC global keys match across categories (${qcyPo})`);

// Device-type isolation (TV vs Soundbar, Purifier vs Filter, Tab vs Phone)
assert(
  classifyDeviceType('Samsung Q70T 75 Inch 4K QLED TV') === 'tv' &&
    classifyDeviceType('Samsung Q70T 3.1.2 Home Theater Soundbar') === 'soundbar',
  'TV and Soundbar get distinct device types'
);
assert(
  classifyDeviceType('Xiaomi Smart Air Purifier 4 Pro') === 'purifier' &&
    classifyDeviceType('Xiaomi Smart Air Purifier 4 Pro Filter') === 'filter',
  'Air Purifier and Filter get distinct device types'
);
assert(
  cleanCanonicalTitle('Vivo V80 Dual Sim With Official Warranty', 'electronics') === 'Vivo V80',
  'cleanCanonicalTitle strips Dual Sim With Official Warranty from Vivo V80'
);

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
