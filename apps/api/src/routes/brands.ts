import { Router } from 'express';
import { brandsController } from '../controllers/brandsController';
import { publicEdgeCache } from '../middleware/cacheControl';
import { cacheResponse } from '../middleware/cache';

const router = Router();

// GET /api/v1/brands
router.get('/', publicEdgeCache(1800, 3600), cacheResponse({ ttlSeconds: 3600, keyPrefix: 'brands' }), brandsController.list);

export default router;
