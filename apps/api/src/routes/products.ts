import { Router } from 'express';
import { productsController } from '../controllers/productsController';
import { priceHistoryController } from '../controllers/priceHistoryController';
import {
  compareRateLimitMiddleware,
  priceHistoryRateLimitMiddleware,
  onDemandRefreshRateLimitMiddleware,
} from '../middleware/rateLimit';
import { publicEdgeCache } from '../middleware/cacheControl';
import { cacheResponse } from '../middleware/cache';

const router = Router();
const catalogCache = publicEdgeCache(300, 600);

const shouldCacheProductList = (req: { query: Record<string, unknown> }) => {
  const rawQ = req.query.q;
  if (rawQ !== undefined && String(rawQ).trim().length > 0 && String(rawQ).trim().length < 2) {
    return false;
  }
  const page = parseInt(String(req.query.page ?? '1'), 10);
  if (Number.isFinite(page) && page > 5) return false;
  return true;
};

// GET /api/v1/products
router.get(
  '/',
  catalogCache,
  cacheResponse({ ttlSeconds: 600, keyPrefix: 'products', shouldCache: shouldCacheProductList }),
  productsController.list
);

// GET /api/v1/products/compare
router.get('/compare', catalogCache, compareRateLimitMiddleware, productsController.compare);

// GET /api/v1/products/:slug
router.get(
  '/:slug',
  catalogCache,
  cacheResponse({
    ttlSeconds: 300,
    keyPrefix: 'product-detail',
    keyParams: (req) => String(req.params.slug || '').trim().toLowerCase(),
  }),
  productsController.detail
);

// GET /api/v1/products/:slug/variants
router.get('/:slug/variants', catalogCache, productsController.variants);

// GET /api/v1/products/:slug/offers
// Returns all price offers across all stores for a product — read-only aggregation.
router.get('/:slug/offers', catalogCache, productsController.offers);

// GET /api/v1/products/:slug/price-history
router.get('/:slug/price-history', catalogCache, priceHistoryRateLimitMiddleware, priceHistoryController.getHistory);

// POST /api/v1/products/:slug/refresh-if-stale
router.post('/:slug/refresh-if-stale', onDemandRefreshRateLimitMiddleware, productsController.refreshIfStale);

export default router;
