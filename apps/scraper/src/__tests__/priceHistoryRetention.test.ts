import {
  selectRedundantOlderPriceHistoryIds,
  type PriceHistoryPoint,
} from '../utils/priceHistoryRetention';

let passed = 0;
let failed = 0;

function eq<T>(label: string, actual: T, expected: T) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${label}\n    expected: ${b}\n    actual:   ${a}`);
  }
}

console.log('=== Price History Retention & Dedup Unit Tests ===');

const cutoff = '2026-10-04T00:00:00.000Z';

// 1. All rows inside <90d window -> 0 pruned (100% protected)
const recentOnly: PriceHistoryPoint[] = [
  { id: 'r1', variant_id: 'v1', store_id: 's1', price: 1000, in_stock: true, scraped_at: '2026-10-05T00:00:00Z' },
  { id: 'r2', variant_id: 'v1', store_id: 's1', price: 1000, in_stock: true, scraped_at: '2026-10-10T00:00:00Z' },
  { id: 'r3', variant_id: 'v1', store_id: 's1', price: 1000, in_stock: true, scraped_at: '2026-10-15T00:00:00Z' },
];
const res1 = selectRedundantOlderPriceHistoryIds(recentOnly, cutoff);
eq('Recent (<90d) rows are 100% untouched', res1.pruneIds, []);
eq('Recent protected count === 3', res1.protectedRecentCount, 3);

// 2. Older (>90d) flat-line sequence -> keep earliest + latest, prune middle unchanged rows
const oldFlat: PriceHistoryPoint[] = [
  { id: 'a1', variant_id: 'v1', store_id: 's1', price: 50000, in_stock: true, scraped_at: '2026-08-01T00:00:00Z' },
  { id: 'a2', variant_id: 'v1', store_id: 's1', price: 50000, in_stock: true, scraped_at: '2026-08-05T00:00:00Z' },
  { id: 'a3', variant_id: 'v1', store_id: 's1', price: 50000, in_stock: true, scraped_at: '2026-08-10T00:00:00Z' },
  { id: 'a4', variant_id: 'v1', store_id: 's1', price: 50000, in_stock: true, scraped_at: '2026-08-15T00:00:00Z' },
];
const res2 = selectRedundantOlderPriceHistoryIds(oldFlat, cutoff);
eq('Old flat-line prunes middle unchanged rows [a2, a3] and keeps earliest a1 + latest a4', res2.pruneIds, ['a2', 'a3']);
eq('Kept older count === 2', res2.keptOlderCount, 2);

// 3. Older (>90d) real price drop + bounce back -> preserve every real price transition
const oldDropAndRise: PriceHistoryPoint[] = [
  { id: 'b1', variant_id: 'v2', store_id: 's1', price: 10000, in_stock: true, scraped_at: '2026-07-01T00:00:00Z' },
  { id: 'b2', variant_id: 'v2', store_id: 's1', price: 10000, in_stock: true, scraped_at: '2026-07-02T00:00:00Z' },
  { id: 'b3', variant_id: 'v2', store_id: 's1', price: 9500, in_stock: true, scraped_at: '2026-07-03T00:00:00Z' },
  { id: 'b4', variant_id: 'v2', store_id: 's1', price: 9500, in_stock: true, scraped_at: '2026-07-04T00:00:00Z' },
  { id: 'b5', variant_id: 'v2', store_id: 's1', price: 10200, in_stock: true, scraped_at: '2026-07-05T00:00:00Z' },
];
const res3 = selectRedundantOlderPriceHistoryIds(oldDropAndRise, cutoff);
eq('Preserves earliest b1, drop b3, increase b5; prunes only unchanged b2 & b4', res3.pruneIds, ['b2', 'b4']);

// 4. Stock transition at same price -> PRESERVED
const stockFlip: PriceHistoryPoint[] = [
  { id: 'c1', variant_id: 'v3', store_id: 's1', price: 5000, in_stock: true, scraped_at: '2026-07-01T00:00:00Z' },
  { id: 'c2', variant_id: 'v3', store_id: 's1', price: 5000, in_stock: false, scraped_at: '2026-07-02T00:00:00Z' },
  { id: 'c3', variant_id: 'v3', store_id: 's1', price: 5000, in_stock: false, scraped_at: '2026-07-03T00:00:00Z' },
  { id: 'c4', variant_id: 'v3', store_id: 's1', price: 5000, in_stock: true, scraped_at: '2026-07-04T00:00:00Z' },
];
const res4 = selectRedundantOlderPriceHistoryIds(stockFlip, cutoff);
eq('Preserves stock transitions c2 (OOS) and c4 (back in stock); prunes only redundant c3', res4.pruneIds, ['c3']);

// 5. Boundary: old flat-line leading into <90d row -> keeps earliest AND pre-cutoff anchor AND recent row
const boundary: PriceHistoryPoint[] = [
  { id: 'd1', variant_id: 'v4', store_id: 's1', price: 2000, in_stock: true, scraped_at: '2026-09-01T00:00:00Z' },
  { id: 'd2', variant_id: 'v4', store_id: 's1', price: 2000, in_stock: true, scraped_at: '2026-09-10T00:00:00Z' },
  { id: 'd3', variant_id: 'v4', store_id: 's1', price: 2000, in_stock: true, scraped_at: '2026-09-20T00:00:00Z' },
  { id: 'd4', variant_id: 'v4', store_id: 's1', price: 2000, in_stock: true, scraped_at: '2026-10-01T00:00:00Z' },
  { id: 'd5', variant_id: 'v4', store_id: 's1', price: 2000, in_stock: true, scraped_at: '2026-10-10T00:00:00Z' },
];
const res5 = selectRedundantOlderPriceHistoryIds(boundary, cutoff);
eq('Boundary prunes d2 & d3, keeping earliest d1, pre-cutoff anchor d4, and recent d5', res5.pruneIds, ['d2', 'd3']);
eq('Boundary recent protected === 1', res5.protectedRecentCount, 1);

// 6. Store isolation: same variant on two different stores MUST NOT collapse across stores
const multiStore: PriceHistoryPoint[] = [
  { id: 'm1', variant_id: 'v5', store_id: 's1', price: 3000, in_stock: true, scraped_at: '2026-08-01T00:00:00Z' },
  { id: 'm2', variant_id: 'v5', store_id: 's2', price: 3000, in_stock: true, scraped_at: '2026-08-02T00:00:00Z' },
  { id: 'm3', variant_id: 'v5', store_id: 's1', price: 3000, in_stock: true, scraped_at: '2026-08-03T00:00:00Z' },
  { id: 'm4', variant_id: 'v5', store_id: 's2', price: 3000, in_stock: true, scraped_at: '2026-08-04T00:00:00Z' },
];
const res6 = selectRedundantOlderPriceHistoryIds(multiStore, cutoff);
eq('Multi-store isolation keeps earliest + latest of each store independently', res6.pruneIds, []);

console.log(`Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
