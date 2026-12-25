/**
 * Unit tests for Increment 11B canonical title cleaning, parent-model grouping,
 * Pakistani shopping synonym expansion, and accessory intent detection.
 */

import {
  cleanCanonicalTitle,
  extractBaseModelKey,
  extractRamFromTitle,
  extractStorageFromTitle,
  expandPakistaniSearchQuery,
  hasAccessoryIntent,
  isAccessoryTitle,
  formatRelativeFreshness,
} from '@pakprice/shared';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string, detail?: unknown) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${msg}`, detail !== undefined ? detail : '');
  }
}

console.log('─── Running Canonical Title & Smart Search Tests (Increment 11B) ───\n');

// 1. cleanCanonicalTitle
assert(
  cleanCanonicalTitle('Xiaomi Redmi 17T 5G Dual Sim With Official Warranty') === 'Xiaomi Redmi 17T 5G',
  'Strips Dual Sim With Official Warranty spam cleanly'
);
assert(
  cleanCanonicalTitle('Haier Haier HRF-316 11 Cubic Feet Refrigerator Price in Pakistan - 100% Original Free Shipping') ===
    'Haier HRF-316 11 CFT Refrigerator',
  'Deduplicates consecutive brand, converts Cubic Feet -> CFT, strips spam & trailing dashes'
);
assert(
  cleanCanonicalTitle('Soundpeats Soundpeats Air4 Pro | Free Delivery | Best Price') === 'Soundpeats Air4 Pro',
  'Deduplicates Soundpeats Soundpeats and strips pipe spam'
);
assert(
  cleanCanonicalTitle('Samsung 55 Inches 4K QLED TV (Official Brand Warranty)') === 'Samsung 55 Inch 4K QLED TV',
  'Normalizes Inches -> Inch and drops spam-only parenthetical'
);
assert(
  cleanCanonicalTitle('Guess Originals Type 1 EDP 100ml') === 'Guess Originals Type 1 EDP 100ml',
  'Preserves legitimate brand words like Guess Originals'
);

// 2. extractBaseModelKey — Mobiles (strict differentiators preserved)
const redmi17Base = extractBaseModelKey('Xiaomi Redmi 17', 'Xiaomi', 'mobiles');
const redmi17_8_256 = extractBaseModelKey('Xiaomi Redmi 17 8GB 256GB', 'Xiaomi', 'mobiles');
const redmi17_5g = extractBaseModelKey('Xiaomi Redmi 17 5G', 'Xiaomi', 'mobiles');
const redmi17t_5g = extractBaseModelKey('Xiaomi Redmi 17T 5G Dual Sim With Official Warranty', 'Xiaomi', 'mobiles');
const note17_5g = extractBaseModelKey('Xiaomi Redmi Note 17 5G', 'Xiaomi', 'mobiles');
const note17_pro_5g = extractBaseModelKey('Xiaomi Redmi Note 17 Pro 5G', 'Xiaomi', 'mobiles');
const note17_promax_5g = extractBaseModelKey('Xiaomi Redmi Note 17 Pro Max 5G', 'Xiaomi', 'mobiles');

assert(
  redmi17Base.baseKey !== '' && redmi17Base.baseKey === redmi17_8_256.baseKey,
  'Xiaomi Redmi 17 and Xiaomi Redmi 17 8GB 256GB share the same parent baseKey',
  { a: redmi17Base.baseKey, b: redmi17_8_256.baseKey }
);
assert(
  redmi17_8_256.extractedRamGb === 8 && redmi17_8_256.extractedStorageGb === 256,
  'Extracts 8GB / 256GB variant specs from Xiaomi Redmi 17 8GB 256GB'
);
assert(
  redmi17Base.baseKey !== redmi17_5g.baseKey,
  'Keeps Redmi 17 (4G) distinct from Redmi 17 5G'
);
assert(
  redmi17_5g.baseKey !== redmi17t_5g.baseKey && redmi17Base.baseKey !== redmi17t_5g.baseKey,
  'Keeps Redmi 17T 5G distinct from Redmi 17 and Redmi 17 5G'
);
assert(
  new Set([note17_5g.baseKey, note17_pro_5g.baseKey, note17_promax_5g.baseKey]).size === 3,
  'Keeps Note 17 5G, Note 17 Pro 5G, and Note 17 Pro Max 5G strictly distinct'
);

const a07Naheed = extractBaseModelKey(
  'Samsung A07 Smartphone, 6.7 Inches PLS LCD Display, 6 + 128GB, 5000mAh Battery, Green',
  'Samsung',
  'mobiles'
);
const a07Po = extractBaseModelKey('Samsung Galaxy A07 4GB 64GB', 'Samsung', 'mobiles');
assert(
  a07Naheed.baseKey !== '' && a07Naheed.baseKey === a07Po.baseKey,
  'Groups Naheed Samsung A07 spec-essay with Samsung Galaxy A07',
  { a: a07Naheed.baseKey, b: a07Po.baseKey }
);

// 3. extractBaseModelKey — Haier HRF-316 appliance color-code series unification
const hrfSlash = extractBaseModelKey(
  'Haier HRF-316 EPB / EPC / EPG / EPR E-Star 11 Cubic Feet Double Door Refrigerator With Official Warranty',
  'Haier',
  'refrigerators'
);
const hrfEpba = extractBaseModelKey('Haier HRF-316EPBA 11 CFT Top Mount Refrigerator', 'Haier', 'refrigerators');
const hrfEpra = extractBaseModelKey('Haier 11 CFT Top Mount Refrigerator HRF-316EPRA', 'Haier', 'refrigerators');
const hrfIfga = extractBaseModelKey('Haier HRF-316IFGA 11 CFT Top Mount Inverter Refrigerator', 'Haier', 'refrigerators');
const hrfIpra = extractBaseModelKey('Haier 10 CFT Top Mount Inverter Refrigerator HRF-316IPRA', 'Haier', 'refrigerators');

assert(
  hrfSlash.baseKey !== '' &&
    hrfSlash.baseKey === hrfEpba.baseKey &&
    hrfEpba.baseKey === hrfEpra.baseKey,
  'Unifies Haier HRF-316 EPB/EPC/EPG/EPR, HRF-316EPBA, and HRF-316EPRA under one parent baseKey',
  { slash: hrfSlash.baseKey, epba: hrfEpba.baseKey, epra: hrfEpra.baseKey }
);
assert(
  hrfEpba.variantLabel === 'EPBA - Black' && hrfEpra.variantLabel === 'EPRA - Red',
  'Preserves exact appliance color/finish variant labels (EPBA - Black, EPRA - Red)',
  { epba: hrfEpba.variantLabel, epra: hrfEpra.variantLabel }
);
assert(
  hrfEpba.baseKey !== hrfIfga.baseKey && hrfEpba.baseKey !== hrfIpra.baseKey && hrfIfga.baseKey !== hrfIpra.baseKey,
  'Keeps HRF-316EP (11 CFT), HRF-316IF (11 CFT Inverter), and HRF-316IP (10 CFT Inverter) strictly separate'
);

// 4. Accessories are never parent-merged into phones
const caseItem = extractBaseModelKey('Pitaka Ultra-Slim Case for iPhone 16 Pro - Black/Grey', 'Pitaka', 'electronics');
assert(caseItem.isAccessory === true && caseItem.baseKey === '', 'Excludes phone cases from parent-model merging');
assert(isAccessoryTitle('Apple iPhone 16 Pro Screen Protector') === true, 'Flags screen protectors as accessories');

// 5. Pakistani search synonyms & accessory intent
assert(expandPakistaniSearchQuery('4/64 samsung').sqlQuery.includes('4gb 64gb'), 'Expands 4/64 -> 4gb 64gb');
assert(expandPakistaniSearchQuery('8/256 redmi').sqlQuery.includes('8gb 256gb'), 'Expands 8/256 -> 8gb 256gb');
assert(expandPakistaniSearchQuery('haier 1.5t ac').sqlQuery.includes('1.5 ton') && expandPakistaniSearchQuery('haier 1.5t ac').sqlQuery.includes('air conditioner'), 'Expands 1.5t ac -> 1.5 ton air conditioner');
assert(expandPakistaniSearchQuery('haier fridge 11 cubic feet').sqlQuery.includes('refrigerator') && expandPakistaniSearchQuery('haier fridge 11 cubic feet').sqlQuery.includes('cft'), 'Expands fridge -> refrigerator and cubic feet -> cft');
assert(expandPakistaniSearchQuery('hrf316').sqlQuery.includes('hrf-316') && expandPakistaniSearchQuery('hrf 316').sqlQuery.includes('hrf-316'), 'Normalizes hrf316 / hrf 316 -> hrf-316');
assert(expandPakistaniSearchQuery('soundpeats airbuds').sqlQuery.includes('earbuds'), 'Expands airbuds -> earbuds');
assert(hasAccessoryIntent('iphone 16') === false, 'hasAccessoryIntent false for phone query');
assert(hasAccessoryIntent('iphone 16 case') === true, 'hasAccessoryIntent true for case query');
assert(hasAccessoryIntent('usb-c charger') === true, 'hasAccessoryIntent true for charger query');

// 6. Relative freshness formatter
assert(formatRelativeFreshness(new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()) === 'Updated 3h ago', 'Formats 3h ago cleanly');
assert(formatRelativeFreshness(new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString()) === 'Updated yesterday', 'Formats yesterday cleanly');

// 7. Space-separated RAM + "Mobile Set" + Compound Colors + Dropped "Galaxy"
assert(
  cleanCanonicalTitle('Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set', 'mobiles') ===
    'Samsung S26 Ultra 12 256GB Cobalt Violet',
  'Strips "Mobile Set" suffix cleanly'
);
assert(
  cleanCanonicalTitle('Vivo Y28 8 128GB Smart Phone Handset', 'mobiles') === 'Vivo Y28 8 128GB',
  'Strips "Smart Phone" and "Handset" suffixes cleanly'
);

const s26Naheed = extractBaseModelKey(
  'Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set',
  'Samsung',
  'mobiles'
);
const s26Can = extractBaseModelKey('Samsung Galaxy S26 Ultra', 'Samsung', 'mobiles');
assert(
  s26Naheed.baseKey !== '' &&
    s26Naheed.baseKey === s26Can.baseKey &&
    s26Naheed.parentDisplayName === 'Samsung Galaxy S26 Ultra',
  'Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set maps to Samsung Galaxy S26 Ultra',
  { s26Naheed, s26Can }
);
assert(
  s26Naheed.extractedRamGb === 12 &&
    s26Naheed.extractedStorageGb === 256 &&
    s26Naheed.extractedColor === 'Cobalt Violet',
  'Extracts RAM=12GB, Storage=256GB, and Color=Cobalt Violet cleanly',
  s26Naheed
);

// Space-separated RAM guard against model numbers
assert(extractRamFromTitle('Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set') === 12, 'Extracts 12 from "12 256GB"');
assert(extractStorageFromTitle('Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set') === 256, 'Extracts 256 from "12 256GB"');
assert(extractRamFromTitle('Vivo Y28 8 128GB') === 8, 'Extracts 8 from "8 128GB"');
assert(extractRamFromTitle('Samsung A07 4 64GB') === 4, 'Extracts 4 from "4 64GB"');
assert(extractRamFromTitle('Apple iPhone 16 256GB') === null, 'Does NOT misparse iPhone 16 as 16GB RAM');
assert(extractRamFromTitle('Xiaomi Redmi Note 12 256GB') === null, 'Does NOT misparse Redmi Note 12 as 12GB RAM');
assert(extractRamFromTitle('Xiaomi Redmi 12 128GB') === null, 'Does NOT misparse Redmi 12 as 12GB RAM');
assert(extractRamFromTitle('Xiaomi 12 256GB') === null, 'Does NOT misparse Xiaomi 12 as 12GB RAM');

// 8. Increment 17 — Haier 438 / 538 + Dawlance hyphenated & '+' appliance color suffixes
const h438R = extractBaseModelKey('Haier 15 CFT E-Star Series (HRF-438EPB-R)', 'Haier', 'refrigerators');
const h438W = extractBaseModelKey('Haier HRF-438EPB-W E-STAR Non Inverter Refrigerator', 'Haier', 'refrigerators');
const h438Base = extractBaseModelKey('Haier HRF-438EP Refrigerator', 'Haier', 'refrigerators');
const h438If = extractBaseModelKey('Haier HRF-438 IFGA / IFPA / IFRA Digital Inverter 16 CFT Double Door Refrigerator', 'Haier', 'refrigerators');
assert(
  h438R.baseKey === 'haier|hrf-438ep|refrigerator' &&
    h438W.baseKey === 'haier|hrf-438ep|refrigerator' &&
    h438Base.baseKey === 'haier|hrf-438ep|refrigerator',
  'HRF-438EPB-R, HRF-438EPB-W Non Inverter, and HRF-438EP all map to haier|hrf-438ep|refrigerator',
  { r: h438R.baseKey, w: h438W.baseKey, base: h438Base.baseKey }
);
assert(
  h438R.variantLabel === 'EPB-R (Red)' && h438W.variantLabel === 'EPB-W (White)',
  'Preserves hyphenated color labels EPB-R (Red) and EPB-W (White)',
  { r: h438R.variantLabel, w: h438W.variantLabel }
);
assert(
  h438If.baseKey === 'haier|hrf-438if|refrigerator' && h438If.baseKey !== h438Base.baseKey,
  'HRF-438IF Inverter stays strictly distinct from HRF-438EP',
  h438If.baseKey
);

const h538Multi = extractBaseModelKey('Haier HRF-538 EPB EPC EPG EPR E Star 19 CFT Double Door Refrigerator', 'Haier', 'refrigerators');
const h538Epr = extractBaseModelKey('Haier 18CFT Top Mount Refrigerator HRF-538EPR', 'Haier', 'refrigerators');
const h538Ia = extractBaseModelKey('Haier HRF-538IA 18 CFT Inverter Refrigerator', 'Haier', 'refrigerators');
const h538IaraPlus = extractBaseModelKey('Haier 19 CFT Inverter Anti-bacterial Series (HRF-538IARA+)', 'Haier', 'refrigerators');
assert(
  h538Multi.baseKey === 'haier|hrf-538ep|refrigerator' && h538Epr.baseKey === 'haier|hrf-538ep|refrigerator',
  'HRF-538 EPB EPC EPG EPR 19 CFT and HRF-538EPR 18 CFT both map to haier|hrf-538ep|refrigerator',
  { multi: h538Multi.baseKey, epr: h538Epr.baseKey }
);
assert(
  h538Ia.baseKey === 'haier|hrf-538ia|refrigerator' &&
    h538IaraPlus.baseKey === 'haier|hrf-538ia|refrigerator' &&
    h538Ia.baseKey !== h538Epr.baseKey,
  'HRF-538IA 18 CFT and HRF-538IARA+ 19 CFT both map to haier|hrf-538ia|refrigerator (separate from EP)',
  { ia: h538Ia.baseKey, iara: h538IaraPlus.baseKey }
);
assert(
  h538IaraPlus.variantLabel === 'IARA+ (Red)',
  'Preserves trailing + color label IARA+ (Red)',
  h538IaraPlus.variantLabel
);

const d91999a = extractBaseModelKey('Dawlance 20 CFT Chrome Hairline Black Series (91999)', 'Dawlance', 'refrigerators');
const d91999b = extractBaseModelKey('Dawlance 20 CFT Chrome Pearl Copper Series (91999)', 'Dawlance', 'refrigerators');
assert(
  d91999a.baseKey === d91999b.baseKey && d91999a.variantLabel === 'Hairline Black' && d91999b.variantLabel === 'Pearl Copper',
  'Dawlance 91999 Chrome color finishes unify while preserving Hairline Black / Pearl Copper labels',
  { a: d91999a, b: d91999b }
);

console.log(`\n══════════════════════════════════════════════════`);
console.log(`  RESULTS: ${passed} passed, ${failed} failed`);
console.log(`══════════════════════════════════════════════════\n`);

process.exit(failed > 0 ? 1 : 0);
