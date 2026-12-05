import { Router } from 'express';
import { productsController } from '../controllers/productsController';
import { priceHistoryController } from '../controllers/priceHistoryController';
import {
  compareRateLimitMiddleware,
  priceHistoryRateLimitMiddleware,
  onDemandRefreshRateLimitMiddleware,
} from '../middleware/rateLimit';
import { publicEdgeCache } from '../middleware/cacheControl';

const router = Router();
const catalogCache = publicEdgeCache(300, 600);

// GET /api/v1/products
router.get('/', catalogCache, productsController.list);

// GET /api/v1/products/compare
router.get('/compare', catalogCache, compareRateLimitMiddleware, productsController.compare);

// GET /api/v1/products/:slug
router.get('/:slug', catalogCache, productsController.detail);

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
