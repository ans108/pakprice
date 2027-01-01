import assert from 'assert';
import { parseShophiveLiveHtml } from '../services/onDemandRefreshService';

// 1. Exact Shophive Magento 2 OOS pattern observed on Apple iPhone 16e:
//    - No JSON-LD
//    - data-price-amount="0" on clone/placeholder element
//    - Real price in meta[property="product:price:amount"] and priceBox JSON
//    - stock unavailable + no Add to Cart button
const oosIphone16eHtml = `
<!doctype html>
<html>
  <head>
    <title>Apple iPhone 16e 256GB Price in Pakistan (PTA) | ShopHive</title>
    <meta property="product:price:amount" content="329999" />
  </head>
  <body>
    <div class="product-info-main">
      <div class="price-box">
        <span data-price-type="finalPrice" data-price-amount="0"></span>
      </div>
      <div class="stock unavailable"><span>Out of stock</span></div>
    </div>
    <script type="text/x-magento-init">
      {"#product_addtocart_form":{"priceBox":{"prices":{"finalPrice":{"amount":329999,"adjustments":[]}}}}}
    </script>
  </body>
</html>
`;

const parsedOos = parseShophiveLiveHtml(
  oosIphone16eHtml,
  'https://www.shophive.com/apple-iphone-16e-256gb-pta-approved/'
);
assert.ok(parsedOos && !('kind' in parsedOos), 'Should parse Shophive OOS PDP via meta/JSON fallback');
assert.strictEqual(parsedOos.price, 329999, 'Should extract 329999 and ignore data-price-amount="0"');
assert.strictEqual(parsedOos.inStock, false, 'Should mark OOS when stock unavailable and no Add to Cart button');

// 2. Price-only JSON fallback (no meta tag, no JSON-LD, data-price-amount="0")
const jsonOnlyOosHtml = `
<html>
  <body>
    <div class="product-info-main">
      <span data-price-type="finalPrice" data-price-amount="0"></span>
    </div>
    <script>{"finalPrice":{"amount":279999,"adjustments":[]}}</script>
  </body>
</html>
`;
const parsedJsonOnly = parseShophiveLiveHtml(
  jsonOnlyOosHtml,
  'https://www.shophive.com/apple-iphone-16e-128gb-pta-approved/'
);
assert.ok(parsedJsonOnly && !('kind' in parsedJsonOnly), 'Should parse priceBox JSON fallback');
assert.strictEqual(parsedJsonOnly.price, 279999, 'Should extract 279999 from finalPrice JSON');
assert.strictEqual(
  parsedJsonOnly.inStock,
  false,
  'Should mark OOS when product-info-main lacks Add to Cart and stock available'
);

// 3. Normal in-stock Shophive PDP with Add to Cart button & oldPrice
const inStockHtml = `
<html>
  <body>
    <div class="product-info-main">
      <span data-price-type="finalPrice" data-price-amount="199999"></span>
      <span data-price-type="oldPrice" data-price-amount="219999"></span>
      <div class="stock available"><span>In stock</span></div>
      <button id="product-addtocart-button" class="action primary tocart">Add to Cart</button>
    </div>
  </body>
</html>
`;
const parsedInStock = parseShophiveLiveHtml(inStockHtml, 'https://www.shophive.com/test-phone/');
assert.ok(parsedInStock && !('kind' in parsedInStock), 'Should parse in-stock PDP');
assert.strictEqual(parsedInStock.price, 199999);
assert.strictEqual(parsedInStock.originalPrice, 219999);
assert.strictEqual(parsedInStock.inStock, true);

console.log('ALL SHOPHIVE PARSER TESTS PASSED (3/3)');
