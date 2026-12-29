import { Router } from 'express';
import { storesController } from '../controllers/storesController';
import { publicEdgeCache } from '../middleware/cacheControl';
import { cacheResponse } from '../middleware/cache';

const router = Router();

router.get('/', publicEdgeCache(1800, 3600), cacheResponse({ ttlSeconds: 3600, keyPrefix: 'stores' }), storesController.list);

export default router;
