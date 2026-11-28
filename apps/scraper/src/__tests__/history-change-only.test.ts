import assert from 'assert';
import { PriceIngestionService } from '../services/PriceIngestionService';

async function runTests() {
  console.log('─── Running Change-Only Price History Tests (Increment 8C) ───\n');

  let upsertCalls = 0;
  let historyInsertCalls = 0;
  let mockLatestHistory: any = null;

  const mockProduct = {
    id: 'prod-1',
    name: 'Samsung Galaxy A55',
    normalized_name: 'samsung galaxy a55',
    slug: 'samsung-galaxy-a55',
    brand_id: 'brand-1',
    category_id: 'cat-1',
    image_url: 'https://example.com/a55.jpg',
    is_active: true,
  };

  const mockVariant = {
    id: 'var-1',
    product_id: 'prod-1',
    variant_name: '8GB / 256GB',
    ram_gb: 8,
    storage_gb: 256,
    is_active: true,
  };

  const mockMatcher: any = {
    match: async () => ({
      status: 'matched',
      method: 'store_url',
      confidence: 1.0,
      product: mockProduct,
      variant: mockVariant,
      candidates: [],
      reason: 'Matched by URL',
    }),
  };

  const mockProductRepo: any = {
    getBrandByName: async () => ({ id: 'brand-1', name: 'Samsung' }),
    getCategoryBySlug: async () => ({ id: 'cat-1', name: 'Mobiles' }),
    upsertIdentifier: async () => {},
  };

  const mockPriceRepo: any = {
    getCurrentPrice: async () => ({
      price: 119999,
      original_price: null,
      in_stock: true,
    }),
    getLatestHistoryEntry: async () => mockLatestHistory,
    upsertCurrentPrice: async () => {
      upsertCalls++;
    },
    insertPriceHistory: async (_v: string, _s: string, price: number) => {
      historyInsertCalls++;
      mockLatestHistory = {
        price,
        original_price: null,
        shipping_fee: 0,
        in_stock: true,
        scraped_at: new Date().toISOString(),
      };
    },
    claimMatchingAlerts: async () => [],
  };

  const service = new PriceIngestionService();
  (service as any).matcher = mockMatcher;
  (service as any).productRepo = mockProductRepo;
  (service as any).priceRepo = mockPriceRepo;

  const baseScraped: any = {
    storeSlug: 'priceoye',
    sourceUrl: 'https://priceoye.pk/mobiles/samsung/samsung-galaxy-a55',
    sourceIdentifier: 'po-a55',
    sourceIdentifierType: 'url_slug',
    name: 'Samsung Galaxy A55 8GB 256GB',
    brand: 'Samsung',
    price: 119999,
    originalPrice: null,
    discountPercent: null,
    shippingFee: 0,
    inStock: true,
    ramGb: 8,
    storageGb: 256,
  };

  // 1. First scrape with no history -> must insert history row
  const res1 = await service.ingest(baseScraped, 'store-priceoye', false, { allowCreate: false });
  assert.strictEqual(res1.action, 'updated_price');
  assert.strictEqual(res1.historyDeduplicated, false);
  assert.strictEqual(historyInsertCalls, 1, 'First scrape inserts 1 price_history row');
  assert.strictEqual(upsertCalls, 1);

  // 2. Refresh 72h later with IDENTICAL price (even with inStock/originalPrice flipped!) -> MUST NOT insert history
  mockLatestHistory = {
    price: 119999,
    original_price: null,
    shipping_fee: 0,
    in_stock: true,
    scraped_at: new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString(),
  };

  const res2 = await service.ingest(
    { ...baseScraped, inStock: false },
    'store-priceoye',
    false,
    { allowCreate: false }
  );
  assert.strictEqual(res2.action, 'updated_price');
  assert.strictEqual(res2.historyDeduplicated, true, 'Unchanged price skips periodic history bloat');
  assert.strictEqual(res2.historySnapshot, false);
  assert.strictEqual(historyInsertCalls, 1, 'History count stays 1 on unchanged price');
  assert.strictEqual(upsertCalls, 2, 'Current price row still refreshed');

  // 3. Refresh with CHANGED price -> MUST insert new history row
  const res3 = await service.ingest(
    { ...baseScraped, price: 114999, inStock: true },
    'store-priceoye',
    false,
    { allowCreate: false }
  );
  assert.strictEqual(res3.action, 'updated_price');
  assert.strictEqual(res3.historyDeduplicated, false, 'Changed price triggers history insert');
  assert.strictEqual(historyInsertCalls, 2, 'History count increments to 2 on price change');
  assert.strictEqual(upsertCalls, 3);

  console.log('\nRESULTS: 3 passed, 0 failed');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
