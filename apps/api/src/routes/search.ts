import { Router } from 'express';
import { searchController } from '../controllers/searchController';
import { searchRateLimitMiddleware } from '../middleware/rateLimit';
import { publicEdgeCache } from '../middleware/cacheControl';

const router = Router();
const searchCache = publicEdgeCache(300, 600);

// GET /api/v1/search/suggest (rich autocomplete: products + categories + brands)
router.get('/suggest', searchCache, searchRateLimitMiddleware, searchController.suggest);

// GET /api/v1/search/suggestions (lightweight autocomplete)
router.get('/suggestions', searchCache, searchRateLimitMiddleware, searchController.suggestions);

// GET /api/v1/search (rate-limited)
router.get('/', searchCache, searchRateLimitMiddleware, searchController.search);

export default router;
