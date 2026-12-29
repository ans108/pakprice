import { Router } from 'express';
import { categoriesController } from '../controllers/categoriesController';
import { publicEdgeCache } from '../middleware/cacheControl';
import { cacheResponse } from '../middleware/cache';

const router = Router();

// GET /api/v1/categories
router.get('/', publicEdgeCache(1800, 3600), cacheResponse({ ttlSeconds: 3600, keyPrefix: 'categories' }), categoriesController.list);

export default router;
