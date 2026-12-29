import { Router } from 'express';
import { couponController } from '../controllers/couponController';
import { publicEdgeCache } from '../middleware/cacheControl';
import { cacheResponse } from '../middleware/cache';

const router = Router();

// Coupons are public
router.get('/', publicEdgeCache(900, 1800), cacheResponse({ ttlSeconds: 900, keyPrefix: 'coupons' }), couponController.getCoupons);

export default router;
