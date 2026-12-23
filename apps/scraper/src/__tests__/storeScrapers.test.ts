/**
 * Unit & Fixture Tests for Store Scrapers (Paklap, Telemart, Mega.pk, Daraz)
 * Increment 6A — Catalog Coverage, Store Expansion & Product Discovery
 */

import fs from 'fs';
import path from 'path';
import { PaklapScraper } from '../scrapers/stores/PaklapScraper';
import { TelemartScraper } from '../scrapers/stores/TelemartScraper';
import { MegaPkScraper } from '../scrapers/stores/MegaPkScraper';
import { DarazScraper } from '../scrapers/stores/DarazScraper';
import { ShophiveScraper } from '../scrapers/stores/ShophiveScraper';
import { PriceOyeScraper } from '../scrapers/stores/PriceOyeScraper';
import { HomeShoppingScraper } from '../scrapers/stores/HomeShoppingScraper';
import { IShoppingScraper } from '../scrapers/stores/IShoppingScraper';
import { MetroScraper } from '../scrapers/stores/MetroScraper';
import { CarrefourScraper } from '../scrapers/stores/CarrefourScraper';
import { NaheedScraper } from '../scrapers/stores/NaheedScraper';
import { AlFatahScraper } from '../scrapers/stores/AlFatahScraper';
import { ScraperRegistry } from '../scrapers/ScraperRegistry';
import {
  ON_DEMAND_COOLDOWN_MS,
  ON_DEMAND_STALE_MS,
  ON_DEMAND_TIMEOUT_MS,
  extractShopifyPrimaryImageUrl,
  getOnDemandCooldownKey,
  inspectPriceOyePageStatus,
  isOfferOlderThan,
  isSoft404Html,
  resolveProductImageUpgrade,
  shouldReplaceProductImageUrl,
} from '@pakprice/shared';
import { validateStoreRedirect } from '../validation/RedirectValidator';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string, details?: any): void {
  if (condition) {
    passed++;
    console.log(`  ✅ ${message}`);
  } else {
    failed++;
    console.error(`  ❌ FAIL: ${message}`, details !== undefined ? details : '');
  }
}

function section(name: string): void {
  console.log(`\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  console.log(`  ${name}`);
  console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
}

const fixturesDir = path.resolve(__dirname, 'fixtures');

// ============================================================
// 1. Paklap Scraper Tests
// ============================================================
section('Paklap Scraper — Real Fixture & Edge Cases');

const paklapScraper = new PaklapScraper();
const paklapFixturePath = path.join(fixturesDir, 'paklap_product.html');

if (fs.existsSync(paklapFixturePath)) {
  const paklapHtml = fs.readFileSync(paklapFixturePath, 'utf8');
  const paklapUrl = 'https://www.paklap.pk/infinix-inbook-air-xl442-core-i3-laptop-pakistan.html';
  const product = paklapScraper.extractFromHtml(paklapHtml, paklapUrl);

  assert(product !== null, 'Paklap extracted product from real HTML fixture');
  assert(product?.name.includes('Infinix InBook Air XL442'), 'Paklap product title correctly extracted', product?.name);
  assert(product?.price === 135000, 'Paklap price correctly parsed as 135000', product?.price);
  assert(product?.sourceIdentifier === 'INFINIX INBOOK Air XL442', 'Paklap SKU extracted as source identifier', product?.sourceIdentifier);
  assert(product?.sourceIdentifierType === 'sku', 'Paklap identifier type is sku', product?.sourceIdentifierType);
  assert(Boolean(product?.imageUrl && product.imageUrl.includes('www.paklap.pk')), 'Paklap image URL extracted and normalized', product?.imageUrl);
  assert(product?.inStock === true, 'Paklap in-stock status correctly extracted', product?.inStock);
  assert(product?.ramGb === 8, 'Paklap RAM extracted as 8GB', product?.ramGb);
  assert(product?.storageGb === 256, 'Paklap storage extracted as 256GB', product?.storageGb);
  assert(product?.storeSlug === 'paklap', 'Paklap storeSlug is correct', product?.storeSlug);
} else {
  console.warn('⚠️ paklap_product.html fixture not found, skipping fixture extraction test');
}

// Edge Case: Malformed HTML missing title -> returns null
{
  const malformed = '<html><body><div class="price-box"><span class="price">Rs. 50,000</span></div></body></html>';
  const res = paklapScraper.extractFromHtml(malformed, 'https://www.paklap.pk/test.html');
  assert(res === null, 'Paklap malformed HTML without title returns null');
}

// Edge Case: Missing price -> returns null
{
  const missingPrice = '<html><body><h1>Infinix Laptop</h1><div class="stock available">In stock</div></body></html>';
  const res = paklapScraper.extractFromHtml(missingPrice, 'https://www.paklap.pk/test.html');
  assert(res === null, 'Paklap HTML without valid price returns null');
}

// Edge Case: Missing SKU falls back to URL slug
{
  const noSkuHtml = `<html><body>
    <h1 class="page-title"><span>Apple MacBook Pro M3</span></h1>
    <div class="price-final_price"><span class="price">Rs. 550,000</span></div>
    <meta property="og:image" content="https://www.paklap.pk/media/macbook.jpg" />
  </body></html>`;
  const res = paklapScraper.extractFromHtml(noSkuHtml, 'https://www.paklap.pk/apple-macbook-pro-m3.html');
  assert(res !== null, 'Paklap without SKU extracts successfully');
  assert(res?.sourceIdentifier === 'apple-macbook-pro-m3', 'Paklap falls back to URL slug when SKU is absent', res?.sourceIdentifier);
  assert(res?.sourceIdentifierType === 'url_slug', 'Identifier type set to url_slug on fallback');
}

// ============================================================
// 2. Telemart Scraper Tests
// ============================================================
section('Telemart Scraper — Shopify API & HTML Fallback');

const telemartScraper = new TelemartScraper();

// Test Shopify JSON product extraction
{
  const sampleShopify = {
    id: 9876543210,
    title: 'Samsung Galaxy S24 Ultra 12GB 512GB Titanium Gray',
    handle: 'samsung-galaxy-s24-ultra',
    vendor: 'Samsung',
    body_html: '<p>Flagship Samsung phone with AI features.</p>',
    images: [{ src: 'https://cdn.shopify.com/s/files/1/0830/0897/9164/files/s24_ultra.png?v=123' }],
    variants: [
      {
        id: 1122334455,
        price: '389999.00',
        compare_at_price: '419999.00',
        sku: 'SM-S928B-512',
        barcode: '8806095312345',
        available: true,
      },
    ],
  };

  const res = telemartScraper.extractFromShopifyProduct(sampleShopify);
  assert(res !== null, 'Telemart extracts successfully from Shopify JSON payload');
  assert(res?.name === 'Samsung Galaxy S24 Ultra 12GB 512GB Titanium Gray', 'Telemart title extracted');
  assert(res?.price === 389999, 'Telemart price parsed as number', res?.price);
  assert(res?.originalPrice === 419999, 'Telemart originalPrice parsed', res?.originalPrice);
  assert(res?.sourceIdentifier === '9876543210', 'Telemart uses stable Shopify product ID as identifier', res?.sourceIdentifier);
  assert(res?.sourceIdentifierType === 'product_id', 'Telemart identifier type is product_id');
  assert(res?.brand === 'Samsung', 'Telemart brand extracted from vendor');
  assert(res?.ramGb === 12, 'Telemart RAM extracted as 12GB', res?.ramGb);
  assert(res?.storageGb === 512, 'Telemart storage extracted as 512GB', res?.storageGb);
  assert(Boolean(res?.imageUrl && res.imageUrl.includes('cdn.shopify.com')), 'Telemart image URL extracted', res?.imageUrl);
}

// Edge Case: Shopify product with zero/negative price -> returns null
{
  const invalidPriceShopify = {
    id: 111,
    title: 'Free Sample',
    variants: [{ price: '0.00', available: true }],
  };
  const res = telemartScraper.extractFromShopifyProduct(invalidPriceShopify);
  assert(res === null, 'Telemart product with 0 price returns null');
}

// Test Real HTML Fixture if present
const telemartFixturePath = path.join(fixturesDir, 'telemart_product.html');
if (fs.existsSync(telemartFixturePath)) {
  const telemartHtml = fs.readFileSync(telemartFixturePath, 'utf8');
  const res = telemartScraper.extractFromHtml(telemartHtml, 'https://www.telemart.pk/products/sample-product');
  assert(res !== null, 'Telemart extracted from HTML fixture');
  assert(res?.price > 0, 'Telemart HTML price is valid positive number', res?.price);
  assert(Boolean(res?.imageUrl), 'Telemart HTML image is extracted', res?.imageUrl);
}

// ============================================================
// 3. Mega.pk Scraper Tests
// ============================================================
section('Mega.pk Scraper — Real Fixture & Selectors');

const megaScraper = new MegaPkScraper();
const megaFixturePath = path.join(fixturesDir, 'megapk_product.html');

if (fs.existsSync(megaFixturePath)) {
  const megaHtml = fs.readFileSync(megaFixturePath, 'utf8');
  const megaUrl = 'https://www.mega.pk/mobiles_products/26804/Apple-iPhone-17-Pro-Max-256GB-Storage-NON-PTA.html';
  const res = megaScraper.extractFromHtml(megaHtml, megaUrl);

  assert(res !== null, 'Mega.pk extracted product from real fixture');
  assert(res?.name.includes('Apple iPhone 17 Pro Max'), 'Mega.pk title extracted cleanly', res?.name);
  assert(res?.price === 411999, 'Mega.pk price parsed as 411999', res?.price);
  assert(res?.sourceIdentifier === '26804', 'Mega.pk numeric product ID extracted from URL pattern', res?.sourceIdentifier);
  assert(res?.sourceIdentifierType === 'product_id', 'Mega.pk identifier type is product_id');
  assert(Boolean(res?.imageUrl && res.imageUrl.includes('www.mega.pk')), 'Mega.pk og:image extracted', res?.imageUrl);
  assert(res?.storageGb === 256, 'Mega.pk storage extracted as 256GB', res?.storageGb);
  assert(res?.brand === 'Apple', 'Mega.pk brand recognized as Apple', res?.brand);
} else {
  console.warn('⚠️ megapk_product.html fixture not found, skipping fixture extraction test');
}

// Edge Case: Missing price -> returns null
{
  const noPrice = '<html><body><h1>Infinix Phone</h1></body></html>';
  const res = megaScraper.extractFromHtml(noPrice, 'https://www.mega.pk/mobiles_products/123/test.html');
  assert(res === null, 'Mega.pk missing price returns null');
}

// 6B: Test scoped price selectors (itemprop, product_price, price-box)
section('Mega.pk 6B — Scoped Price Selectors');
{
  // itemprop="price" meta extraction
  const ipriceHtml = `<html><body>
    <h1>HP Pavilion 15 Laptop</h1>
    <meta itemprop="price" content="145000" />
    <meta property="og:image" content="https://www.mega.pk/images/hp.jpg" />
  </body></html>`;
  const res = megaScraper.extractFromHtml(ipriceHtml, 'https://www.mega.pk/laptop_products/30001/hp-pavilion.html');
  assert(res !== null, 'Mega.pk extracts price from itemprop="price"');
  assert(res?.price === 145000, 'itemprop price parsed correctly', res?.price);
  assert(res?.brand === 'HP', 'HP brand detected', res?.brand);
}
{
  // product_price scoped selector
  const ppHtml = `<html><body>
    <h1>Samsung Galaxy A55</h1>
    <div class="product_price"><span class="price">Rs. 68,999</span></div>
    <meta property="og:image" content="https://www.mega.pk/images/a55.jpg" />
  </body></html>`;
  const res = megaScraper.extractFromHtml(ppHtml, 'https://www.mega.pk/mobiles_products/30002/samsung-a55.html');
  assert(res !== null, 'Mega.pk extracts from product_price selector');
  assert(res?.price === 68999, 'product_price parsed correctly', res?.price);
}
{
  // price-box scoped selector
  const pbHtml = `<html><body>
    <h1>Lenovo IdeaPad 3</h1>
    <div class="price-box"><span class="price">PKR 95,000</span></div>
  </body></html>`;
  const res = megaScraper.extractFromHtml(pbHtml, 'https://www.mega.pk/laptop_products/30003/lenovo-ideapad.html');
  assert(res !== null, 'Mega.pk extracts from price-box selector');
  assert(res?.price === 95000, 'price-box parsed correctly', res?.price);
}

// ============================================================
// 4. Daraz Scraper Tests
// ============================================================
section('Daraz Scraper — Real Fixture');

const darazScraper = new DarazScraper();
const darazFixturePath = path.join(fixturesDir, 'daraz_product.html');

if (fs.existsSync(darazFixturePath)) {
  const darazHtml = fs.readFileSync(darazFixturePath, 'utf8');
  const darazUrl = 'https://www.daraz.pk/products/2-3-32-3000-i1968648084.html';
  const res = darazScraper.extractFromHtml(darazHtml, darazUrl);

  assert(res !== null, 'Daraz extracted product from real fixture');
  assert(Boolean(res?.name && res.name.length > 3), 'Daraz title extracted', res?.name);
  assert(res?.sourceIdentifier === '1968648084', 'Daraz item ID extracted as product_id', res?.sourceIdentifier);
  assert(res?.sourceIdentifierType === 'product_id', 'Daraz identifier type is product_id');
} else {
  console.warn('⚠️ daraz_product.html fixture not found, skipping fixture extraction test');
}

// 6B: Daraz JSON-LD extraction test
section('Daraz 6B — JSON-LD Fallback Extraction');
{
  const jsonLdHtml = `<html><head>
    <script type="application/ld+json">
    {
      "@type": "Product",
      "name": "Samsung Galaxy S24 FE 8GB 128GB",
      "sku": "SM-S721B",
      "image": "https://img.drz.lazcdn.com/static/pk/s24fe.jpg",
      "offers": {
        "@type": "Offer",
        "price": "134999",
        "priceCurrency": "PKR"
      }
    }
    </script>
  </head><body></body></html>`;
  const res = darazScraper.extractFromHtml(jsonLdHtml, 'https://www.daraz.pk/products/samsung-galaxy-s24-fe-i2055123456.html');
  assert(res !== null, 'Daraz extracts product from JSON-LD when DOM is empty');
  assert(res?.name === 'Samsung Galaxy S24 FE 8GB 128GB', 'JSON-LD name extracted', res?.name);
  assert(res?.price === 134999, 'JSON-LD price extracted', res?.price);
  assert(res?.sku === 'SM-S721B', 'JSON-LD SKU extracted', res?.sku);
  assert(res?.imageUrl?.includes('lazcdn.com'), 'JSON-LD image extracted', res?.imageUrl);
  assert(res?.ramGb === 8, 'RAM parsed from JSON-LD title', res?.ramGb);
  assert(res?.storageGb === 128, 'Storage parsed from JSON-LD title', res?.storageGb);
}

// 6B: Daraz __moduleData__ price extraction test
section('Daraz 6B — __moduleData__ Price Fallback');
{
  const moduleDataHtml = `<html><head>
    <meta property="og:title" content="Xiaomi Redmi Note 13 Pro" />
  </head><body>
    <script>var __moduleData__ = {"skuInfo":{"price":"52999","originalPrice":"59999"}};</script>
  </body></html>`;
  const res = darazScraper.extractFromHtml(moduleDataHtml, 'https://www.daraz.pk/products/xiaomi-redmi-note-13-pro-i1999888777.html');
  assert(res !== null, 'Daraz extracts price from __moduleData__');
  assert(res?.price === 52999, '__moduleData__ price extracted', res?.price);
  assert(res?.originalPrice === 59999, '__moduleData__ originalPrice extracted', res?.originalPrice);
  assert(res?.name === 'Xiaomi Redmi Note 13 Pro', 'Name from og:title', res?.name);
}

// 6B: Daraz edge case — no data at all
{
  const emptyHtml = '<html><body></body></html>';
  const res = darazScraper.extractFromHtml(emptyHtml, 'https://www.daraz.pk/products/nothing-i123.html');
  assert(res === null, 'Daraz empty HTML returns null');
}

// ============================================================
// 5. Telemart 6B — Deduplication Logic
// ============================================================
section('Telemart 6B — Cross-Collection Deduplication');
{
  // Verify extractFromShopifyProduct correctly extracts sourceIdentifier for dedup
  const product1 = telemartScraper.extractFromShopifyProduct({
    id: 12345,
    title: 'iPhone 16 Pro Max 256GB',
    handle: 'iphone-16-pro-max-256gb',
    vendor: 'Apple',
    variants: [{ id: 99, price: '499999.00', available: true }],
    images: [{ src: 'https://cdn.shopify.com/test.jpg' }],
  });
  const product2 = telemartScraper.extractFromShopifyProduct({
    id: 12345,
    title: 'iPhone 16 Pro Max 256GB',
    handle: 'iphone-16-pro-max-256gb',
    vendor: 'Apple',
    variants: [{ id: 99, price: '499999.00', available: true }],
    images: [{ src: 'https://cdn.shopify.com/test.jpg' }],
  });

  assert(product1 !== null && product2 !== null, 'Both extractions succeed');
  assert(
    product1?.sourceIdentifier === product2?.sourceIdentifier,
    'Same product yields same sourceIdentifier for dedup',
  );
  assert(product1?.sourceIdentifier === '12345', 'Shopify product ID used as sourceIdentifier');
}

// ============================================================
// 6. Shophive Scraper Tests
// ============================================================
section('Shophive Scraper — Real Fixture & Edge Cases');

const shophiveScraper = new ShophiveScraper();
const shophiveFixturePath = path.join(fixturesDir, 'shophive_product.html');

if (fs.existsSync(shophiveFixturePath)) {
  const shophiveHtml = fs.readFileSync(shophiveFixturePath, 'utf8');
  const shophiveUrl = 'https://www.shophive.com/dcode-cygnal-evo-4gb-128gb/';
  const product = shophiveScraper.extractProductFromHtml(shophiveHtml, shophiveUrl, 'mobiles');

  assert(product !== null, 'Shophive extracted product from real HTML fixture');
  assert(Boolean(product?.name.includes('Dcode Cygnal Evo')), 'Shophive product title correctly extracted', product?.name);
  assert(product?.price === 31499, 'Shophive price correctly parsed as 31499', product?.price);
  assert(product?.originalPrice === 33999, 'Shophive original price correctly parsed as 33999', product?.originalPrice);
  assert(product?.sourceIdentifier === 'M72395', 'Shophive SKU extracted as source identifier', product?.sourceIdentifier);
  assert(product?.sourceIdentifierType === 'sku', 'Shophive identifier type is sku', product?.sourceIdentifierType);
  assert(Boolean(product?.imageUrl && product.imageUrl.includes('www.shophive.com')), 'Shophive image URL extracted and normalized', product?.imageUrl);
  assert(product?.inStock === true, 'Shophive in-stock status correctly extracted', product?.inStock);
  assert(product?.ramGb === 4, 'Shophive RAM extracted as 4GB', product?.ramGb);
  assert(product?.storageGb === 128, 'Shophive storage extracted as 128GB', product?.storageGb);
  assert(product?.storeSlug === 'shophive', 'Shophive storeSlug is correct', product?.storeSlug);

  // Edge cases
  const malformedHtml = '<html><body><h1>No Price Product</h1></body></html>';
  const noPrice = shophiveScraper.extractProductFromHtml(malformedHtml, 'https://www.shophive.com/test/', 'mobiles');
  assert(noPrice === null, 'Shophive product with missing price returns null');

  const emptyHtml = '<html><body></body></html>';
  const emptyRes = shophiveScraper.extractProductFromHtml(emptyHtml, 'https://www.shophive.com/test/', 'mobiles');
  assert(emptyRes === null, 'Shophive empty HTML returns null');

  // Configurable data-price-amount & optionPrices edge cases (Increment 9A)
  const configurableHtml = `<html><body>
    <div class="product-info-main">
      <h1 class="page-title"><span class="base">TCL 43S51K 43&quot; FHD QLED TV</span></h1>
      <div class="product-info-price">
        <div class="price-box" data-price-amount="83999" data-price-type="finalPrice"><span class="price">Rs 83,999.00</span></div>
      </div>
      <div class="stock available"><span>In stock</span></div>
    </div>
    <div class="block related"><span class="price">Rs 12,000.00</span></div>
  </body></html>`;
  const confProd = shophiveScraper.extractProductFromHtml(configurableHtml, 'https://www.shophive.com/tcl-43s51k-43-fhd-qled-tv/', 'tvs');
  assert(confProd !== null && confProd.price === 83999, 'Shophive extracts configurable TCL 43S51K price as 83999', confProd?.price);

  const jsonOptHtml = `<html><body>
    <h1 class="page-title"><span>Sample Configurable Device</span></h1>
    <div class="product-info-main">
      <div class="stock available">In stock</div>
    </div>
    <div class="related"><span class="price">Rs 9,999.00</span></div>
    <script type="text/x-magento-init">{"*":{"Magento_ConfigurableProduct/js/configurable":{"spConfig":{"optionPrices":{"1":{"finalPrice":{"amount":54500},"oldPrice":{"amount":60000}}}}}}}</script>
  </body></html>`;
  const optProd = shophiveScraper.extractProductFromHtml(jsonOptHtml, 'https://www.shophive.com/sample-configurable/', 'electronics');
  assert(optProd !== null && optProd.price === 54500, 'Shophive falls back to spConfig optionPrices while ignoring related-item span.price', optProd?.price);
} else {
  console.warn('⚠️ shophive_product.html fixture not found, skipping fixture extraction test');
}

// ============================================================
// 7. PriceOye Scraper Tests
// ============================================================
section('PriceOye Scraper — Real Fixture & Edge Cases');

const priceoyeScraper = new PriceOyeScraper();
const priceoyeFixturePath = path.join(fixturesDir, 'priceoye_product.html');

if (fs.existsSync(priceoyeFixturePath)) {
  const priceoyeHtml = fs.readFileSync(priceoyeFixturePath, 'utf8');
  const priceoyeUrl = 'https://priceoye.pk/mobiles/samsung/samsung-galaxy-a07';
  const product = priceoyeScraper.extractProductFromHtml(priceoyeHtml, priceoyeUrl);

  assert(product !== null, 'PriceOye extracted product from real HTML fixture');
  assert(Boolean(product?.name.includes('Samsung Galaxy A07')), 'PriceOye product title correctly extracted', product?.name);
  assert(product?.price === 35795, 'PriceOye price correctly parsed as 35795', product?.price);
  assert(product?.originalPrice === 42999, 'PriceOye original price correctly parsed without bundle concatenation', product?.originalPrice);
  assert(product?.discountPercent === 17, 'PriceOye discount percent correctly parsed as 17', product?.discountPercent);
  assert(product?.sourceIdentifier === '11683' || product?.sourceIdentifier === 'samsung-galaxy-a07', 'PriceOye product_id or slug extracted as source identifier', product?.sourceIdentifier);
  assert(Boolean(product?.imageUrl && product.imageUrl.includes('priceoye.pk')), 'PriceOye image URL extracted and normalized', product?.imageUrl);
  assert(product?.inStock === true, 'PriceOye in-stock status correctly extracted', product?.inStock);
  assert(product?.brand === 'Samsung', 'PriceOye brand extracted as Samsung', product?.brand);
  assert(product?.storeSlug === 'priceoye', 'PriceOye storeSlug is correct', product?.storeSlug);

  // Validate through schema
  const valid = (priceoyeScraper as any).validateProduct(product!);
  assert(valid !== null, 'PriceOye extracted product passes ScrapedProductSchema validation');

  // Edge cases
  const malformedHtml = '<html><body><h1>No Price Product</h1></body></html>';
  const noPrice = priceoyeScraper.extractProductFromHtml(malformedHtml, 'https://priceoye.pk/test/');
  assert(noPrice === null, 'PriceOye product with missing price returns null');

  const emptyHtml = '<html><body></body></html>';
  const emptyRes = priceoyeScraper.extractProductFromHtml(emptyHtml, 'https://priceoye.pk/test/');
  assert(emptyRes === null, 'PriceOye empty HTML returns null');

  // Bundle concatenation edge case: multiple line-through spans should not concatenate
  const bundleHtml = `<html><body>
    <div class="product-title">Test Phone</div>
    <div class="summary-price text-black leading-none">Rs. 30,000</div>
    <div class="summary-price line-through leading-none">Rs. 40,000</div>
    <div class="summary-price line-through leading-none">Rs. 2,000</div>
    <span class="badge-percent">25% OFF</span>
  </body></html>`;
  const bundleProd = priceoyeScraper.extractProductFromHtml(bundleHtml, 'https://priceoye.pk/test-phone');
  assert(bundleProd !== null && bundleProd.price === 30000, 'PriceOye parses main price in bundled HTML');
  assert(bundleProd !== null && bundleProd.originalPrice === 40000, 'PriceOye avoids concatenating multiple line-through elements', bundleProd?.originalPrice);

  // Increment 10B: Multi-variant Storage/RAM extraction + spec-targeted refresh matching
  const multiVariantHtml = `<html><head>
    <meta property="og:image" content="https://images.priceoye.pk/samsung-galaxy-a08-pakistan-priceoye.jpg" />
  </head><body>
    <h1 class="product-title">Samsung Galaxy A08</h1>
    <input type="hidden" name="product_id" value="18091" />
    <div class="summary-price price-size-lg">Rs. 55,999</div>
    <ul class="po-variant-card">
      <li class="size-item active"><a class="active" data-vars-location="storage">64GB - 4GB RAM</a></li>
      <li class="size-item"><a data-vars-location="storage">128GB - 4GB RAM</a></li>
      <li class="size-item"><a data-vars-location="storage">128GB - 6GB RAM</a></li>
    </ul>
    <script>
      window.product_data = {"product_config":{"dataPrices":{
        "dark_blue":{
          "64gb - 4gb ram":[{"product_id":18091,"flavor_id":33311,"product_price":"55,999","retail_price":"55,999","product_availability":"In Stock","product_availability_index":1,"stock_qty":6,"product_size":"64gb - 4gb ram","product_color":"dark_blue"}],
          "128gb - 4gb ram":[{"product_id":18091,"flavor_id":33312,"product_price":"67,999","retail_price":"67,999","product_availability":"In Stock","product_availability_index":1,"stock_qty":8,"product_size":"128gb - 4gb ram","product_color":"dark_blue"}],
          "128gb - 6gb ram":[{"product_id":18091,"flavor_id":33313,"product_price":"78,999","retail_price":"78,999","product_availability":"In Stock","product_availability_index":1,"stock_qty":6,"product_size":"128gb - 6gb ram","product_color":"dark_blue"}]
        },
        "silver":{
          "64gb - 4gb ram":[{"product_id":18091,"flavor_id":33314,"product_price":"55,999","retail_price":"55,999","product_availability":"Out Of Stock","product_availability_index":"3","stock_qty":0,"product_size":"64gb - 4gb ram","product_color":"silver"}],
          "128gb - 4gb ram":[{"product_id":18091,"flavor_id":33315,"product_price":"67,999","retail_price":"67,999","product_availability":"In Stock","product_availability_index":1,"stock_qty":9,"product_size":"128gb - 4gb ram","product_color":"silver"}]
        }
      }}};
    </script>
  </body></html>`;
  const multiUrl = 'https://priceoye.pk/mobiles/samsung/samsung-galaxy-a08';
  const multiVariants = priceoyeScraper.extractAllVariantsFromHtml(multiVariantHtml, multiUrl);
  assert(multiVariants.length === 3, 'PriceOye extracts all 3 storage/RAM variants from dataPrices', multiVariants.length);

  const mv64 = multiVariants.find((v) => v.ramGb === 4 && v.storageGb === 64);
  const mv128_4 = multiVariants.find((v) => v.ramGb === 4 && v.storageGb === 128);
  const mv128_6 = multiVariants.find((v) => v.ramGb === 6 && v.storageGb === 128);
  assert(mv64?.price === 55999 && mv64?.sourceUrl === multiUrl, 'PriceOye default 4GB/64GB preserves canonical URL & price 55999', mv64);
  assert(mv128_4?.price === 67999 && mv128_4?.sourceUrl.includes('storage=128gb-4gb-ram'), 'PriceOye 4GB/128GB extracts 67999 with distinct ?storage URL', mv128_4);
  assert(mv128_6?.price === 78999 && mv128_6?.sourceIdentifier === '18091:6gb:128gb', 'PriceOye 6GB/128GB extracts 78999 with distinct variant identifier', mv128_6);

  const matched128 = priceoyeScraper.extractMatchingVariantFromHtml(multiVariantHtml, multiUrl, { ramGb: 4, storageGb: 128 });
  assert(matched128?.price === 67999, 'PriceOye targeted variant lookup matches 4GB/128GB without falling back to 64GB', matched128?.price);
  const matchedWrongTier = priceoyeScraper.extractMatchingVariantFromHtml(multiVariantHtml, multiUrl, { ramGb: 8, storageGb: 256 });
  assert(matchedWrongTier === null, 'PriceOye targeted lookup returns null on missing tier instead of corrupting with default chip');
} else {
  console.warn('⚠️ priceoye_product.html fixture not found, skipping fixture extraction test');
}

// ============================================================
// 8. Al-Fatah Scraper Tests
// ============================================================
section('Al-Fatah Scraper — Real Fixture & WooCommerce Store API');

const alfatahScraper = new AlFatahScraper();
const alfatahFixturePath = path.join(fixturesDir, 'alfatah_product.html');

if (fs.existsSync(alfatahFixturePath)) {
  const alfatahHtml = fs.readFileSync(alfatahFixturePath, 'utf8');
  const alfatahUrl = 'https://www.alfatah.com.pk/product/homz-40-liter-electric-water-heater-geyser-hewh-40iot/';
  const product = alfatahScraper.extractProductFromHtml(alfatahHtml, alfatahUrl);

  assert(product !== null, 'Al-Fatah extracted product from HTML fixture');
  assert(Boolean(product?.name.includes('Homz 40 Liter Electric Water Heater')), 'Al-Fatah product title correctly extracted', product?.name);
  assert(product?.price === 39000, 'Al-Fatah price correctly parsed as 39000', product?.price);
  assert(product?.originalPrice === 45000, 'Al-Fatah original price parsed as 45000', product?.originalPrice);
  assert(product?.sourceIdentifier === '00014842', 'Al-Fatah SKU extracted as source identifier', product?.sourceIdentifier);
  assert(product?.sourceIdentifierType === 'sku', 'Al-Fatah identifier type is sku', product?.sourceIdentifierType);
  assert(product?.inStock === true, 'Al-Fatah in-stock status is true', product?.inStock);
  assert(product?.storeSlug === 'al-fatah', 'Al-Fatah storeSlug is correct', product?.storeSlug);
}

// Test Al-Fatah JSON parser
const sampleAlfatahJson = {
  id: 177530,
  name: 'Homz 40 Liter Electric Water Heater Geyser HEWH-40IOT',
  slug: 'homz-40-liter-electric-water-heater-geyser-hewh-40iot',
  permalink: 'https://www.alfatah.com.pk/product/homz-40-liter-electric-water-heater-geyser-hewh-40iot/',
  sku: '00014842',
  prices: { price: '39000', regular_price: '45000', sale_price: '39000', currency_minor_unit: 0 },
  is_in_stock: true,
  images: [{ src: 'https://www.alfatah.com.pk/wp-content/uploads/2026/10/HEWH-40IOT.webp' }],
  brands: [{ name: 'Homz' }],
};
const jsonProd = alfatahScraper.extractProductFromJson(sampleAlfatahJson);
assert(jsonProd !== null, 'Al-Fatah extracted product from WooCommerce Store API JSON');
assert(jsonProd?.price === 39000, 'Al-Fatah API JSON price is 39000', jsonProd?.price);
assert(jsonProd?.originalPrice === 45000, 'Al-Fatah API JSON original price is 45000', jsonProd?.originalPrice);
assert(jsonProd?.brand === 'Homz', 'Al-Fatah API JSON brand is Homz', jsonProd?.brand);

// Minor-unit & truncated description checks (Increment 8D)
const minorUnitJson = {
  id: 199001,
  name: 'Nivea Soft Cream &amp; Lotion 100ml',
  slug: 'nivea-soft-cream-100ml',
  permalink: 'https://www.alfatah.com.pk/product/nivea-soft-cream-100ml/',
  sku: 'AF-NIVEA-100',
  prices: { price: '45000', regular_price: '60000', sale_price: '45000', currency_code: 'PKR', currency_minor_unit: 2 },
  is_in_stock: true,
  short_description: `<p>${'A'.repeat(650)}</p>`,
  images: [{ src: 'https://www.alfatah.com.pk/wp-content/uploads/2026/10/nivea.webp' }],
  brands: [{ name: 'Nivea &amp; Co' }],
};
const minorProd = alfatahScraper.extractProductFromJson(minorUnitJson);
assert(minorProd?.price === 450, 'Al-Fatah minor_unit=2 divides price by 100 correctly', minorProd?.price);
assert(minorProd?.originalPrice === 600, 'Al-Fatah minor_unit=2 divides regular_price by 100 correctly', minorProd?.originalPrice);
assert(Boolean(minorProd?.description && minorProd.description.length <= 500), 'Al-Fatah strips HTML and caps description at <= 500 chars', minorProd?.description?.length);
assert(minorProd?.name === 'Nivea Soft Cream & Lotion 100ml', 'Al-Fatah decodes HTML entities in product title', minorProd?.name);

// Variable product price_range & scoped HTML fallback ignoring header mini-cart ₨0 (Increment 9A)
const variableRangeJson = {
  id: 174869,
  type: 'variable',
  name: 'Haier 1.2 Ton Inverter Air Conditioner HSU-14HFTEX T3',
  slug: 'haier-1-2-ton-inverter-air-conditioner-hsu-14hftex-t3',
  permalink: 'https://www.alfatah.com.pk/product/haier-1-2-ton-inverter-air-conditioner-hsu-14hftex-t3/',
  prices: {
    price: '0',
    regular_price: '0',
    sale_price: '0',
    price_range: { min_amount: '135000', max_amount: '145000' },
    currency_code: 'PKR',
    currency_minor_unit: 0,
  },
  is_in_stock: true,
  images: [{ src: 'https://www.alfatah.com.pk/wp-content/uploads/2026/10/ac.webp' }],
  brands: [{ name: 'Haier' }],
};
const varProd = alfatahScraper.extractProductFromJson(variableRangeJson);
assert(varProd !== null && varProd.price === 135000, 'Al-Fatah extracts variable product min_amount=135000', varProd?.price);
assert(varProd?.originalPrice === 145000, 'Al-Fatah extracts variable product max_amount=145000 as originalPrice', varProd?.originalPrice);

const miniCartTrapHtml = `<html><body>
  <header><span class="woocommerce-Price-amount">₨0</span></header>
  <aside><span class="price"><span class="woocommerce-Price-amount">₨55,000</span></span></aside>
  <div class="product">
    <div class="summary entry-summary">
      <h1 class="product_title">Dawlance 20 Liters Solo Microwave Oven DW-MD-4-N</h1>
      <p class="price"><del><span class="woocommerce-Price-amount">₨25,000</span></del> <ins><span class="woocommerce-Price-amount">₨20,500</span></ins></p>
    </div>
  </div>
</body></html>`;
const scopedHtmlProd = alfatahScraper.extractProductFromHtml(
  miniCartTrapHtml,
  'https://www.alfatah.com.pk/product/dawlance-20-liters-solo-microwave-oven-dw-md-4-n/'
);
assert(scopedHtmlProd !== null && scopedHtmlProd.price === 20500, 'Al-Fatah HTML parser ignores mini-cart ₨0 / sidebar filters and reads summary sale price 20500', scopedHtmlProd?.price);
assert(scopedHtmlProd?.originalPrice === 25000, 'Al-Fatah HTML parser extracts summary del originalPrice 25000', scopedHtmlProd?.originalPrice);

// Guard against placeholder "N/A" SKUs and "Text or Call for Special Price" upsell carousels inside div.summary
const placeholderNaHtml = `<html><body>
  <div class="product">
    <div class="summary entry-summary">
      <h1 class="product_title">Dawlance Chrome Fridge 9178</h1>
      <p class="price"><span class="woocommerce-Price-amount">₨99,500</span></p>
      <span class="sku_wrapper">SKU: <span class="sku">N/A</span></span>
      <div class="yith-wfbt-section"><span class="price"><span class="woocommerce-Price-amount">₨442,500</span></span></div>
    </div>
  </div>
</body></html>`;
const naSkuProd = alfatahScraper.extractProductFromHtml(
  placeholderNaHtml,
  'https://www.alfatah.com.pk/product/dawlance-chrome-fridge-9178/'
);
assert(naSkuProd !== null && naSkuProd.sku === null, 'Al-Fatah HTML ignores placeholder SKU N/A');
assert(naSkuProd !== null && naSkuProd.sourceIdentifier === 'dawlance-chrome-fridge-9178' && naSkuProd.sourceIdentifierType === 'url_slug', 'Al-Fatah HTML falls back to url_slug when SKU is N/A', naSkuProd?.sourceIdentifier);

const callForPriceHtml = `<html><body>
  <div class="product">
    <div class="summary entry-summary">
      <h1 class="product_title">Joyroom Charger S-IW004</h1>
      <p class="price">Text or Call for Special Price</p>
      <div class="products"><span class="price"><span class="woocommerce-Price-amount">₨442,500</span></span></div>
    </div>
  </div>
</body></html>`;
const unpricedRes = alfatahScraper.extractProductFromHtml(
  callForPriceHtml,
  'https://www.alfatah.com.pk/product/joyroom-charger-s-iw004/'
);
assert(unpricedRes === null, 'Al-Fatah returns null for Text or Call for Special Price even with nearby carousel price');

// ============================================================
// 9. Naheed Scraper Tests
// ============================================================
section('Naheed Scraper — Real Fixture & Schema.org JSON-LD');

const naheedScraper = new NaheedScraper();
const tsDocProd = naheedScraper.extractProductFromTypesenseDoc({
  id: '88123',
  name: 'Dior Sauvage EDP 100ml',
  sku: 'NH-DIOR-100',
  url_key: 'dior-sauvage-edp-100ml',
  url: 'https://www.naheed.pk/dior-sauvage-edp-100ml',
  price: 45000,
  special_price: '41500',
  stock_status: true,
  manufacturer: ['Dior'],
  image_url: 'https://media.naheed.pk/catalog/product/d/i/dior.jpg',
});
assert(tsDocProd !== null && tsDocProd.price === 41500, 'Naheed Typesense extractor prefers valid special_price', tsDocProd?.price);
assert(tsDocProd?.originalPrice === 45000, 'Naheed Typesense extractor preserves originalPrice from regular price', tsDocProd?.originalPrice);
assert(tsDocProd?.brand === 'Dior', 'Naheed Typesense extractor maps manufacturer array to brand', tsDocProd?.brand);
const naheedFixturePath = path.join(fixturesDir, 'naheed_product.html');

if (fs.existsSync(naheedFixturePath)) {
  const naheedHtml = fs.readFileSync(naheedFixturePath, 'utf8');
  const naheedUrl = 'https://www.naheed.pk/fresh-street-himalayan-pink-salt-onion-125g';
  const product = naheedScraper.extractProductFromHtml(naheedHtml, naheedUrl);

  assert(product !== null, 'Naheed extracted product from HTML fixture');
  assert(Boolean(product?.name.includes('Fresh Street Himalayan Pink Salt')), 'Naheed product title correctly extracted', product?.name);
  assert(product?.price === 510, 'Naheed price correctly parsed as 510', product?.price);
  assert(product?.sourceIdentifier === 'FS-HPS-ONION-125G', 'Naheed SKU extracted as identifier', product?.sourceIdentifier);
  assert(product?.inStock === true, 'Naheed in-stock status is true', product?.inStock);
  assert(product?.storeSlug === 'naheed', 'Naheed storeSlug is correct', product?.storeSlug);
}

// ============================================================
// 10. HomeShopping Scraper Tests
// ============================================================
section('HomeShopping Scraper — Real Fixture');

const homeshoppingScraper = new HomeShoppingScraper();
const homeshoppingFixturePath = path.join(fixturesDir, 'homeshopping_product.html');

if (fs.existsSync(homeshoppingFixturePath)) {
  const hsHtml = fs.readFileSync(homeshoppingFixturePath, 'utf8');
  const hsUrl = 'https://homeshopping.pk/products/Apple-iPhone-15-Pro-Max-256GB.html';
  const product = homeshoppingScraper.extractProductFromHtml(hsHtml, hsUrl);

  assert(product !== null, 'HomeShopping extracted product from HTML fixture');
  assert(Boolean(product?.name.includes('Apple iPhone 15 Pro Max')), 'HomeShopping title correctly extracted', product?.name);
  assert(product?.price === 435000, 'HomeShopping price correctly parsed as 435000', product?.price);
  assert(product?.originalPrice === 460000, 'HomeShopping original price parsed', product?.originalPrice);
  assert(product?.inStock === true, 'HomeShopping inStock status is true', product?.inStock);
  assert(product?.storeSlug === 'homeshopping', 'HomeShopping storeSlug is correct', product?.storeSlug);
}

// ============================================================
// 11. iShopping Scraper Tests
// ============================================================
section('iShopping Scraper — Real Fixture');

const ishoppingScraper = new IShoppingScraper();
const ishoppingFixturePath = path.join(fixturesDir, 'ishopping_product.html');

if (fs.existsSync(ishoppingFixturePath)) {
  const isHtml = fs.readFileSync(ishoppingFixturePath, 'utf8');
  const isUrl = 'https://www.ishopping.pk/samsung-galaxy-s24-ultra.html';
  const product = ishoppingScraper.extractProductFromHtml(isHtml, isUrl);

  assert(product !== null, 'iShopping extracted product from HTML fixture');
  assert(Boolean(product?.name.includes('Samsung Galaxy S24 Ultra')), 'iShopping title correctly extracted', product?.name);
  assert(product?.price === 399999, 'iShopping price correctly parsed as 399999', product?.price);
  assert(product?.originalPrice === 430000, 'iShopping original price parsed as 430000', product?.originalPrice);
  assert(product?.storeSlug === 'ishopping', 'iShopping storeSlug is correct', product?.storeSlug);
}

// ============================================================
// 12. Metro Scraper Tests
// ============================================================
section('Metro Scraper — Real Fixture');

const metroScraper = new MetroScraper();
const metroFixturePath = path.join(fixturesDir, 'metro_product.html');

if (fs.existsSync(metroFixturePath)) {
  const metroHtml = fs.readFileSync(metroFixturePath, 'utf8');
  const metroUrl = 'https://www.metro.pk/olpers-milk-1l.html';
  const product = metroScraper.extractProductFromHtml(metroHtml, metroUrl);

  assert(product !== null, 'Metro extracted product from HTML fixture');
  assert(Boolean(product?.name.includes("Olper's Full Cream Milk")), 'Metro title correctly extracted', product?.name);
  assert(product?.price === 310, 'Metro price correctly parsed as 310', product?.price);
  assert(product?.originalPrice === 330, 'Metro original price parsed as 330', product?.originalPrice);
  assert(product?.storeSlug === 'metro', 'Metro storeSlug is correct', product?.storeSlug);
}

// ============================================================
// 13. Carrefour Scraper Tests
// ============================================================
section('Carrefour Scraper — Real Fixture');

const carrefourScraper = new CarrefourScraper();
const carrefourFixturePath = path.join(fixturesDir, 'carrefour_product.html');

if (fs.existsSync(carrefourFixturePath)) {
  const cfHtml = fs.readFileSync(carrefourFixturePath, 'utf8');
  const cfUrl = 'https://www.carrefour.pk/mafpak/en/p/nestle-milkpak-1l';
  const product = carrefourScraper.extractProductFromHtml(cfHtml, cfUrl);

  assert(product !== null, 'Carrefour extracted product from HTML fixture');
  assert(Boolean(product?.name.includes('Nestle Milkpak Full Cream Milk')), 'Carrefour title correctly extracted', product?.name);
  assert(product?.price === 315, 'Carrefour price correctly parsed as 315', product?.price);
  assert(product?.originalPrice === 335, 'Carrefour original price parsed as 335', product?.originalPrice);
  assert(product?.storeSlug === 'carrefour', 'Carrefour storeSlug is correct', product?.storeSlug);
}

// ============================================================
// 14. Scraper Registry Tests (All 12 Authoritative Stores)
// ============================================================
section('Scraper Registry — Registration & Instantiation (All 12 Stores)');

const registry = ScraperRegistry.getInstance();
const expectedStores = [
  'priceoye',
  'daraz',
  'paklap',
  'telemart',
  'mega-pk',
  'shophive',
  'homeshopping',
  'ishopping',
  'metro',
  'carrefour',
  'naheed',
  'al-fatah',
];

for (const slug of expectedStores) {
  assert(registry.has(slug), `ScraperRegistry has '${slug}' registered`);
  const instance = registry.get(slug);
  assert(instance !== null, `ScraperRegistry returns valid instance for '${slug}'`);
  assert(instance?.getStoreSlug().toLowerCase() === slug.replace('_', '-'), `Instance has correct storeSlug for '${slug}'`);
}

// ============================================================
// 15. Increment 10C: Stock & Discontinued Detection Tests
// ============================================================
section('Increment 10C — PriceOye DISCONTINUED, All-Sold-Out & Shopify available: false');

{
  // PriceOye DISCONTINUED listing (even with misleading schema.org/InStock JSON-LD & 3rd-party stock entry)
  const discontinuedHtml = `<html><head>
    <script type="application/ld+json">
      {"@type":"Product","name":"Apple iPhone 6s Plus","productID":113,"brand":"Apple","offers":{"@type":"Offer","price":"38799.00","availability":"http://schema.org/InStock"}}
    </script>
  </head><body>
    <div id="product-section">
      <div class="ribbon ribbon_discontinued">DISCONTINUED</div>
      <div id="product-summary">
        <div class="product-title-with-badge"><span class="product-title-text">Apple iPhone 6s Plus</span></div>
        <span class="summary-price price-size-lg">Rs 38,799</span>
        <div class="po-variant-card">
          <div class="product-variant"><ul class="colors"><li class="active"><span class="sold-out-tag active"></span>Grey</li><li><span class="sold-out-tag"></span>Silver</li></ul></div>
          <div class="product-variant"><ul class="sizes colors"><li class="size-item active sold-out"><a><span>32GB</span></a></li><li class="size-item sold-out"><a><span>64GB</span></a></li></ul></div>
        </div>
        <div id="compare-desktop-btn"><a class="btn btn-primary" href="/compare">Compare</a></div>
      </div>
    </div>
    <script>
      window.product_data = {"product_status":"discontinued","fb_metadata":{"availability":"out of stock"},"product_config":{"dataPrices":{"grey":{"64gb":[{"product_id":113,"product_price":"30,500","product_availability":"In Stock","product_availability_index":"1","store_id":3,"stock_qty":0}]}}}};
    </script>
  </body></html>`;

  const discRes = priceoyeScraper.extractProductFromHtml(
    discontinuedHtml,
    'https://priceoye.pk/mobiles/apple/apple-iphone-6s-plus'
  );
  assert(discRes !== null, 'PriceOye discontinued parser still returns metadata for purge classification');
  assert(discRes?.isDiscontinued === true, 'PriceOye DISCONTINUED ribbon & product_status marks isDiscontinued=true', discRes?.isDiscontinued);
  assert(discRes?.inStock === false, 'PriceOye DISCONTINUED listing forces inStock=false despite lying JSON-LD InStock', discRes?.inStock);

  const discVariants = priceoyeScraper.extractAllVariantsFromHtml(
    discontinuedHtml,
    'https://priceoye.pk/mobiles/apple/apple-iphone-6s-plus'
  );
  assert(
    discVariants.every((v) => v.isDiscontinued === true && v.inStock === false),
    'PriceOye multi-variant discontinued phone propagates isDiscontinued=true and inStock=false to all tiers'
  );
}

{
  // PriceOye Soundpeats Q3 Pro ANC style non-tiered OOS listing (array dataPrices + product_avail_index=3 + sold-out color chip + no Buy button)
  const poOosEarbudsHtml = `<html><head>
    <script type="application/ld+json">
      {"@type":"Product","name":"Soundpeats Q3 Pro ANC Wireless Earbuds","productID":14672,"brand":"Soundpeats","offers":{"@type":"Offer","price":"5395.00","availability":"http://schema.org/InStock"}}
    </script>
  </head><body>
    <div id="product-summary">
      <h3>Soundpeats Q3 Pro ANC Wireless Earbuds</h3>
      <span class="summary-price price-size-lg">Rs 5,395</span>
      <div class="po-variant-card">
        <div class="product-variant"><ul class="colors"><li class="active"><span class="sold-out-tag active"></span>Black</li></ul></div>
      </div>
      <div id="order-desktop-button" class="action-btn">
        <form id="order-form"><input type="hidden" name="product_avail_index" value="3"><input type="hidden" name="stockQty" value="0"></form>
        <a class="ga-dataset btn btn-primary">Compare</a>
      </div>
    </div>
    <script>
      window.product_data = {"product_status":"launched","fb_metadata":{"availability":"out of stock"},"product_config":{"dataPrices":{"black":[[{"product_id":14672,"product_price":"5,395","product_availability":"Out Of Stock","product_availability_index":"3","store_id":9999,"stock_qty":0}]]}}};
    </script>
  </body></html>`;

  const poOosEarbuds = priceoyeScraper.extractProductFromHtml(
    poOosEarbudsHtml,
    'https://priceoye.pk/wireless-earbuds/soundpeats/soundpeats-q3-pro-anc-wireless-earbuds'
  );
  assert(poOosEarbuds !== null && poOosEarbuds.isDiscontinued === false, 'Launched OOS earbuds are not misclassified as discontinued');
  assert(poOosEarbuds?.inStock === false, 'PriceOye OOS non-tiered listing with sold-out chip & avail_index=3 marks inStock=false', poOosEarbuds?.inStock);

  // Distributor-fulfilled PriceOye listing has warehouse `stock_qty: 0` alongside `"In Stock"` & index `"1"`
  const poDropshipInStockHtml = `<html><head>
    <script type="application/ld+json">
      {"@type":"Product","name":"Aurafit AM29 Smartwatch","productID":15837,"brand":"Aurafit","offers":{"@type":"Offer","price":"10499.00","availability":"http://schema.org/InStock"}}
    </script>
  </head><body>
    <div id="product-summary">
      <h3>Aurafit AM29 Smartwatch</h3>
      <span class="summary-price price-size-lg">Rs 10,499</span>
      <div class="po-variant-card"><div class="product-variant"><ul class="colors"><li class="active">Black</li></ul></div></div>
      <form id="order-form"><input type="hidden" name="product_avail_index" value="1"><input type="hidden" name="stockQty" value="0"></form>
    </div>
    <script>
      window.product_data = {"product_status":"launched","fb_metadata":{"availability":"in stock"},"product_config":{"dataPrices":{"black":[[{"product_id":15837,"product_price":"10,499","product_availability":"In Stock","product_availability_index":"1","store_id":9999,"stock_qty":0}]]}}};
    </script>
  </body></html>`;
  const poDropshipRes = priceoyeScraper.extractProductFromHtml(
    poDropshipInStockHtml,
    'https://priceoye.pk/smart-watches/assorted/aurafit-am29-smartwatch'
  );
  assert(poDropshipRes !== null && poDropshipRes.inStock === true && poDropshipRes.isDiscontinued === false, 'PriceOye distributor-fulfilled listing with stock_qty:0 and avail_index=1 preserves inStock=true');
}

{
  // PriceOye multi-variant where EVERY Color & Storage chip is Sold Out and no Buy Now button exists
  const allChipsSoldOutHtml = `<html><body>
    <h1 class="product-title">Test Phone All Sold Out</h1>
    <input type="hidden" name="product_id" value="99001" />
    <div class="summary-price price-size-lg">Rs. 45,000</div>
    <div class="po-variant-card">
      <div class="product-variant"><ul class="colors"><li class="sold-out"><a>Black (Sold Out)</a></li><li class="sold-out"><a>Blue (Sold Out)</a></li></ul></div>
      <div class="product-variant"><ul class="sizes colors"><li class="size-item sold-out"><a>64GB</a></li><li class="size-item sold-out"><a>128GB</a></li></ul></div>
    </div>
    <div class="action-btn"><button class="btn" disabled>Notify Me</button><a class="btn btn-primary">Compare</a></div>
    <script>
      window.product_data = {"product_status":"launched","product_config":{"dataPrices":{
        "black":{"64gb":[{"product_id":99001,"product_price":"45,000","product_availability":"Out Of Stock","product_availability_index":"3","stock_qty":0}]},
        "blue":{"128gb":[{"product_id":99001,"product_price":"52,000","product_availability":"In Stock","product_availability_index":"1","stock_qty":1}]}
      }}};
    </script>
  </body></html>`;

  const allSoldRes = priceoyeScraper.extractProductFromHtml(allChipsSoldOutHtml, 'https://priceoye.pk/mobiles/test/all-sold');
  assert(allSoldRes !== null && allSoldRes.inStock === false, 'PriceOye with every Color & Storage chip marked Sold Out returns inStock=false', allSoldRes?.inStock);

  const allSoldVars = priceoyeScraper.extractAllVariantsFromHtml(allChipsSoldOutHtml, 'https://priceoye.pk/mobiles/test/all-sold');
  assert(
    allSoldVars.length > 0 && allSoldVars.every((v) => v.inStock === false),
    'PriceOye extractAllVariantsFromHtml propagates all-chips Sold Out to inStock=false'
  );
}

{
  // PriceOye JSON-LD Discontinued schema check
  const ldDiscHtml = `<html><head>
    <script type="application/ld+json">
      {"@type":"Product","name":"Old Phone Discontinued","productID":777,"offers":{"@type":"Offer","price":"15000","availability":"https://schema.org/Discontinued"}}
    </script>
  </head><body></body></html>`;
  const ldDiscRes = priceoyeScraper.extractProductFromHtml(ldDiscHtml, 'https://priceoye.pk/mobiles/old/phone');
  assert(ldDiscRes !== null && ldDiscRes.isDiscontinued === true && ldDiscRes.inStock === false, 'JSON-LD schema.org/Discontinued sets isDiscontinued=true and inStock=false');
}

{
  // Telemart & Al-Fatah Shopify JSON `available: false` and missing `available` (`undefined`) must NEVER default to inStock=true
  const oosShopify = {
    id: 9444277584092,
    title: 'Soundpeats Q3 Pro ANC Wireless Earbuds',
    handle: 'soundpeats-q3-pro-anc-wireless-earbuds',
    vendor: 'Soundpeats',
    variants: [{ id: 1, price: '4899.00', available: false }],
  };
  const oosRes = telemartScraper.extractFromShopifyProduct(oosShopify);
  assert(oosRes !== null && oosRes.inStock === false, 'Shopify JSON available:false sets inStock=false cleanly', oosRes?.inStock);

  const missingAvailShopify = {
    id: 9444277584093,
    title: 'Missing Avail Item',
    handle: 'missing-avail-item',
    variants: [{ id: 2, price: '5000.00' }],
  };
  const missingAvailRes = telemartScraper.extractFromShopifyProduct(missingAvailShopify);
  assert(missingAvailRes !== null && missingAvailRes.inStock === false, 'Shopify JSON missing `available` field does not fabricate inStock=true', missingAvailRes?.inStock);

  const multiTierShopify = {
    id: 9444277584094,
    title: 'Multi Variant Phone',
    handle: 'multi-variant-phone',
    variants: [
      { id: 10, price: '50000.00', available: false },
      { id: 11, price: '55000.00', available: true },
    ],
  };
  const multiTierRes = telemartScraper.extractFromShopifyProduct(multiTierShopify);
  assert(multiTierRes !== null && multiTierRes.inStock === true, 'Shopify JSON with any available:true variant reports inStock=true');

  const telemartOosHtml = `<html><body>
    <script>window.out_of_stock = "Sold Out";</script>
    <h1>Soundpeats Q3 Pro ANC Wireless Earbuds</h1>
    <div class="price-item--regular">Rs. 4,899</div>
    <form action="/cart/add"><button name="add" disabled>Sold Out</button></form>
  </body></html>`;
  const tmHtmlRes = telemartScraper.extractFromHtml(telemartOosHtml, 'https://www.telemart.pk/products/soundpeats-q3-pro-anc-wireless-earbuds');
  assert(tmHtmlRes !== null && tmHtmlRes.inStock === false, 'Telemart HTML with disabled Sold Out button returns inStock=false', tmHtmlRes?.inStock);
}

{
  // Increment 10C.1 — Exact QCY T13 Pro Anc pattern:
  // JSON / JSON-LD / avail_index LIE saying "In Stock" / "1", while only color chip has sold-out-tag & Compare-only CTA (NO Add to Cart).
  const qcyT13ProLyingJsonHtml = `<html><head>
    <script type="application/ld+json">
      {"@type":"Product","name":"QCY T13 Pro Anc Wireless Earbuds","productID":16514,"brand":"QCY","offers":{"@type":"Offer","price":"3995.00","availability":"http://schema.org/InStock"}}
    </script>
  </head><body>
    <div id="product-summary">
      <h3>QCY T13 Pro Anc Wireless Earbuds</h3>
      <span class="summary-price price-size-lg">Rs 3,995</span>
      <div class="po-variant-card">
        <div class="product-variant">
          <ul class="colors">
            <li class="active"><a class="MYcolors"><div class="color-swatch black active"><span class="sold-out-tag active"></span>Black</div></a></li>
          </ul>
        </div>
      </div>
      <div id="order-desktop-button" class="action-btn">
        <form id="order-form"><input type="hidden" name="product_avail_index" value="1"><input type="hidden" name="stockQty" value="10"></form>
      </div>
      <div id="compare-desktop-btn" class="action-btn"><a class="btn btn-primary">Compare</a></div>
    </div>
    <script>
      window.product_data = {"product_status":"launched","product_availability":"In Stock","product_availability_index":"1","fb_metadata":{"availability":"in stock"},"product_config":{"dataPrices":{"black":[[{"product_id":16514,"product_price":"3,995","product_availability":"In Stock","product_availability_index":"1","store_id":9999,"stock_qty":5}]]}}};
    </script>
  </body></html>`;
  const qcyRes = priceoyeScraper.extractProductFromHtml(
    qcyT13ProLyingJsonHtml,
    'https://priceoye.pk/wireless-earbuds/qcy/qcy-t13-pro-anc-wireless-earbuds'
  );
  assert(qcyRes !== null && qcyRes.inStock === false, 'PriceOye QCY T13 Pro ANC pattern (all color chips Sold Out + Compare only, JSON lies In Stock) returns inStock=false', qcyRes?.inStock);

  // Hydrated Compare-only PDP even without color chips must return inStock=false when Add to Cart is missing and SSR <!----> slot is absent
  const compareOnlyNoChipsHtml = `<html><body>
    <h3 class="product-title">Compare Only Earbuds</h3>
    <span class="summary-price price-size-lg">Rs 4,500</span>
    <div id="order-desktop-button" class="action-btn">
      <form id="order-form"><input type="hidden" name="product_avail_index" value="1"></form>
    </div>
    <div id="compare-desktop-btn" class="action-btn"><a class="btn btn-primary">Compare</a></div>
    <script>
      window.product_data = {"product_status":"launched","product_config":{"dataPrices":{"default":[[{"product_id":8888,"product_price":"4,500","product_availability":"In Stock","product_availability_index":"1","store_id":9999}]]}}};
    </script>
  </body></html>`;
  const cmpOnlyRes = priceoyeScraper.extractProductFromHtml(
    compareOnlyNoChipsHtml,
    'https://priceoye.pk/wireless-earbuds/test/compare-only'
  );
  assert(cmpOnlyRes !== null && cmpOnlyRes.inStock === false, 'PriceOye hydrated Compare-only PDP without Add to Cart button marks inStock=false', cmpOnlyRes?.inStock);

  // Soft-404 detection across Shopify (TeleX), WooCommerce, and Magento
  assert(
    isSoft404Html('<html><head><title>404 Not Found | TeleX</title></head><body><h1>Oops! Page Not Found.</h1><p>The page you requested does not exist.</p></body></html>', 'https://www.telex.pk/products/qcy-t13-anc-true-bluetooth-wireless-earbuds') === true,
    'isSoft404Html detects Shopify TeleX 404 page accurately'
  );
  assert(
    isSoft404Html('<html><head><title>Samsung Galaxy A07 - Naheed</title></head><body><h1>Samsung Galaxy A07</h1></body></html>', 'https://www.naheed.pk/samsung-galaxy-a07') === false,
    'isSoft404Html does not false-positive on valid product page'
  );

  // Al-Fatah redirect validation: /collections/ rejected, /products/<handle> accepted
  assert(
    validateStoreRedirect({
      storeSlug: 'al-fatah',
      originalUrl: 'https://www.alfatah.com.pk/product/haier-dishwasher/',
      finalUrl: 'https://alfatah.com.pk/collections/dishwashers',
    }).isValid === false,
    'RedirectValidator rejects Al-Fatah legacy redirect to /collections/ listing'
  );
  assert(
    validateStoreRedirect({
      storeSlug: 'al-fatah',
      originalUrl: 'https://www.alfatah.com.pk/product/canon-35g/',
      finalUrl: 'https://alfatah.com.pk/products/canon-35-gallons-electric-and-gas-geyser',
    }).isValid === true,
    'RedirectValidator accepts Al-Fatah legacy redirect to Shopify /products/ PDP'
  );

  // Al-Fatah Shopify image upgrade helper (missing or legacy /wp-content/uploads/ replacement)
  assert(shouldReplaceProductImageUrl(null) === true, 'shouldReplaceProductImageUrl triggers for null image');
  assert(shouldReplaceProductImageUrl('   ') === true, 'shouldReplaceProductImageUrl triggers for whitespace image');
  assert(
    shouldReplaceProductImageUrl('https://www.alfatah.com.pk/wp-content/uploads/2026/03/43.jpg') === true,
    'shouldReplaceProductImageUrl triggers for legacy /wp-content/uploads/ URL'
  );
  assert(
    shouldReplaceProductImageUrl('https://images.priceoye.pk/samsung-galaxy-a08.jpg') === false,
    'shouldReplaceProductImageUrl preserves non-legacy CDN image URLs'
  );
  assert(
    extractShopifyPrimaryImageUrl({
      images: [{ src: 'https://cdn.shopify.com/s/files/1/0758/9072/0999/files/item.jpg?v=1772791674&utm_source=ig' }],
    }) === 'https://cdn.shopify.com/s/files/1/0758/9072/0999/files/item.jpg?v=1772791674',
    'extractShopifyPrimaryImageUrl keeps CDN version param and strips tracking params'
  );
  assert(
    extractShopifyPrimaryImageUrl({ featured_image: '//alfatah.com.pk/cdn/shop/files/a.jpg' }) ===
      'https://alfatah.com.pk/cdn/shop/files/a.jpg',
    'extractShopifyPrimaryImageUrl upgrades protocol-relative Shopify URLs'
  );
  assert(
    extractShopifyPrimaryImageUrl({
      images: [{ src: 'https://www.alfatah.com.pk/wp-content/uploads/2026/03/43.jpg' }],
    }) === null,
    'extractShopifyPrimaryImageUrl rejects legacy /wp-content/uploads/ URLs'
  );
  assert(
    resolveProductImageUpgrade(
      'https://www.alfatah.com.pk/wp-content/uploads/2026/03/43.jpg',
      'https://cdn.shopify.com/s/files/1/0758/9072/0999/files/43.jpg?v=1'
    ) === 'https://cdn.shopify.com/s/files/1/0758/9072/0999/files/43.jpg?v=1',
    'resolveProductImageUpgrade replaces legacy /wp-content/uploads/ with Shopify CDN URL'
  );
  assert(
    resolveProductImageUpgrade(
      'https://images.priceoye.pk/existing-good.jpg',
      'https://cdn.shopify.com/s/files/1/0758/9072/0999/files/43.jpg?v=1'
    ) === null,
    'resolveProductImageUpgrade never overwrites existing non-legacy product images'
  );

  // PriceOye Preorder launch pattern (e.g. Xiaomi Redmi Note 17 5G: product_avail_index="4", dataPrices availability="preorder", SSR order-form slot)
  const preorderLaunchHtml = `<html><body>
    <h3 class="product-title">Xiaomi Redmi Note 17 5G</h3>
    <span class="summary-price price-size-lg">Rs 115,495</span>
    <span class="summary-price line-through">Rs 119,999</span>
    <div class="product-variant"><ul class="colors">
      <li class="active"><span class="color-status-tag active">preorder</span><a class="MYcolors">Black</a></li>
    </ul></div>
    <div class="product-variant"><ul class="sizes colors">
      <li class="size-item active"><a data-vars-location="storage" class="active">256gb - 8gb ram</a></li>
    </ul></div>
    <div id="order-desktop-button" class="action-btn">
      <form method="POST" action="https://priceoye.pk/orders/create" id="order-form">
        <input type="hidden" name="product_id" value="18450">
        <input type="hidden" name="product_avail_index" value="4">
        <input type="hidden" name="price" value="115,495">
      </form><!---->
    </div>
    <div id="compare-desktop-btn" class="action-btn"><a class="btn btn-primary">Compare</a></div>
    <script>
      window.product_data = {"product_status":"launched","fb_metadata":{"availability":"pending"},"product_config":{"dataPrices":{"black":{"256gb - 8gb ram":[{"product_id":18450,"flavor_id":33933,"product_price":"115,495","retail_price":"119,999","product_availability":"preorder","product_availability_index":"4","store_id":9999,"stock_qty":0,"saving_percent":4}]}}}};
    </script>
  </body></html>`;
  const preVariants = priceoyeScraper.extractAllVariantsFromHtml(
    preorderLaunchHtml,
    'https://priceoye.pk/mobiles/xiaomi/xiaomi-redmi-note-17-5g'
  );
  assert(
    preVariants.length === 1 &&
      preVariants[0].price === 115495 &&
      preVariants[0].originalPrice === 119999 &&
      preVariants[0].inStock === true &&
      preVariants[0].isDiscontinued === false &&
      preVariants[0].ramGb === 8 &&
      preVariants[0].storageGb === 256,
    'PriceOye priced Preorder launch (Redmi Note 17 5G pattern) extracts as active inStock=true with specs',
    preVariants[0]
  );

  // PriceOye "Request Mobiles" / "Request Product" / "Notify Me" OOS pattern (verified on Samsung Galaxy A07s)
  const requestMobilesLyingJsonHtml = `<html><head>
    <script type="application/ld+json">
      {"@type":"Product","name":"Samsung Galaxy A07s","productID":18260,"brand":"Samsung","offers":{"@type":"Offer","price":"44995.00","availability":"http://schema.org/InStock"}}
    </script>
  </head><body>
    <h3 class="product-title">Samsung Galaxy A07s</h3>
    <span class="summary-price price-size-lg">Rs 44,995</span>
    <div id="order-desktop-button" class="action-btn">
      <form method="POST" action="https://priceoye.pk/orders/create" id="order-form">
        <input type="hidden" name="store_id" value="9999">
        <input type="hidden" name="product_avail_index" value="1">
        <input type="hidden" name="price" value="44,995">
      </form>
      <a class="btn" data-flavor="33607" href="https://priceoye.pk/request_mobile/33607/18260"> Request Mobiles</a>
    </div>
    <div id="compare-desktop-btn" class="action-btn"><a href="https://priceoye.pk/mobiles/compare">Compare</a></div>
    <script>
      window.product_data = {"product_status":"launched","product_availability":"In Stock","product_availability_index":"1","product_config":{"dataPrices":{"black":{"64gb - 4gb ram":[{"product_id":18260,"flavor_id":33607,"product_price":"44,995","retail_price":"47,999","product_availability":"In Stock","product_availability_index":"1","store_id":9999,"stock_qty":5}]}}}};
    </script>
  </body></html>`;
  const reqMobStatus = inspectPriceOyePageStatus(requestMobilesLyingJsonHtml);
  assert(
    reqMobStatus.hasExplicitOosButton === true &&
      reqMobStatus.hasOrderFormInStock === false &&
      reqMobStatus.inStock === false,
    'PriceOye "Request Mobiles" CTA forces hasExplicitOosButton=true and inStock=false even if JSON lies In Stock',
    reqMobStatus
  );
  const reqMobProd = priceoyeScraper.extractProductFromHtml(
    requestMobilesLyingJsonHtml,
    'https://priceoye.pk/mobiles/samsung/samsung-galaxy-a07s'
  );
  assert(reqMobProd !== null && reqMobProd.inStock === false, 'PriceOyeScraper marks Samsung Galaxy A07s Request Mobiles pattern as inStock=false', reqMobProd?.inStock);
  const reqMobVars = priceoyeScraper.extractAllVariantsFromHtml(
    requestMobilesLyingJsonHtml,
    'https://priceoye.pk/mobiles/samsung/samsung-galaxy-a07s'
  );
  assert(
    reqMobVars.length === 1 && reqMobVars[0].inStock === false,
    'PriceOye multi-variant parser propagates Request Mobiles OOS to variant offers'
  );

  // "Request Product" and "Notify Me" CTAs also force inStock=false
  const requestProductHtml = `<html><body>
    <h3>Test Gadget</h3>
    <span class="summary-price price-size-lg">Rs 12,000</span>
    <div id="order-desktop-button"><a class="btn">Request Product</a></div>
  </body></html>`;
  const reqProdStatus = inspectPriceOyePageStatus(requestProductHtml);
  assert(
    reqProdStatus.hasExplicitOosButton === true && reqProdStatus.inStock === false,
    'PriceOye "Request Product" CTA marks inStock=false',
    reqProdStatus
  );

  const notifyMeHtml = `<html><body>
    <h3>Test Phone</h3>
    <span class="summary-price price-size-lg">Rs 25,000</span>
    <div id="order-desktop-button"><button class="btn">Notify Me</button></div>
  </body></html>`;
  const notifyStatus = inspectPriceOyePageStatus(notifyMeHtml);
  assert(
    notifyStatus.hasExplicitOosButton === true && notifyStatus.inStock === false,
    'PriceOye "Notify Me" CTA marks inStock=false',
    notifyStatus
  );

  // Sold-out size chip overrides lying JSON In Stock for that specific tier
  const soldSizeLyingJsonHtml = `<html><body>
    <h1 class="product-title">Mixed Stock Phone</h1>
    <input type="hidden" name="product_id" value="99555" />
    <div class="summary-price price-size-lg">Rs 50,000</div>
    <ul class="po-variant-card">
      <li class="size-item active"><a class="active" data-vars-location="storage">64GB - 4GB RAM</a></li>
      <li class="size-item sold-out"><a data-vars-location="storage">128GB - 4GB RAM</a></li>
    </ul>
    <div id="order-desktop-button" class="action-btn">
      <form id="order-form"><input type="hidden" name="product_avail_index" value="1"></form><!---->
    </div>
    <script>
      window.product_data = {"product_status":"launched","product_config":{"dataPrices":{"black":{
        "64gb - 4gb ram":[{"product_id":99555,"product_price":"50,000","product_availability":"In Stock","product_availability_index":"1","store_id":9999}],
        "128gb - 4gb ram":[{"product_id":99555,"product_price":"60,000","product_availability":"In Stock","product_availability_index":"1","store_id":9999}]
      }}}};
    </script>
  </body></html>`;
  const mixedVars = priceoyeScraper.extractAllVariantsFromHtml(soldSizeLyingJsonHtml, 'https://priceoye.pk/mobiles/test/mixed');
  const mvOk = mixedVars.find((v) => v.storageGb === 64);
  const mvSold = mixedVars.find((v) => v.storageGb === 128);
  assert(
    mvOk?.inStock === true && mvSold?.inStock === false,
    'PriceOye sold-out storage chip overrides lying dataPrices In Stock for that tier while preserving active tier',
    { mvOk: mvOk?.inStock, mvSold: mvSold?.inStock }
  );

  // 15-minute runtime live refresh policy & cooldown isolation tests
  assert(ON_DEMAND_COOLDOWN_MS === 15 * 60 * 1000, 'Runtime refresh cooldown is strictly 15 minutes');
  assert(ON_DEMAND_STALE_MS === 15 * 60 * 1000, 'Runtime refresh staleness threshold is strictly 15 minutes');
  assert(ON_DEMAND_TIMEOUT_MS === 5500, 'Runtime refresh timeout budget is 5.5s (safe inside Vercel Hobby 10s)');

  const fixedNow = Date.now();
  const freshIso = new Date(fixedNow - 14 * 60 * 1000).toISOString();
  const staleIso = new Date(fixedNow - 16 * 60 * 1000).toISOString();
  assert(
    isOfferOlderThan(freshIso, ON_DEMAND_STALE_MS, fixedNow) === false,
    '14-minute-old offer is NOT stale under 15-minute threshold'
  );
  assert(
    isOfferOlderThan(staleIso, ON_DEMAND_STALE_MS, fixedNow) === true,
    '16-minute-old offer IS stale under 15-minute threshold'
  );
  assert(
    isOfferOlderThan(null, ON_DEMAND_STALE_MS, fixedNow) === true,
    'Missing last_scraped_at timestamp is treated as stale'
  );
  assert(
    getOnDemandCooldownKey('samsung-galaxy-a07s', 'v1') !==
      getOnDemandCooldownKey('samsung-galaxy-a07s', 'v2'),
    'Per-variant cooldown keys isolate switching to a different stale variant pill'
  );
  assert(
    getOnDemandCooldownKey('samsung-galaxy-a07s') === 'samsung-galaxy-a07s',
    'Unscoped cooldown key defaults cleanly to product slug'
  );
}

// ============================================================
// 16. Telemart Multi-Storage Shopify Variant Grouping Tests
// ============================================================
section('Telemart Multi-Storage Shopify Variant Grouping');
{
  const s26UltraShopifyJs = {
    id: 9428460000000,
    title: 'Samsung Galaxy S26 Ultra Dual Sim With Official Warranty',
    handle: 'samsung-galaxy-s26-ultra-dual-sim-with-official-warranty',
    vendor: 'Samsung',
    type: 'Smart Phone',
    options: [
      { name: 'Storage', position: 1, values: ['12GB/256GB', '12GB/512GB'] },
      { name: 'Color', position: 2, values: ['Black', 'Ice Blue', 'White', 'Voilet'] },
    ],
    images: [{ src: 'https://cdn.shopify.com/s/files/1/0830/0897/9164/files/s26u.png?v=1' }],
    variants: [
      { id: 51110448398556, title: '12GB/256GB / Black', option1: '12GB/256GB', option2: 'Black', price: 38944900, compare_at_price: 48431100, available: true, sku: 'TM-S26U12/256-BK' },
      { id: 51110448431324, title: '12GB/256GB / Ice Blue', option1: '12GB/256GB', option2: 'Ice Blue', price: 38944900, compare_at_price: 48431100, available: true, sku: 'TM-S26U12/256-BL' },
      { id: 51110448496860, title: '12GB/256GB / Voilet', option1: '12GB/256GB', option2: 'Voilet', price: 38944900, compare_at_price: 48431100, available: false, sku: 'TM-S26U12/256-VLT' },
      { id: 51110448529628, title: '12GB/512GB / Black', option1: '12GB/512GB', option2: 'Black', price: 43944900, compare_at_price: 55806100, available: false, sku: 'TM-S26U12/512-BK' },
      { id: 51110448562396, title: '12GB/512GB / Ice Blue', option1: '12GB/512GB', option2: 'Ice Blue', price: 43944900, compare_at_price: 55806100, available: false, sku: 'TM-S26U12/512-BL' },
    ],
  };

  const allSoldTiers = telemartScraper.extractAllVariantsFromShopifyProduct(
    s26UltraShopifyJs,
    'https://www.telex.pk',
    { pricesInMinorUnits: true }
  );
  assert(allSoldTiers.length === 2, 'Collapses 5 color variants into 2 canonical storage tiers', allSoldTiers.length);
  const t256 = allSoldTiers.find((t) => t.ramGb === 12 && t.storageGb === 256);
  const t512 = allSoldTiers.find((t) => t.ramGb === 12 && t.storageGb === 512);
  assert(
    t256?.price === 389449 && t256?.originalPrice === 484311 && t256?.inStock === true && t256?.sourceUrl.includes('variant=51110448398556'),
    'Telemart 12GB/256GB converts minor units once (389449, never 3894) and reports In Stock',
    t256
  );
  assert(
    t512?.price === 439449 && t512?.originalPrice === 558061 && t512?.inStock === false && t512?.sourceIdentifier === '9428460000000:12gb:512gb',
    'Telemart 12GB/512GB with all colors unavailable reports Out of Stock at Rs. 439,449',
    t512
  );

  // Mixed color availability inside 12GB/512GB: Black OOS, Ice Blue In Stock -> inStock=true picking Ice Blue
  const mixedJs = {
    ...s26UltraShopifyJs,
    variants: [
      ...s26UltraShopifyJs.variants.slice(0, 4),
      { id: 51110448562396, title: '12GB/512GB / Ice Blue', option1: '12GB/512GB', option2: 'Ice Blue', price: 43944900, compare_at_price: 55806100, available: true, sku: 'TM-S26U12/512-BL' },
    ],
  };
  const mixedTiers = telemartScraper.extractAllVariantsFromShopifyProduct(
    mixedJs,
    'https://www.telex.pk',
    { pricesInMinorUnits: true }
  );
  const mixed512 = mixedTiers.find((t) => t.ramGb === 12 && t.storageGb === 512);
  assert(
    mixed512?.inStock === true && mixed512?.sourceUrl.includes('variant=51110448562396'),
    'Telemart collapses colors using anyVariantInTierAvailable and picks available Ice Blue variant',
    mixed512
  );

  // Decimal string /products.json payload (pricesInMinorUnits: false)
  const decimalJson = {
    ...s26UltraShopifyJs,
    variants: s26UltraShopifyJs.variants.map((v) => ({
      ...v,
      price: (v.price / 100).toFixed(2),
      compare_at_price: (v.compare_at_price / 100).toFixed(2),
    })),
  };
  const decTiers = telemartScraper.extractAllVariantsFromShopifyProduct(decimalJson, 'https://www.telex.pk');
  assert(
    decTiers.length === 2 && decTiers[0].price === 389449 && decTiers[1].price === 439449,
    'Telemart /products.json decimal string payload parses identical PKR prices',
    decTiers.map((t) => t.price)
  );
}

console.log('\n══════════════════════════════════════════════════');
console.log(`  RESULTS: ${passed} passed, ${failed} failed`);
console.log('══════════════════════════════════════════════════\n');

if (failed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}

