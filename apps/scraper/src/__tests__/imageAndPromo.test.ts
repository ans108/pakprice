/**
 * Increment 13 Unit Tests — Dead Image Detection, Promo/Bank-Offer Parser & Auto-Expiry
 */

import {
  isDeadOrLegacyImageUrl,
  shouldReplaceProductImageUrl,
  resolveProductImageUpgrade,
  extractVisibleTextSegments,
  extractPromoCodesFromText,
  extractBankOffersFromText,
  planAutoExpiryDeactivations,
} from '@pakprice/shared';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail?: string) {
  if (cond) passed++;
  else {
    failed++;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

console.log('Running Increment 13 Image & Promo/Bank-Offer Tests...\n');

// 1. Dead / legacy image detection
assert(isDeadOrLegacyImageUrl(null), 'null image is dead');
assert(isDeadOrLegacyImageUrl(''), 'empty image is dead');
assert(isDeadOrLegacyImageUrl('   '), 'whitespace image is dead');
assert(isDeadOrLegacyImageUrl('https://alfatah.com.pk/wp-content/uploads/2023/01/fridge.jpg'), 'Al-Fatah wp-content URL is legacy/dead');
assert(isDeadOrLegacyImageUrl('https://www.telemart.pk/media/catalog/product/a.jpg'), 'legacy telemart.pk/media/ is dead');
assert(isDeadOrLegacyImageUrl('data:image/svg+xml;base64,PHN2Zz4='), 'data URI is dead');
assert(isDeadOrLegacyImageUrl('https://example.com/placeholder.svg'), 'SVG placeholder is dead');
assert(isDeadOrLegacyImageUrl('https://example.com/images/no-image.png'), 'no-image token is dead');
assert(!isDeadOrLegacyImageUrl('https://cdn.shopify.com/s/files/1/0758/9072/0999/files/tcl.jpg?v=123'), 'Shopify CDN image is valid');
assert(!isDeadOrLegacyImageUrl('https://images.priceoye.pk/apple-iphone-16-pakistan-priceoye.jpg'), 'PriceOye CDN image is valid');
assert(!isDeadOrLegacyImageUrl('https://www.naheed.pk/media/catalog/product/a/b/item.jpg'), 'Naheed media image is valid');

assert(shouldReplaceProductImageUrl('https://alfatah.com.pk/wp-content/uploads/old.jpg'), 'wp-content triggers replacement');
assert(
  resolveProductImageUpgrade(
    'https://alfatah.com.pk/wp-content/uploads/old.jpg',
    'https://cdn.shopify.com/s/files/1/0758/new.jpg'
  ) === 'https://cdn.shopify.com/s/files/1/0758/new.jpg',
  'upgrades wp-content to Shopify CDN'
);
assert(
  resolveProductImageUpgrade(
    'https://cdn.shopify.com/s/files/1/0758/existing.jpg',
    'https://cdn.shopify.com/s/files/1/0758/other.jpg'
  ) === null,
  'never overwrites good existing image'
);

// 2. Promo code parser (strict verbatim rules)
{
  const html = `
    <html>
      <head><script>var code = "Use code FAKE99 for 50% off";</script><style>.x{color:red}</style></head>
      <body>
        <div>Use code EID10 for 10% off on orders above Rs. 5,000</div>
        <p>Flat Rs. 1,500 off with promo code: TECH1500 on minimum order Rs. 20,000</p>
        <span>Use code FREE for free delivery today</span>
        <span>Use code now at checkout</span>
      </body>
    </html>
  `;
  const segs = extractVisibleTextSegments(html);
  const promos = extractPromoCodesFromText(segs, 'priceoye', 'https://priceoye.pk/deals');
  assert(promos.length === 2, `Extracts exactly 2 real promo codes (got ${promos.length})`, JSON.stringify(promos));
  assert(promos.some((p) => p.code === 'EID10' && p.discountType === 'percent' && p.discountValue === 10 && p.minOrder === 5000), 'Parses EID10 10% off min Rs 5,000');
  assert(promos.some((p) => p.code === 'TECH1500' && p.discountType === 'fixed' && p.discountValue === 1500 && p.minOrder === 20000), 'Parses TECH1500 Rs 1,500 off min Rs 20,000');
  assert(!promos.some((p) => p.code === 'FAKE99'), 'Ignores script tag promo code');
  assert(!promos.some((p) => p.code === 'FREE' || p.code === 'NOW'), 'Rejects stop-word codes and missing discount');
}

// 3. Bank offer parser
{
  const segs = extractVisibleTextSegments(`
    <p>Get 10% instant discount on HBL Credit Cards</p>
    <p>Earn 5% cashback with Bank Alfalah Alfa Card</p>
    <p>0% markup easy monthly installments with Meezan Bank</p>
  `);
  const banks = extractBankOffersFromText(segs, 'priceoye', 'https://priceoye.pk/bank-discounts');
  assert(banks.length === 2, `Extracts exactly 2 real bank offers (got ${banks.length})`, JSON.stringify(banks));
  assert(banks.some((b) => b.bankName === 'HBL' && b.cardType === 'Credit Card' && b.discountPercent === 10), 'Parses HBL Credit Card 10% off');
  assert(banks.some((b) => b.bankName === 'Bank Alfalah' && b.cashbackPercent === 5), 'Parses Bank Alfalah 5% cashback');
  assert(!banks.some((b) => b.bankName === 'Meezan Bank'), 'Rejects 0% markup installment notice without real discount/cashback');
}

// 4. Auto-expiry deactivation planner
{
  const existing = [
    { id: 'keep-live', offer_hash: 'h1', valid_until: null, is_active: true, store_slug: 'priceoye' },
    { id: 'removed-from-store', offer_hash: 'h2', valid_until: null, is_active: true, store_slug: 'priceoye' },
    { id: 'expired-date', offer_hash: 'h3', valid_until: '2026-01-01T00:00:00Z', is_active: true, store_slug: 'naheed' },
    { id: 'unscanned-store-safe', offer_hash: 'h4', valid_until: null, is_active: true, store_slug: 'shophive' },
    { id: 'already-inactive', offer_hash: 'h5', valid_until: null, is_active: false, store_slug: 'priceoye' },
  ];
  const live = new Map<string, Set<string>>([
    ['priceoye', new Set(['h1'])],
    ['naheed', new Set(['h3'])],
  ]);
  const scanned = new Set<string>(['priceoye', 'naheed']);
  const toDeactivate = planAutoExpiryDeactivations(existing, live, scanned, '2026-12-21T12:00:00Z');
  assert(
    toDeactivate.length === 2 &&
      toDeactivate.includes('removed-from-store') &&
      toDeactivate.includes('expired-date') &&
      !toDeactivate.includes('keep-live') &&
      !toDeactivate.includes('unscanned-store-safe'),
    'Auto-expiry deactivates only removed (on scanned stores) and expired rows',
    JSON.stringify(toDeactivate)
  );
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
