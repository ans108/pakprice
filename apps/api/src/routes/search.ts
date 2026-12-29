import { Router } from 'express';
import { searchController } from '../controllers/searchController';
import { searchRateLimitMiddleware } from '../middleware/rateLimit';
import { publicEdgeCache } from '../middleware/cacheControl';
import { cacheResponse } from '../middleware/cache';

const router = Router();
const searchCache = publicEdgeCache(300, 600);

const shouldCacheSearch = (req: { query: Record<string, unknown> }) => {
  const q = String(req.query.q ?? '').trim();
  if (q.length < 2) return false;
  const page = parseInt(String(req.query.page ?? '1'), 10);
  if (Number.isFinite(page) && page > 5) return false;
  return true;
};

// GET /api/v1/search/suggest (rich autocomplete: products + categories + brands)
router.get(
  '/suggest',
  searchCache,
  searchRateLimitMiddleware,
  cacheResponse({ ttlSeconds: 300, keyPrefix: 'search-suggest', shouldCache: shouldCacheSearch }),
  searchController.suggest
);

// GET /api/v1/search/suggestions (lightweight autocomplete)
router.get(
  '/suggestions',
  searchCache,
  searchRateLimitMiddleware,
  cacheResponse({ ttlSeconds: 300, keyPrefix: 'search-suggestions', shouldCache: shouldCacheSearch }),
  searchController.suggestions
);

// GET /api/v1/search (rate-limited)
router.get(
  '/',
  searchCache,
  searchRateLimitMiddleware,
  cacheResponse({ ttlSeconds: 300, keyPrefix: 'search', shouldCache: shouldCacheSearch }),
  searchController.search
);

export default router;
